// Release gate. Default scope ("verified absence"): every claim must rest on recorded real runs.
//   - at least 3 cases carry evidence.json from a real, current kiro-cli investigation (no fixtures);
//   - at least 1 of them is independently sourced (a publicly reported Kiro issue); its outcome may be a reproduction
//     or a verified absence in the recorded client version, and the README must say which;
//   - one real Crew dispatch through Splinter's adapter returned a validated proposal (evidence/crew-check.json).
// SPLINTER_RELEASE_HOSTED=1 additionally requires the hosted-deployment proofs (signed-in hosted Kiro, verified exports).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCases } from '../engine/case.mjs';

const failures = [];
const RECORDABLE = new Set(['completed_no_divergence', 'completed_reproduced', 'completed_candidate']);
const cases = listCases();
const evidenced = cases.flatMap((c) => {
  const p = join(c.dir, 'evidence.json');
  if (!existsSync(p)) return [];
  const e = JSON.parse(readFileSync(p, 'utf8'));
  const ok = e.fixture === false && e.specDigest === c.specDigest && e.predicateHash === c.predicateHash && RECORDABLE.has(e.state)
    && /^kiro-cli \d/.test(e.kiroCli ?? '') && /^kiro /.test(e.kiroClient ?? '') && Array.isArray(e.pairs) && e.pairs.length >= c.budget.verifyRepetitions && /^[0-9a-f]{64}$/.test(e.runSha256 ?? '');
  if (!ok) { failures.push(`${c.id}: evidence.json is stale, incomplete or not from a real run`); return []; }
  return [{ c, e }];
});
if (evidenced.length < 3) failures.push(`At least 3 cases with real-run evidence required (have ${evidenced.length})`);
const independent = evidenced.filter(({ c }) => c.provenance.kind === 'observed_current' || c.provenance.kind === 'observed_historical');
if (!independent.length) failures.push('At least 1 independently sourced case with real-run evidence required');

const crewPath = 'evidence/crew-check.json';
if (!existsSync(crewPath)) failures.push(`Missing ${crewPath}: no real Crew dispatch has returned a validated proposal`);
else {
  const k = JSON.parse(readFileSync(crewPath, 'utf8'));
  if (!(k.ok === true && k.taskId && k.proposal?.ok === true)) failures.push(`${crewPath} does not record a successful Crew proposal`);
}

if (process.env.SPLINTER_RELEASE_HOSTED === '1') {
  const hosted = cases.filter((c) => c.hosted);
  if (hosted.length < 3) failures.push('Hosted scope: at least 3 hosted cases required');
  for (const c of hosted) {
    const p = join(c.dir, 'proof.json');
    if (!existsSync(p)) { failures.push(`${c.id}: missing proof.json`); continue; }
    const proof = JSON.parse(readFileSync(p, 'utf8'));
    if (proof.specDigest !== c.specDigest || proof.predicateHash !== c.predicateHash || proof.artifactStatus !== 'verified' || !proof.crewTaskId || !proof.kiroVersion || !proof.artifactSha256 || proof.fixture === true) failures.push(`${c.id}: incomplete or stale hosted proof`);
  }
}
for (const p of ['app.json', '.kiro/agents/splinter-reducer.json', 'SECURITY.md', '.github/workflows/ci.yml']) if (!existsSync(p)) failures.push(`Missing ${p}`);

if (failures.length) { for (const f of failures) console.error(`BLOCKED: ${f}`); process.exit(1); }
for (const { c, e } of evidenced) console.log(`ok ${c.id} [${c.provenance.kind}] ${e.state} on ${e.kiroCli} (${e.kiroClient}, ${e.model})`);
console.log('Release prerequisites present. Independently review browser/accessibility and native installation before publication.');
