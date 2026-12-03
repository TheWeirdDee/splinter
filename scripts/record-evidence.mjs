// Record a finished real investigation as a case's evidence file (cases/<id>/evidence.json).
// Refuses anything that is not a real, comparable, current run: fixture clients, unresolved outcomes, or a case whose
// spec or predicate changed since the run.
//   node scripts/record-evidence.mjs --data <SPLINTER_DATA_DIR> --run <runId>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { listCases } from '../engine/case.mjs';

const args = process.argv.slice(2);
const value = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const dataDir = value('--data'), runId = value('--run');
if (!dataDir || !runId) { console.error('Usage: record-evidence.mjs --data <dir> --run <runId>'); process.exit(2); }

const RECORDABLE = new Set(['completed_no_divergence', 'completed_reproduced', 'completed_candidate']);
const raw = readFileSync(join(dataDir, 'runs', runId, 'run.json'));
const run = JSON.parse(raw);
const kase = listCases(process.env.SPLINTER_CASES_DIR).find((c) => c.id === run.caseId);
const fail = (m) => { console.error(`REFUSED: ${m}`); process.exit(1); };
if (!kase) fail(`case ${run.caseId} no longer exists`);
if (!RECORDABLE.has(run.state)) fail(`run state ${run.state} is not a recordable outcome`);
if (run.specDigest !== kase.specDigest || run.predicateHash !== kase.predicateHash) fail('case spec or predicate changed since this run');
const env = run.environment ?? {};
if (!/^kiro-cli \d+\.\d+\.\d+/.test(env.kiroCli ?? '')) fail('run does not record a real kiro-cli version');
const pairs = (run.result?.trace ?? []).filter((t) => t.label === 'baseline');
if (pairs.length < kase.budget.verifyRepetitions) fail(`only ${pairs.length} baseline pairs recorded`);
for (const t of pairs) {
  const client = t.target?.clientInfo;
  if (t.target?.status !== 'observed' || client?.name !== 'kiro' || /fixture/i.test(String(client?.version))) fail('a baseline pair is not an observed real Kiro run');
  if (t.reference?.status !== 'observed') fail('a baseline pair has no observed reference');
}
const evidence = {
  caseId: kase.id, runId: run.id, state: run.state, message: run.message ?? null, finishedAt: run.finishedAt,
  specDigest: run.specDigest, predicateHash: run.predicateHash,
  kiroCli: env.kiroCli, kiroClient: `${pairs[0].target.clientInfo.name} ${pairs[0].target.clientInfo.version}`,
  model: env.kiroModel ?? 'auto', protocolVersion: pairs[0].target.protocolVersion ?? null, referenceSdk: pairs[0].reference.clientVersion ?? null,
  provenance: kase.provenance.kind,
  pairs: pairs.map((t) => ({ rep: t.rep, verdict: t.verdict, reason: t.reason, referenceCalled: t.reference.called, kiroCalls: t.target.calls })),
  runSha256: createHash('sha256').update(raw).digest('hex'),
  fixture: false,
};
writeFileSync(join(kase.dir, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(`recorded ${kase.id}: ${run.state} (${evidence.kiroCli}, ${evidence.kiroClient}, model ${evidence.model})`);
