// One real Kiro Crew dispatch through Splinter's adapter: health, spawn, wait, validate the proposal.
// This checks the integration only. It is not a reduction result and claims nothing about any case's divergence.
// Usage (on the gateway host): KIROCREW_INTERNAL_SECRET=$(cat ~/.kiro/crew/.local_secret) node scripts/crew-check.mjs [caseId]
import { mkdirSync, writeFileSync } from 'node:fs';
import { listCases } from '../engine/case.mjs';
import { crewConfig, crewHealth, dispatchCrewTask, proposalTask, parseProposal } from '../engine/crew.mjs';
const cfg = crewConfig();
const health = await crewHealth(cfg);
console.log(JSON.stringify({ gateway: cfg.url, agent: cfg.agent, secret: cfg.secret ? 'present' : 'missing', health }));
if (!health.reachable) process.exit(2);
const kase = listCases(process.env.SPLINTER_CASES_DIR).find((c) => c.id === (process.argv[2] ?? 'kiro-10830-output-oneof'));
const units = kase.units.map((u) => u.id ?? u);
const task = proposalTask({ predicate: kase.predicate, units, evidence: { note: 'integration check only; no divergence has been observed for this case', case: kase.id, tools: kase.spec.tools.length } });
const started = Date.now();
const r = await dispatchCrewTask({ task, label: 'splinter-crew-check', cfg });
const parsed = r.ok ? parseProposal(r.result, units) : null;
const record = { ok: r.ok, taskId: r.taskId, outcome: r.outcome, credits: r.credits, elapsedMs: Date.now() - started, error: r.error, agent: cfg.agent, caseId: kase.id, recordedAt: new Date().toISOString(), proposal: parsed, raw: (r.result ?? '').slice(0, 800) };
console.log(JSON.stringify(record, null, 1));
// The release gate reads this record; a failed dispatch is recorded too, and the gate rejects it.
mkdirSync('evidence', { recursive: true });
writeFileSync('evidence/crew-check.json', JSON.stringify(record, null, 2) + '\n');
process.exit(r.ok && parsed?.ok ? 0 : 1);
