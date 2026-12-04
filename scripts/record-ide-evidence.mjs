// Record real Kiro IDE runs of a case as evidence/kiro-ide-<caseId>.json.
//
// The IDE has no headless mode, so a person pastes the probe prompt into a new IDE chat for each run. What counts is
// still read only from the probe server's own log (obs.jsonl), never from the chat text: which client connected, and
// which tools it called and got a successful reply from. Each run is paired with a fresh reference run on the same spec.
// Refuses logs from anything that is not Kiro, a spec that differs from the case, or fewer runs than the case's
// verify repetitions.
//   node scripts/record-ide-evidence.mjs --case <caseId> --workspace <ideWorkspaceDir> --ide-version <x.y.z> [--os <text>]
// The workspace is made by the IDE probe setup: spec.json, obs.jsonl and .kiro/settings/mcp.json serving the probe.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { listCases } from '../engine/case.mjs';
import { digest } from '../engine/lib/canonical.mjs';
import { runReference } from '../engine/reference.mjs';
import { SENTINEL_TOOL } from '../engine/kiro.mjs';

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const caseId = value('--case'), ws = value('--workspace'), ideVersion = value('--ide-version');
if (!caseId || !ws || !/^\d+\.\d+\.\d+$/.test(ideVersion ?? '')) { console.error('Usage: record-ide-evidence.mjs --case <id> --workspace <dir> --ide-version <x.y.z> [--os <text>]'); process.exit(2); }
const fail = (m) => { console.error(`REFUSED: ${m}`); process.exit(1); };

const kase = listCases(process.env.SPLINTER_CASES_DIR).find((c) => c.id === caseId);
if (!kase) fail(`unknown case ${caseId}`);
const specPath = join(ws, 'spec.json');
if (digest(JSON.parse(readFileSync(specPath, 'utf8'))) !== kase.specDigest) fail('the workspace spec differs from the case spec');

const rawLog = readFileSync(join(ws, 'obs.jsonl'));
const rows = rawLog.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const META = 'io.modelcontextprotocol/clientInfo';
const clientOf = (o) => o.client ?? (o.direction === 'in' ? o.payload?.params?._meta?.[META] : null);
const clients = new Set(rows.map(clientOf).filter(Boolean).map((c) => `${c.name} ${c.version}`));
if (![...clients].every((c) => /^kiro\b/i.test(c))) fail(`log contains a non-Kiro client: ${[...clients].join(', ')}`);

// A successful call is a tools/call request answered by the probe's success reply for that tool.
const structured = kase.spec.structuredResults ?? {};
const okReply = (tool, result) => {
  const text = result?.content?.find((c) => c.type === 'text')?.text;
  if (text === `splinter-probe:${tool}:ok`) return true;
  return structured[tool] ? JSON.stringify(result?.structuredContent) === JSON.stringify(structured[tool]) : false;
};
const calls = [];
for (const [i, o] of rows.entries()) {
  if (o.direction !== 'in' || o.method !== 'tools/call') continue;
  const reply = rows.slice(i + 1).find((r) => r.pid === o.pid && r.direction === 'out' && r.payload?.id === o.payload?.id);
  const tool = o.payload?.params?.name;
  calls.push({ at: o.ts ?? o.at ?? null, tool, ok: okReply(tool, reply?.payload?.result), protocolVersion: o.payload?.params?._meta?.['io.modelcontextprotocol/protocolVersion'] ?? null });
}
// Each chat run starts with the sentinel ping (step 1 of the prompt); the calls up to the next ping belong to that run.
const runs = [];
for (const c of calls) {
  if (c.tool === SENTINEL_TOOL || !runs.length) runs.push({ calls: [] });
  runs.at(-1).calls.push(c);
}
const need = kase.budget.verifyRepetitions;
if (runs.length < need) fail(`only ${runs.length} IDE runs in the log; the case needs ${need}`);

const pairs = [];
for (const [i, r] of runs.entries()) {
  const ref = await runReference({ specPath, target: kase.target, timeoutMs: 60_000 });
  if (ref.status !== 'observed') fail(`reference run ${i + 1} did not complete: ${ref.error ?? ref.status}`);
  const called = (t) => r.calls.some((c) => c.tool === t && c.ok);
  pairs.push({
    rep: i + 1, startedAt: r.calls[0].at,
    referenceCalled: ref.called,
    kiroCalls: r.calls.filter((c) => c.ok).map((c) => c.tool).filter((t) => t !== SENTINEL_TOOL),
    sentinelCalled: called(SENTINEL_TOOL), controlCalled: called(kase.control), targetCalled: called(kase.target),
  });
}
const divergent = pairs.filter((p) => p.referenceCalled && p.controlCalled && !p.targetCalled).length;
const record = {
  caseId, surface: 'Kiro IDE', ideVersion, os: value('--os') ?? `${os.type()} ${os.release()} ${os.arch()}`,
  kiroClient: [...clients].join(', '),
  protocolVersion: calls.find((c) => c.protocolVersion)?.protocolVersion ?? null,
  referenceSdk: null,
  method: 'The probe prompt was pasted by hand into a new Kiro IDE chat for each run (the IDE has no headless mode). Calls and replies are read from the probe server log, not from the chat. Each run is paired with a fresh MCP SDK reference run on the same spec.',
  verdict: divergent === pairs.length ? 'same_failure' : divergent === 0 ? 'no_divergence' : 'mixed',
  specDigest: kase.specDigest, predicateHash: kase.predicateHash,
  pairs, logSha256: createHash('sha256').update(rawLog).digest('hex'), recordedAt: new Date().toISOString(), fixture: false,
};
const ref = await runReference({ specPath, target: kase.target, timeoutMs: 60_000 });
record.referenceSdk = ref.clientVersion ? `MCP TypeScript SDK ${ref.clientVersion}` : null;
mkdirSync('evidence', { recursive: true });
const out = join('evidence', `kiro-ide-${caseId}.json`);
writeFileSync(out, JSON.stringify(record, null, 2) + '\n');
console.log(`${out}: ${record.verdict}, ${pairs.length} runs, Kiro IDE ${ideVersion}, client ${record.kiroClient}`);
