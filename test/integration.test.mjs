// Integration tests. The reference side is the real MCP TypeScript SDK client against the real probe server.
// The target side uses test/fixtures/fake-kiro.mjs (a labelled TEST FIXTURE standing in for kiro-cli), so these tests
// prove the orchestration, reduction and clean-room export machinery — not anything about real Kiro behaviour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReference } from '../engine/reference.mjs';
import { runKiro } from '../engine/kiro.mjs';
import { runInvestigation } from '../engine/investigation.mjs';
import { buildExport, verifyExport } from '../engine/export.mjs';
import { makePredicate, predicateHash, evaluatePair } from '../engine/lib/predicate.mjs';
import { enumerateUnits } from '../engine/lib/units.mjs';
import { digest } from '../engine/lib/canonical.mjs';
import { readZip } from '../engine/lib/zip.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fixtures', 'fake-kiro.mjs');
const posix = process.platform !== 'win32';

const spec = {
  serverName: 'fixture',
  tools: [
    { name: 'control_echo', inputSchema: { type: 'object', properties: {} } },
    { name: 'target_tool', description: 'target', inputSchema: { type: 'object', properties: { keep: { type: 'string', format: 'fixture-trigger' }, extra: { type: 'number' } } } },
    { name: 'noise_a', inputSchema: { type: 'object' } },
    { name: 'noise_b', inputSchema: { type: 'object' } },
    { name: 'noise_c', inputSchema: { type: 'object' } },
  ],
};
const roles = { target: 'target_tool', control: 'control_echo' };
const fixtureCase = () => {
  const predicate = makePredicate({ tool: 'target_tool', control: 'control_echo', repetitions: 3 });
  return {
    id: 'test-fixture', version: 1, title: 'TEST FIXTURE', summary: 'test', provenance: { kind: 'controlled_fault', observedAt: null, notes: 'test fixture' },
    transport: 'stdio', specFile: 'spec.json', target: roles.target, control: roles.control,
    budget: { maxTrials: 30, exploreRepetitions: 1, verifyRepetitions: 3, perProbeMs: 60_000 }, hosted: false,
    spec, predicate, predicateHash: predicateHash(predicate), specDigest: digest(spec), units: enumerateUnits(spec, roles), roles,
  };
};

test('reference client (real MCP SDK) lists and calls the target', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'splinter-t-'));
  try {
    const p = join(dir, 'spec.json');
    writeFileSync(p, JSON.stringify(spec));
    const r = await runReference({ specPath: p, target: 'target_tool' });
    assert.equal(r.status, 'observed');
    assert.equal(r.exposed, true);
    assert.equal(r.called, true);
    assert.equal(r.listed.length, 5);
    assert.match(r.clientVersion, /^\d+\.\d+\.\d+$/);
    const missing = await runReference({ specPath: p, target: 'nope' });
    assert.equal(missing.exposed, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('modern reference uses official stateless negotiation without requiring initialize',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'splinter-modern-'));
  try{
    const p=join(dir,'spec.json'),obs=join(dir,'obs.jsonl');writeFileSync(p,JSON.stringify({...spec,referenceEra:'modern'}));
    const r=await runReference({specPath:p,target:'target_tool',obsPath:obs,timeoutMs:60000});
    assert.equal(r.status,'observed',r.error);assert.equal(r.exposed,true);assert.equal(r.called,true);assert.equal(r.sdkEra,'modern');
    assert.ok(r.observations.some(o=>o.method==='server/discover'));
    assert.equal(r.protocolVersion,'2026-07-28');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('a tool with an outputSchema is callable only when the spec supplies a structured result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'splinter-structured-'));
  try {
    const outputSchema = { oneOf: [{ type: 'object', properties: { status: { const: 'ok' } }, required: ['status'] }, { type: 'object', properties: { status: { const: 'error' } }, required: ['status'] }] };
    const tools = spec.tools.map((t) => (t.name === 'target_tool' ? { ...t, outputSchema } : t));
    const p = join(dir, 'spec.json');
    writeFileSync(p, JSON.stringify({ ...spec, referenceEra: 'modern', tools }));
    const bare = await runReference({ specPath: p, target: 'target_tool', timeoutMs: 60000 });
    assert.equal(bare.called, false);
    assert.match(bare.error ?? '', /structured content/);
    writeFileSync(p, JSON.stringify({ ...spec, referenceEra: 'modern', tools, structuredResults: { target_tool: { status: 'ok' } } }));
    const ok = await runReference({ specPath: p, target: 'target_tool', timeoutMs: 60000 });
    assert.equal(ok.status, 'observed', ok.error);
    assert.equal(ok.called, true);
    assert.equal(ok.callResult, '{"status":"ok"}');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a client that drops the whole tool list is detected through the sentinel server (fixture target)', { skip: !posix }, async () => {
  chmodSync(FAKE, 0o755);
  const dropping = { ...spec, tools: spec.tools.map((t) => (t.name === 'target_tool' ? { ...t, description: 'fixture-drop-list' } : t)) };
  const r = await runKiro({ spec: dropping, target: 'target_tool', control: 'control_echo', kiroBin: FAKE });
  assert.equal(r.status, 'observed');
  assert.equal(r.listRequested, true);
  assert.equal(r.controlCalled, false);
  assert.equal(r.targetCalled, false);
  assert.equal(r.sentinelCalled, true);
  const e = evaluatePair(makePredicate({ tool: 'target_tool', control: 'control_echo' }), { status: 'observed', exposed: true, called: true }, r);
  assert.equal(e.verdict, 'SAME_FAILURE');
  assert.equal(e.scope, 'whole_list');
});

test('kiro adapter attributes calls from the server log (fixture target)', { skip: !posix }, async () => {
  chmodSync(FAKE, 0o755);
  const r = await runKiro({ spec, target: 'target_tool', control: 'control_echo', kiroBin: FAKE });
  assert.equal(r.status, 'observed');
  assert.equal(r.listRequested, true);
  assert.equal(r.controlCalled, true);
  assert.equal(r.targetCalled, false);
  assert.equal(r.sentinelCalled, true);
  const missing = await runKiro({ spec, target: 'target_tool', control: 'control_echo', kiroBin: '/nonexistent/kiro-cli' });
  assert.equal(missing.status, 'error');
});

test('full investigation + clean-room export (fixture target)', { skip: !posix, timeout: 600_000 }, async () => {
  chmodSync(FAKE, 0o755);
  const kase = fixtureCase();
  const events = [];
  const result = await runInvestigation({
    kase,
    emit: (type, data) => events.push({ type, ...data }),
    runners: {
      reference: runReference,
      kiro: (o) => runKiro({ ...o, kiroBin: FAKE }),
      crew: async () => ({ ok: true, taskId: 'fixture-task', outcome: 'completed', result: '{"remove":["tool:noise_a","tool:noise_b","tool:noise_c"],"rationale":"fixture"}', credits: null, elapsed: null, error: null }),
      exporter: async (x) => {
        const art = buildExport({ ...x, environment: { os: 'test', node: process.version, kiroCli: 'fixture', kiroClient: 'fixture', referenceSdk: '1.32.2' }, runId: 'run-test', createdAt: '2026-12-01T00:00:00Z' });
        const v = await verifyExport(art.zip, { repetitions: 1, env: { ...process.env, SPLINTER_KIRO_BIN: FAKE } });
        return { ...v, sha256: art.sha256, manifest: art.manifest, zip: art.zip };
      },
    },
  });
  assert.equal(result.state, 'completed_reproduced', JSON.stringify(result.trace.slice(-3)));
  assert.equal(result.reduction.crew.status, 'valid');
  assert.equal(result.reduction.crew.accepted, true);
  assert.deepEqual(result.reducedSpec.tools.map((t) => t.name), ['control_echo', 'target_tool']);
  assert.ok(result.reduction.retained.includes('prop:target_tool:keep'));
  assert.ok(!result.reduction.retained.includes('prop:target_tool:extra'));
  assert.equal(result.reduction.oneMinimal, true, JSON.stringify({stoppedBy:result.reduction.stoppedBy,neighbours:result.reduction.neighbours,trace:result.trace.filter(t=>t.verdict==='UNRESOLVED')}));
  assert.equal(result.artifact.status, 'verified', result.artifact.reason);
  const names = readZip(result.artifact.zip).map((e) => e.name);
  for (const f of ['README.md', 'manifest.json', 'reproduce.mjs', 'spec.json', 'predicate.json', 'SHA256SUMS', 'engine/kiro.mjs', 'package-lock.json']) assert.ok(names.includes(f), f);
  assert.ok(events.some((e) => e.type === 'agent.completed' && e.taskId === 'fixture-task'));
  const seqTypes = events.map((e) => e.type);
  assert.ok(seqTypes.indexOf('baseline.completed') < seqTypes.indexOf('agent.dispatched'));
  assert.ok(seqTypes.indexOf('verification.completed') < seqTypes.indexOf('artifact.state_changed'));
});

test('investigation stops honestly when Kiro is unavailable', { skip: !posix }, async () => {
  const kase = fixtureCase();
  const result = await runInvestigation({
    kase, emit: () => {},
    runners: {
      reference: runReference,
      kiro: async () => ({ status: 'auth_unavailable', reason: 'TemporarilySuspendedError', listRequested: false, controlCalled: false, targetCalled: false, calls: [], clientInfo: null, exitCode: 1, durationMs: 1 }),
      crew: async () => { throw new Error('must not be called'); },
    },
  });
  assert.equal(result.state, 'inconclusive');
  assert.match(result.baselineReasons[0], /auth_unavailable/);
});
