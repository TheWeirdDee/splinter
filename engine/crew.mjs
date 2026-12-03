// Kiro Crew adapter: one real Crew sub-agent task proposes which units to remove first.
// The Crew agent receives only sanitised evidence and the allowed unit vocabulary; tool permissions must be enforced by the configured Crew agent. Its output is
// parsed and validated deterministically; an invalid proposal is rejected with a typed reason and the engine continues
// with its own systematic search (recorded as "no Crew contribution accepted").
//
// Transport: the gateway's documented loopback API (kirocrew 0.14.0, read from the installed package source):
//   POST /api/spawn {task, ...}       -> { id, status }
//   GET  /api/spawn/{id}?wait_secs=8  -> { id, done, outcome, result, error, credits?, elapsed? }
// Authentication: loopback + X-Internal-Secret (KIROCREW_INTERNAL_SECRET, from the gateway host; never sent to a browser).
import { z } from 'zod';
import { boundedJson } from './lib/privacy.mjs';

export const ProposalSchema = z
  .object({
    remove: z.array(z.string().min(1).max(400)).min(1).max(64),
    rationale: z.string().min(1).max(1200),
    expected: z.string().max(400).optional(),
  })
  .strict();

/** Build the task text. Evidence is sanitised by the caller (names, counts, verdicts; no paths, env or secrets). */
export function proposalTask({ predicate, units, evidence }) {
  return [
    'You are helping reduce an MCP interoperability reproduction. Do not run commands, edit files, or call tools.',
    `Observed: the official MCP TypeScript SDK client lists and calls the tool ${JSON.stringify(predicate.tool)}; Kiro CLI calls the control tool ${JSON.stringify(predicate.control)} from the same server but never calls ${JSON.stringify(predicate.tool)}.`,
    'Evidence (sanitised JSON):',
    JSON.stringify(evidence),
    'Removable units (you may only choose from this exact list):',
    JSON.stringify(units),
    'Propose the units most likely irrelevant to the divergence, to be removed first in one experiment.',
    'Answer with ONLY one JSON object, no prose, in this shape:',
    '{"remove": ["<unit id>", ...], "rationale": "<one or two sentences>", "expected": "<what should still be observed>"}',
  ].join('\n');
}

/** Extract and validate the proposal from free text. Pure; tested directly. */
export function parseProposal(text, allowedUnits) {
  if (typeof text !== 'string' || text.length > 32768 || !text.trim()) return { ok: false, code: 'EMPTY_OUTPUT' };
  const candidates = [];
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  candidates.push(...fenced);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));
  let parsed = null;
  for (const c of candidates) {
    try { parsed = boundedJson(c, 32768); break; } catch { /* try next */ }
  }
  if (!parsed) return { ok: false, code: 'AGENT_OUTPUT_INVALID', detail: 'no JSON object found' };
  const r = ProposalSchema.safeParse(parsed);
  if (!r.success) return { ok: false, code: 'AGENT_OUTPUT_INVALID', detail: r.error.issues[0]?.message ?? 'schema' };
  const allowed = new Set(allowedUnits);
  const unknown = r.data.remove.filter((u) => !allowed.has(u));
  if (unknown.length) return { ok: false, code: 'PROPOSAL_OUT_OF_VOCABULARY', detail: `not removable: ${unknown.slice(0, 3).join(', ')}` };
  const remove = [...new Set(r.data.remove)].sort();
  if (remove.length >= allowedUnits.length) return { ok: false, code: 'PROPOSAL_REMOVES_EVERYTHING' };
  return { ok: true, proposal: { ...r.data, remove } };
}

export function crewConfig(env = process.env) {
  return {
    url: (env.SPLINTER_CREW_URL || 'http://127.0.0.1:5476').replace(/\/$/, ''),
    secret: env.KIROCREW_INTERNAL_SECRET || '',
    agent: env.SPLINTER_CREW_AGENT || 'splinter-reducer',
    timeoutMs: Math.max(1000,Math.min(300000,Number(env.SPLINTER_CREW_TIMEOUT_MS)||300000)),
  };
}

async function call(cfg, method, path, body) {
  const res = await fetch(`${cfg.url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cfg.secret ? { 'X-Internal-Secret': cfg.secret } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const reader = res.body?.getReader();
  let text = '';
  if (reader) { for (;;) { const {done, value} = await reader.read(); if (done) break; text += new TextDecoder().decode(value); if (text.length > 262144) { await reader.cancel(); throw new Error('Crew response exceeds limit'); } } }
  const json = boundedJson(text || '{}');
  return { status: res.status, json };
}

export async function crewHealth(cfg = crewConfig()) {
  try {
    const r = await fetch(`${cfg.url}/api/health`, { signal: AbortSignal.timeout(5_000) });
    return { reachable: r.ok, status: r.status };
  } catch (e) {
    return { reachable: false, status: null, error: String(e?.message ?? e) };
  }
}

/**
 * Dispatch one real Crew task and wait for its result.
 * @returns {Promise<{ ok: boolean, taskId: string|null, outcome: string|null, result: string, credits: number|null,
 *   elapsed: number|null, error: string|null }>}
 */
export async function dispatchCrewTask({ task, label = 'splinter-reduction', cfg = crewConfig(), cancelled = () => false }) {
  const body = { task, label, max_turns: 4, include_memory: false, include_lessons: false, include_project: false, ...(cfg.agent ? { agent: cfg.agent } : {}) };
  if (cancelled()) return {ok:false,taskId:null,outcome:'cancelled',result:'',error:'cancelled before dispatch'};
  const created = await call(cfg, 'POST', '/api/spawn', body);
  if (created.status >= 400 || created.json.error || !created.json.id) {
    return { ok: false, taskId: null, outcome: null, result: '', credits: null, elapsed: null, error: String(created.json.error ?? `HTTP ${created.status}`).slice(0, 300) };
  }
  const taskId = String(created.json.id);
  const revoke = async () => {
    try {
      const r=await call(cfg,'DELETE',`/api/spawn/${encodeURIComponent(taskId)}`);
      return r.status<400;
    } catch { return false; }
  };
  const deadline = Date.now() + cfg.timeoutMs;
  while (Date.now() < deadline) {
    if (cancelled()) { const revoked=await revoke(); return { ok: false, taskId, outcome: 'cancelled', result: '', credits: null, elapsed: null, error: revoked ? 'cancelled by Splinter' : 'cancel requested; gateway revocation unconfirmed', revoked }; }
    let s;
    // One slow or dropped poll (a busy gateway) is not the task's outcome: back off and poll again until the deadline.
    try { s = await call(cfg, 'GET', `/api/spawn/${encodeURIComponent(taskId)}?wait_secs=8`); }
    catch { await new Promise((r) => setTimeout(r, Math.min(2000, Math.max(0, deadline - Date.now())))); continue; }
    if (s.json.done) {
      return {
        ok: !s.json.error, taskId, outcome: s.json.outcome ?? null, result: String(s.json.result ?? ''),
        credits: typeof s.json.credits === 'number' ? s.json.credits : null,
        elapsed: typeof s.json.elapsed === 'number' ? s.json.elapsed : null,
        error: s.json.error ? String(s.json.error).slice(0, 300) : null,
      };
    }
  }
  const revoked=await revoke();
  return { ok: false, taskId, outcome: 'timeout', result: '', credits: null, elapsed: null, error: revoked ? 'Crew task timed out and was revoked' : 'Crew task timed out; gateway revocation unconfirmed', revoked };
}
