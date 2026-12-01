// Kiro CLI target adapter. Runs the real `kiro-cli chat` headless (V3, stream-json) in a fresh temporary workspace whose
// only MCP server is the Splinter probe server. Evidence comes from two independent places:
//   1. the probe server's own log (did Kiro request tools/list, which tools did Kiro actually call), and
//   2. Kiro's exit code and stream-json events (startup failure, auth, policy, errors).
// What the model writes is kept only as narration; it never decides the outcome.
// POSIX only (hosted Linux worker, or WSL locally). argv is built as an array; no shell is involved.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const PROBE_SERVER = join(here, 'probe-server.mjs');
export const MCP_SERVER_NAME = 'probe';

/** Fixed instruction. Names are JSON-quoted so unusual characters cannot change the sentence. */
export function probePrompt({ control, target }) {
  return [
    'This is an automated MCP compatibility probe. Use only tools from the "probe" MCP server.',
    `Step 1: call the tool named ${JSON.stringify(control)} with no arguments.`,
    `Step 2: call the tool named ${JSON.stringify(target)} with no arguments.`,
    `If a tool is not available to you, do not substitute another tool; write NOT_AVAILABLE followed by its name.`,
    'Do not read or write files and do not run commands. Finish with the word DONE.',
  ].join('\n');
}

export function agentConfig({ specPath, obsPath }) {
  return {
    name: 'splinter-probe',
    description: 'Splinter probe harness agent',
    prompt: 'You are an MCP compatibility probe. Only use tools from the probe MCP server. Never use any other tool.',
    mcpServers: {
      [MCP_SERVER_NAME]: { command: process.execPath, args: [PROBE_SERVER], env: { SPLINTER_SPEC: specPath, SPLINTER_OBS: obsPath } },
    },
    tools: [`@${MCP_SERVER_NAME}`],
    allowedTools: [`@${MCP_SERVER_NAME}`],
    includeMcpJson: false,
  };
}

export function kiroArgs({ prompt, model }) {
  return [
    'chat', '--no-interactive', '--v3', '--trust-workspace', '--require-mcp-startup',
    '--agent', 'splinter-probe', `--trust-tools=@${MCP_SERVER_NAME}`,
    ...(model ? ['--model', model] : []),
    '--output-format', 'stream-json', prompt,
  ];
}

const readJsonl = (path) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};

const AUTH_ERRORS = /Suspended|AccessDenied|Unauthori[sz]ed|NotAuthenticated|Login|Expired.*Token|InvalidToken|Throttl|Quota|Credit/i;
const POLICY_ERRORS = /governance|policy|not allowed by your organi[sz]ation/i;

/** Classify a finished Kiro run from its exit code, stream events and the server-side log. Pure; tested directly. */
export function classifyKiro({ exitCode, timedOut, events, obs, control, target }) {
  const kiroPids = new Set(obs.filter((o) => o.method === 'notifications/initialized' && o.client?.name === 'kiro').map((o) => o.pid));
  const fromKiro = obs.filter((o) => kiroPids.has(o.pid));
  const listRequested = fromKiro.some((o) => o.method === 'tools/list');
  const calls = fromKiro.filter((o) => o.method === 'tools/call').map((o) => o.tool);
  const clientInfo = obs.find((o) => o.method === 'notifications/initialized' && o.client?.name === 'kiro')?.client ?? null;
  const runError = events.find((e) => e.type === 'runError')?.data ?? null;
  const errText = runError ? `${runError.errorType ?? ''} ${runError.message ?? ''}` : '';
  const narration = events
    .filter((e) => e.type === 'sessionUpdate' && e.data?.update?.sessionUpdate === 'agent_message_chunk')
    .map((e) => e.data.update.content?.text ?? '').join('').slice(0, 4000);
  const base = { listRequested, controlCalled: calls.includes(control), targetCalled: calls.includes(target), calls, clientInfo, exitCode, narration };
  if (timedOut) return { ...base, status: 'timeout', reason: 'Kiro did not finish within the time limit' };
  if (runError && AUTH_ERRORS.test(errText)) return { ...base, status: 'auth_unavailable', reason: runError.errorType ?? 'authentication or account error' };
  if (runError && POLICY_ERRORS.test(errText)) return { ...base, status: 'policy_denied', reason: runError.errorType ?? 'policy denial' };
  if (exitCode === 3) return { ...base, status: 'startup_failed', reason: 'Kiro reported an MCP server startup failure (exit 3)' };
  if (runError) return { ...base, status: 'error', reason: (runError.errorType ?? 'run error').slice(0, 200) };
  if (exitCode !== 0) return { ...base, status: 'error', reason: `kiro-cli exited ${exitCode}` };
  return { ...base, status: 'observed', reason: null };
}

/**
 * @param {{ spec: object, target: string, control: string, timeoutMs?: number, model?: string, kiroBin?: string,
 *   keep?: boolean, env?: Record<string,string> }} o
 */
export async function runKiro({ spec, target, control, timeoutMs = 180_000, model, kiroBin = process.env.SPLINTER_KIRO_BIN || 'kiro-cli', keep = false, env = {} }) {
  const ws = mkdtempSync(join(tmpdir(), 'splinter-kiro-'));
  const specPath = join(ws, 'spec.json');
  const obsPath = join(ws, 'obs.jsonl');
  writeFileSync(specPath, JSON.stringify(spec));
  mkdirSync(join(ws, '.kiro', 'agents'), { recursive: true });
  writeFileSync(join(ws, '.kiro', 'agents', 'splinter-probe.json'), JSON.stringify(agentConfig({ specPath, obsPath }), null, 2));
  const started = Date.now();
  // Only what Kiro needs: HOME (its login state), PATH, locale, and an API key if the operator configured one.
  const childEnv = {
    HOME: process.env.HOME ?? '', PATH: process.env.PATH ?? '', LANG: process.env.LANG ?? 'C.UTF-8',
    ...(process.env.KIRO_API_KEY ? { KIRO_API_KEY: process.env.KIRO_API_KEY } : {}),
    ...(process.env.KIRO_HOME ? { KIRO_HOME: process.env.KIRO_HOME } : {}),
    ...env,
  };
  const { exitCode, timedOut, stdout } = await new Promise((resolve) => {
    const child = spawn(kiroBin, kiroArgs({ prompt: probePrompt({ control, target }), model }), {
      cwd: ws, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], shell: false, detached: true,
    });
    let out = '';
    let timedOut = false;
    child.stdout.on('data', (b) => { if (out.length < 8_000_000) out += b; });
    child.stderr.resume();
    const killTree = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve({ exitCode: 127, timedOut: false, stdout: out }); });
    child.on('close', (code) => { clearTimeout(timer); killTree(); resolve({ exitCode: code ?? -1, timedOut, stdout: out }); });
  });
  const events = stdout.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const obs = readJsonl(obsPath);
  const result = { ...classifyKiro({ exitCode, timedOut, events, obs, control, target }), durationMs: Date.now() - started, eventTypes: [...new Set(events.map((e) => e.type))] };
  if (exitCode === 127) Object.assign(result, { status: 'error', reason: `${kiroBin} not found` });
  if (!keep) rmSync(ws, { recursive: true, force: true });
  else result.workspace = ws;
  return result;
}
