#!/usr/bin/env node
// Re-run this reduced MCP tool-discovery case. Each repetition starts the bundled MCP server twice, in fresh processes:
// once under the official MCP TypeScript SDK client (reference) and once under your installed Kiro CLI (target).
// The predicate in predicate.json is evaluated from the server's own log, not from what the model says.
//
//   node reproduce.mjs [--repetitions N] [--json]
//
// Exit codes: 0 = the original failure reproduced in every repetition
//             1 = it did not reproduce (the comparison was valid but the predicate was not met)
//             2 = environment problem or insufficient evidence (kiro-cli missing, timeout, mixed results)
//             3 = Kiro authentication, account or policy problem (sign in with `kiro-cli login`)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReference } from './engine/reference.mjs';
import { runKiro } from './engine/kiro.mjs';
import { evaluatePair, combine, PredicateSchema } from './engine/lib/predicate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const json = args.includes('--json');
const repIdx = args.indexOf('--repetitions');
const predicate = PredicateSchema.parse(JSON.parse(readFileSync(join(here, 'predicate.json'), 'utf8')));
const reps = repIdx >= 0 ? Math.max(1, Math.min(10, Number(args[repIdx + 1]) || 1)) : predicate.repetitions;
const environment = JSON.parse(readFileSync(join(here, 'environment.json'), 'utf8'));
const specPath = join(here, 'spec.json');
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const log = (s) => { if (!json) console.log(s); };

if (process.platform === 'win32') {
  console.error('Run this from Linux, macOS or WSL: the Kiro CLI adapter uses POSIX process groups.');
  process.exit(2);
}

log(`Splinter reproduction: ${predicate.tool} (control: ${predicate.control}), ${reps} repetition(s)`);
const results = [];
for (let i = 1; i <= reps; i += 1) {
  const ref = await runReference({ specPath, target: predicate.tool });
  const tgt = await runKiro({ spec, target: predicate.tool, control: predicate.control, model: environment.kiroModel ?? undefined });
  const e = evaluatePair(predicate, ref, tgt);
  results.push({ rep: i, verdict: e.verdict, reason: e.reason, reference: { status: ref.status, exposed: ref.exposed, called: ref.called, sdk: ref.clientVersion }, target: { status: tgt.status, reason: tgt.reason, listRequested: tgt.listRequested, controlCalled: tgt.controlCalled, targetCalled: tgt.targetCalled, client: tgt.clientInfo } });
  log(`  #${i} reference: ${ref.exposed ? 'listed' : 'not listed'}, ${ref.called ? 'called' : 'not called'} | Kiro: ${tgt.status}${tgt.status === 'observed' ? `, control ${tgt.controlCalled ? 'called' : 'not called'}, target ${tgt.targetCalled ? 'called' : 'not called'}` : ` (${tgt.reason})`} -> ${e.verdict}`);
}
const verdict = combine(results);
const authProblem = results.some((r) => r.target.status === 'auth_unavailable' || r.target.status === 'policy_denied');
const code = verdict === 'SAME_FAILURE' ? 0 : verdict === 'DIFFERENT_OR_PASS' ? 1 : authProblem ? 3 : 2;
const summary = { verdict, exitCode: code, repetitions: reps, predicate: { tool: predicate.tool, control: predicate.control }, results };
if (json) console.log(JSON.stringify(summary));
else log(code === 0 ? 'REPRODUCED: the reference client lists and calls the tool; Kiro never calls it.' : code === 1 ? 'NOT REPRODUCED in this environment.' : code === 3 ? 'BLOCKED: Kiro authentication, account or policy problem.' : 'INCONCLUSIVE: see the reasons above.');
process.exit(code);
