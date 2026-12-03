// Kiro CLI target adapter. Runs the real `kiro-cli chat` headless (V3, stream-json) in a fresh temporary workspace with
// two MCP servers: the probe server (the case's tool list, exactly as written) and a sentinel server with one fixed tool.
// The sentinel is the liveness check that survives a client dropping the probe server's entire tool list. Evidence comes from two independent places:
//   1. the probe server's own log (did Kiro request tools/list, which tools did Kiro actually call), and
//   2. Kiro's exit code and stream-json events (startup failure, auth, policy, errors).
// What the model writes is kept only as narration; it never decides the outcome.
// POSIX only (hosted Linux worker, or WSL locally). argv is built as an array; no shell is involved.
import { runProcess } from './lib/process.mjs';
import { redact } from './lib/privacy.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const PROBE_SERVER = join(here, 'probe-server.mjs');
export const MCP_SERVER_NAME = 'probe';
export const SENTINEL_SERVER_NAME = 'sentinel';
export const SENTINEL_TOOL = 'splinter_sentinel_ping';

/** Fixed instruction. Names are JSON-quoted so unusual characters cannot change the sentence. */
export function probePrompt({ control, target, callArguments = {} }) {
  return [
    'This is an automated MCP compatibility probe. Use only tools from the "probe" and "sentinel" MCP servers.',
    `Step 1: call the tool named ${JSON.stringify(SENTINEL_TOOL)} with arguments {}.`,
    `Step 2: call the tool named ${JSON.stringify(control)} with arguments ${JSON.stringify(callArguments[control] ?? {})}.`,
    `Step 3: call the tool named ${JSON.stringify(target)} with arguments ${JSON.stringify(callArguments[target] ?? {})}.`,
    `If a tool is not available to you, do not substitute another tool; write NOT_AVAILABLE followed by its name.`,
    'Do not read or write files and do not run commands. Finish with the word DONE.',
  ].join('\n');
}

export function agentConfig({ specPath, obsPath }) {
  return {
    name: 'splinter-probe',
    description: 'Splinter probe harness agent',
    prompt: 'You are an MCP compatibility probe. Only use tools from the probe and sentinel MCP servers. Never use any other tool.',
    mcpServers: {
      [MCP_SERVER_NAME]: { command: process.execPath, args: [PROBE_SERVER], env: { SPLINTER_SPEC: specPath, SPLINTER_OBS: obsPath } },
      [SENTINEL_SERVER_NAME]: { command: process.execPath, args: [PROBE_SERVER], env: { SPLINTER_ROLE: 'sentinel', SPLINTER_OBS: obsPath } },
    },
    tools: [`@${MCP_SERVER_NAME}`, `@${SENTINEL_SERVER_NAME}`],
    allowedTools: [`@${MCP_SERVER_NAME}`, `@${SENTINEL_SERVER_NAME}`],
    includeMcpJson: false,
  };
}

export function kiroArgs({ prompt, model }) {
  return [
    'chat', '--no-interactive', '--v3', '--trust-workspace', '--require-mcp-startup',
    '--agent', 'splinter-probe', `--trust-tools=@${MCP_SERVER_NAME},@${SENTINEL_SERVER_NAME}`,
    ...(model ? ['--model', model] : []),
    '--output-format', 'stream-json', prompt,
  ];
}

const readJsonl = (path) => {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
};

const CLIENT_INFO_META = 'io.modelcontextprotocol/clientInfo';
const isKiro = (client) => typeof client?.name === 'string' && /^kiro\b/i.test(client.name);

const AUTH_ERRORS = /Suspended|AccessDenied|Unauthori[sz]ed|NotAuthenticated|Login|Expired.*Token|InvalidToken|Throttl|Quota|Credit/i;
const POLICY_ERRORS = /governance|policy|not allowed by your organi[sz]ation/i;

/** Classify a finished Kiro run from its exit code, stream events and the server-side log. Pure; tested directly. */
export function classifyKiro({ exitCode, timedOut, events, obs, control, target }) {
  // Attribute probe processes to Kiro from either protocol era:
  //   legacy (initialize handshake): notifications/initialized carries the client recorded at initialize;
  //   modern stateless (2026-07-28+): every request carries params._meta["io.modelcontextprotocol/clientInfo"].
  const identities = obs.flatMap((o) => {
    if (o.method === 'notifications/initialized' && isKiro(o.client)) return [{ pid: o.pid, client: o.client }];
    const meta = o.direction === 'in' ? o.payload?.params?._meta?.[CLIENT_INFO_META] : null;
    return isKiro(meta) ? [{ pid: o.pid, client: meta }] : [];
  });
  const kiroPids = new Set(identities.map((i) => i.pid));
  const fromKiro = obs.filter((o) => kiroPids.has(o.pid));
  // Lines without a server role come from single-server logs (older runs): they belong to the probe server.
  const fromProbe = fromKiro.filter((o) => (o.server ?? 'probe') === 'probe');
  const listRequested = fromProbe.some((o) => o.method === 'tools/list');
  const calls = fromProbe.filter((o) => o.method === 'tools/call' && typeof o.tool === 'string').map((o) => o.tool);
  const sentinelCalled = fromKiro.some((o) => o.server === 'sentinel' && o.method === 'tools/call' && o.tool === SENTINEL_TOOL);
  const clientInfo = identities[0]?.client ?? null;
  const runError = events.find((e) => e.type === 'runError')?.data ?? null;
  const errText = runError ? `${runError.errorType ?? ''} ${runError.message ?? ''}` : '';
  const narration = events
    .filter((e) => e.type === 'sessionUpdate' && e.data?.update?.sessionUpdate === 'agent_message_chunk')
    .map((e) => e.data.update.content?.text ?? '').join('').slice(0, 4000);
  const base = { listRequested, controlCalled: calls.includes(control), targetCalled: calls.includes(target), sentinelCalled, calls, clientInfo, exitCode, narration };
  if (timedOut) return { ...base, status: 'timeout', reason: 'Kiro did not finish within the time limit' };
  if (runError && AUTH_ERRORS.test(errText)) return { ...base, status: 'auth_unavailable', reason: runError.errorType ?? 'authentication or account error' };
  if (runError && POLICY_ERRORS.test(errText)) return { ...base, status: 'policy_denied', reason: runError.errorType ?? 'policy denial' };
  if (exitCode === 3) return { ...base, status: 'startup_failed', reason: `Kiro reported an MCP server startup failure (exit 3)${errText ? ': ' + errText.slice(0, 1000) : ''}` };
  if (runError) return { ...base, status: 'error', reason: (runError.errorType ?? 'run error').slice(0, 200) };
  if (exitCode !== 0) return { ...base, status: 'error', reason: `kiro-cli exited ${exitCode}` };
  // A clean finish with no probe traffic attributable to Kiro is missing evidence, never a non-call.
  if (!kiroPids.size) return { ...base, status: 'unattributed', reason: 'Kiro finished but no probe request could be attributed to the Kiro client' };
  return { ...base, status: 'observed', reason: null };
}

/**
 * @param {{ spec: object, target: string, control: string, timeoutMs?: number, model?: string, kiroBin?: string,
 *   keep?: boolean, env?: Record<string,string> }} o
 */
export async function runKiro({ spec, target, control, timeoutMs = 180_000, model, kiroBin = process.env.SPLINTER_KIRO_BIN || 'kiro-cli', keep = false, env = {}, cancelled = () => false }) {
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
    KIRO_REQUIRE_MCP_STARTUP_TIMEOUT_SECS: String(Math.max(10, Math.min(90, Math.floor(timeoutMs / 1000) - 5))),
    ...(process.env.KIRO_API_KEY ? { KIRO_API_KEY: process.env.KIRO_API_KEY } : {}),
    ...(process.env.KIRO_HOME ? { KIRO_HOME: process.env.KIRO_HOME } : {}),
    ...env,
  };
  for(const reference of Object.values(spec.source?.envRefs??{})) {
    if(process.env[reference]!==undefined) childEnv[reference]=process.env[reference];
  }
  const { exitCode, timedOut, stdout, stderr, truncated } = await runProcess(kiroBin, kiroArgs({ prompt: probePrompt({ control, target, callArguments: spec.callArguments ?? {} }), model }), {
    cwd: ws, env: childEnv, timeoutMs, cancelled, maxOutput: 8000000,
  });
  const events = stdout.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const obs = readJsonl(obsPath);
  const result = { ...classifyKiro({ exitCode, timedOut, events, obs, control, target }), durationMs: Date.now() - started, eventTypes: [...new Set(events.map((e) => e.type))], observations: redact(obs), stderr: redact(stderr), truncated, protocolVersion: obs.find(o=>o.direction==='out' && o.payload?.result?.protocolVersion)?.payload.result.protocolVersion ?? obs.find(o=>o.direction==='in' && o.payload?.params?._meta?.['io.modelcontextprotocol/protocolVersion'])?.payload.params._meta['io.modelcontextprotocol/protocolVersion'] ?? null, exposure: 'unknown', model: model ?? null };
  if (exitCode === 127) Object.assign(result, { status: 'error', reason: `${kiroBin} not found` });
  if (truncated) Object.assign(result, {status:'error',reason:'Target output exceeded its capture limit; evidence is incomplete'});
  if (!keep) rmSync(ws, { recursive: true, force: true });
  else result.workspace = ws;
  return result;
}
