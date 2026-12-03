// The failure predicate for a discovery divergence, and the tri-state oracle that combines paired repetitions.
//
// Predicate (immutable, hashed): the reference client lists AND successfully calls tool T; in the same comparable
// run Kiro demonstrably reaches the server (tools/list observed server-side) and calls the control tool C, but never
// calls T. The control tool is the positive control: if Kiro did not call C either, the model may simply not have
// followed the instruction, so the repetition is UNRESOLVED, never counted as the failure.
import { z } from 'zod';
import { digest } from './canonical.mjs';

export const PredicateSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(['tool_noncall_divergence', 'tool_presence_divergence']),
    stage: z.literal('tools_list'),
    tool: z.string().min(1).max(256),
    control: z.string().min(1).max(256),
    reference: z.object({ exposed: z.literal(true), called: z.literal(true) }).strict(),
    target: z.object({ controlCalled: z.literal(true), targetCalled: z.literal(false) }).strict(),
    repetitions: z.number().int().min(1).max(10),
  })
  .strict();

/** @param {{tool:string, control:string, repetitions?:number}} p */
export function makePredicate({ tool, control, repetitions = 3 }) {
  return PredicateSchema.parse({
    version: 1,
    kind: 'tool_noncall_divergence',
    stage: 'tools_list',
    tool,
    control,
    reference: { exposed: true, called: true },
    target: { controlCalled: true, targetCalled: false },
    repetitions,
  });
}

export const predicateHash = (p) => digest(PredicateSchema.parse(p));

/**
 * Reference observation (from the MCP SDK client):
 *   { status: 'observed'|'failed'|'timeout', exposed: boolean, called: boolean, callResult: string|null, error?: string }
 * Target observation (from Kiro, attributed by the probe server's own log):
 *   { status: 'observed'|'auth_unavailable'|'policy_denied'|'startup_failed'|'timeout'|'error',
 *     listRequested: boolean, controlCalled: boolean, targetCalled: boolean, reason?: string }
 * @returns {{ verdict: 'SAME_FAILURE'|'DIFFERENT_OR_PASS'|'UNRESOLVED', reason: string }}
 */
export function evaluatePair(predicate, ref, tgt) {
  if (!ref || ref.status !== 'observed') return { verdict: 'UNRESOLVED', reason: `reference ${ref?.status ?? 'missing'}` };
  if (!tgt || tgt.status !== 'observed') return { verdict: 'UNRESOLVED', reason: `target ${tgt?.status ?? 'missing'}${tgt?.reason ? `: ${tgt.reason}` : ''}` };
  if(ref.protocolVersion && tgt.protocolVersion && ref.protocolVersion !== tgt.protocolVersion) return {verdict:'UNRESOLVED',reason:`Protocol revisions differ: reference ${ref.protocolVersion}, target ${tgt.protocolVersion}; equivalence is not established`};
  if (!tgt.listRequested) return { verdict: 'UNRESOLVED', reason: 'target never requested tools/list (missing observation)' };
  if (!ref.exposed || !ref.called) {
    return { verdict: 'DIFFERENT_OR_PASS', reason: `reference did not ${ref.exposed ? 'call' : 'expose'} ${predicate.tool}` };
  }
  if (!tgt.controlCalled) return { verdict: 'UNRESOLVED', reason: `target did not call control tool ${predicate.control}` };
  if (tgt.targetCalled) return { verdict: 'DIFFERENT_OR_PASS', reason: `target called ${predicate.tool}` };
  return { verdict: 'SAME_FAILURE', reason: `reference exposed and called ${predicate.tool}; Kiro called ${predicate.control} but never ${predicate.tool}` };
}

/** All repetitions must agree; anything mixed or unresolved is UNRESOLVED (never relaxed). */
export function combine(reps) {
  if (reps.length && reps.every((r) => r.verdict === 'SAME_FAILURE')) return 'SAME_FAILURE';
  if (reps.length && reps.every((r) => r.verdict === 'DIFFERENT_OR_PASS')) return 'DIFFERENT_OR_PASS';
  return 'UNRESOLVED';
}
