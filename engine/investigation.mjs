// One investigation: baseline -> Crew proposal -> reduction -> fresh verification -> export -> clean-room check.
// Every step emits an event that is persisted by the caller before the UI sees it. Runners are injected so the same
// orchestration runs locally and hosted; production wiring uses the real reference client, real Kiro and real Crew.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluatePair, combine } from './lib/predicate.mjs';
import { applyRemovals, complexity } from './lib/units.mjs';
import { reduce, } from './lib/ddmin.mjs';
import { redact } from './lib/privacy.mjs';
import { digest } from './lib/canonical.mjs';
import { proposalTask, parseProposal } from './crew.mjs';

/**
 * @param {object} o
 * @param {ReturnType<import('./case.mjs').loadCase>} o.kase
 * @param {{ reference: Function, kiro: Function, crew: Function, exporter?: Function }} o.runners
 * @param {(type: string, data: object) => void} o.emit
 * @param {() => boolean} [o.cancelled]
 */
export async function runInvestigation({ kase, runners, emit, cancelled = () => false, checkpoint = async () => {} }) {
  const { predicate, roles, budget } = kase;
  const trace = [];
  let probeCount = 0;
  let traceBytes=0, evidenceExhausted=false;

  /** One fresh paired repetition (reference then Kiro, separate processes). */
  const pair = async (spec, label, rep) => {
    await checkpoint();
    if(evidenceExhausted)return {verdict:'UNRESOLVED',reason:'Evidence byte budget exhausted',ref:{status:'budget_exhausted'},tgt:null};
    if (cancelled()) return { verdict: 'UNRESOLVED', reason: 'cancelled', ref: { status: 'cancelled' }, tgt: null };
    const ws = mkdtempSync(join(tmpdir(), 'splinter-ref-'));
    const specPath = join(ws, 'spec.json');
    writeFileSync(specPath, JSON.stringify(spec));
    try {
      emit('probe.started', { label, rep, side: 'reference' });
      const ref = await runners.reference({ specPath, obsPath: join(ws, 'obs.jsonl'), target: predicate.tool, timeoutMs: budget.perProbeMs, cancelled });
      probeCount += 1;
      emit('probe.completed', { label, rep, side: 'reference', status: ref.status, exposed: ref.exposed, called: ref.called, clientVersion: ref.clientVersion, durationMs: ref.durationMs });
      if (cancelled()) return { verdict: 'UNRESOLVED', reason: 'cancelled', ref, tgt: null };
      emit('probe.started', { label, rep, side: 'target' });
      const tgt = await runners.kiro({ spec, target: predicate.tool, control: predicate.control, timeoutMs: budget.perProbeMs, cancelled });
      probeCount += 1;
      emit('probe.completed', { label, rep, side: 'target', status: tgt.status, reason: tgt.reason, listRequested: tgt.listRequested, controlCalled: tgt.controlCalled, targetCalled: tgt.targetCalled, sentinelCalled: tgt.sentinelCalled ?? false, clientInfo: tgt.clientInfo, durationMs: tgt.durationMs });
      const e = evaluatePair(predicate, ref, tgt);
      const record=redact({ specDigest: digest(spec), spec, label, rep, verdict: e.verdict, reason: e.reason, ...(e.scope ? { scope: e.scope } : {}), reference: summariseRef(ref), target: summariseTgt(tgt) });
      traceBytes+=Buffer.byteLength(JSON.stringify(record));
      if(traceBytes>16000000){evidenceExhausted=true;emit('run.warning',{code:'EVIDENCE_BUDGET'});return {verdict:'UNRESOLVED',reason:'Evidence byte budget exhausted',ref,tgt};}
      trace.push(record);
      return { ...e, ref, tgt };
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  };

  const oracleFor = (reps, label) => async (removed) => {
    const cand = applyRemovals(kase.spec, removed, roles);
    if (!cand.valid) return 'UNRESOLVED';
    const results = [];
    for (let i = 1; i <= reps; i += 1) {
      if (cancelled()) return 'UNRESOLVED';
      const r = await pair(cand.spec, label, i);
      results.push(r);
      if (r.verdict !== 'SAME_FAILURE') break; // one miss already prevents acceptance; do not spend more probes
    }
    // A first-repetition miss is DIFFERENT_OR_PASS/UNRESOLVED; SAME then a miss is mixed, which combine() makes UNRESOLVED.
    return combine(results);
  };

  // 1. Baseline: the original case must reproduce in every fresh paired run.
  emit('stage', { stage: 'baseline', repetitions: budget.verifyRepetitions });
  const baseline = [];
  for (let i = 1; i <= budget.verifyRepetitions; i += 1) {
    if (cancelled()) return finish('cancelled', 'Cancelled during baseline.');
    baseline.push(await pair(kase.spec, 'baseline', i));
  }
  const baseVerdict = combine(baseline);
  emit('baseline.completed', { verdict: baseVerdict, reasons: baseline.map((b) => b.reason) });
  if (baseVerdict === 'DIFFERENT_OR_PASS') return finish('completed_no_divergence', 'No client-specific difference reproduced in the baseline runs.');
  if (baseVerdict !== 'SAME_FAILURE') return finish('inconclusive', 'The baseline did not reproduce reliably, so nothing was reduced.', { baselineReasons: baseline.map((b) => b.reason) });

  // 2. One real Crew task proposes removals; the engine validates it.
  emit('stage', { stage: 'crew' });
  const evidence = {
    referenceListed: baseline[0].ref.listed?.length ?? null,
    referenceCalledTarget: baseline.every((b) => b.ref.called),
    kiroCalledControl: baseline.every((b) => b.tgt.controlCalled),
    kiroCalledTarget: baseline.some((b) => b.tgt.targetCalled),
    kiroClient: baseline[0].tgt.clientInfo,
    tools: kase.spec.tools.map((t) => t.name),
  };
  const task = proposalTask(redact({ predicate, units: kase.units, evidence }));
  emit('agent.dispatched', { role: 'reducer', taskDigest: digest(task) });
  const crew = await runners.crew({ task, cancelled });
  let crewDecision = { taskId: crew.taskId, outcome: crew.outcome, credits: crew.credits, elapsed: crew.elapsed, status: 'failed', reason: crew.error ?? 'no result', proposal: null };
  if (crew.ok) {
    const p = parseProposal(crew.result, kase.units);
    crewDecision = p.ok
      ? { ...crewDecision, status: 'valid', reason: null, proposal: p.proposal }
      : { ...crewDecision, status: 'rejected', reason: `${p.code}${p.detail ? `: ${p.detail}` : ''}` };
  }
  emit('agent.completed', crewDecision);

  // 3. Reduction. The Crew proposal (if valid) is the first experiment.
  emit('stage', { stage: 'reducing', units: kase.units.length, maxTrials: budget.maxTrials });
  let crewAccepted = null;
  const red = await reduce({
    units: kase.units,
    validate: (removed) => applyRemovals(kase.spec, removed, roles),
    oracle: oracleFor(budget.exploreRepetitions, 'explore'),
    priority: crewDecision.proposal ? [crewDecision.proposal.remove] : [],
    maxTrials: budget.maxTrials,
    cancelled,
    onEvent: (e) => {
      if (e.source === 'crew' && e.type === 'experiment.completed') crewAccepted = e.accepted;
      emit(e.type, e);
    },
  });
  if (cancelled()) return finish('cancelled', 'Cancelled during reduction.');
  const reduced = applyRemovals(kase.spec, red.removed, roles).spec;
  const before = complexity(kase.spec, roles);
  const after = complexity(reduced, roles);

  // 4. Fresh verification of the retained candidate (no cache, full repetitions).
  emit('stage', { stage: 'verifying', repetitions: budget.verifyRepetitions });
  const verification = [];
  for (let i = 1; i <= budget.verifyRepetitions; i += 1) {
    if (cancelled()) return finish('cancelled', 'Cancelled during verification.');
    verification.push(await pair(reduced, 'verify', i));
  }
  const verifyVerdict = combine(verification);
  emit('verification.completed', { verdict: verifyVerdict, reasons: verification.map((v) => v.reason) });
  const reduction = {
    removed: red.removed, retained: red.retained, trials: red.trials, stoppedBy: red.stoppedBy,
    oneMinimal: red.oneMinimal, neighbours: red.neighbours, before, after,
    toolsBefore: kase.spec.tools.length, toolsAfter: reduced.tools.length,
    crew: { ...crewDecision, accepted: crewAccepted },
  };
  if (verifyVerdict !== 'SAME_FAILURE') {
    return finish('inconclusive', 'The reduced case did not reproduce in every fresh run, so no verified reproduction was produced.', { reduction });
  }

  // 5. Export + clean-room verification of the exact bytes served.
  let artifact = null;
  if (runners.exporter) {
    emit('stage', { stage: 'exporting' });
    artifact = await runners.exporter({ kase, reducedSpec: reduced, reduction, baseline: baseline.map(stripPair), verification: verification.map(stripPair), trace });
    emit('artifact.state_changed', { status: artifact.status, sha256: artifact.sha256 ?? null, reason: artifact.reason ?? null });
  }
  if (cancelled()) return finish('cancelled', 'Cancelled during export.');
  return finish(artifact?.status === 'verified' ? 'completed_reproduced' : 'completed_candidate', artifact?.status === 'verified' ? 'Observed non-call reproduced; package verified under the recorded conditions.' : 'Observed non-call reproduced; no verified package is available.', { reduction, reducedSpec: reduced, artifact });

  function finish(state, message, extra = {}) {
    const result = { state, message, probeCount, trace, ...extra };
    emit('run.completed', { state, message, probeCount });
    return result;
  }
}

const summariseRef = (r) => ({ status: r.status, exposed: r.exposed, called: r.called, clientVersion: r.clientVersion, sdkEra: r.sdkEra ?? 'legacy', listedCount: r.listed?.length ?? null, observations: r.observations ?? [], protocolVersion: r.protocolVersion ?? null, error: r.error ? String(r.error).slice(0, 200) : null });
const summariseTgt = (t) => ({ status: t.status, reason: t.reason, listRequested: t.listRequested, controlCalled: t.controlCalled, targetCalled: t.targetCalled, sentinelCalled: t.sentinelCalled ?? false, calls: t.calls, clientInfo: t.clientInfo, protocolVersion: t.protocolVersion ?? null, exitCode: t.exitCode, observations: t.observations ?? [], exposure: t.exposure ?? 'unknown', model: t.model ?? null, stderr: t.stderr ?? '', truncated: t.truncated ?? false });
const stripPair = (p) => ({ verdict: p.verdict, reason: p.reason, reference: summariseRef(p.ref), target: p.tgt ? summariseTgt(p.tgt) : null });
