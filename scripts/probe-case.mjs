// One real Kiro probe of a case's spec (no reference, no reduction). Usage: node scripts/probe-case.mjs <caseId>
import { listCases } from '../engine/case.mjs';
import { runKiro } from '../engine/kiro.mjs';
const id = process.argv[2];
const kase = listCases(process.env.SPLINTER_CASES_DIR).find((c) => c.id === id);
if (!kase) { console.error(`unknown case ${id}`); process.exit(2); }
const r = await runKiro({ spec: kase.spec, target: kase.target, control: kase.control, timeoutMs: kase.budget.perProbeMs, model: process.env.SPLINTER_KIRO_MODEL, keep: true });
console.log(JSON.stringify({ status: r.status, reason: r.reason, protocolVersion: r.protocolVersion, listRequested: r.listRequested, calls: r.calls, client: r.clientInfo, narration: r.narration?.slice(0, 600), workspace: r.workspace }, null, 1));
process.exit(r.status === 'observed' ? 0 : 2);
