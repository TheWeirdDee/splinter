// Unit tests for the deterministic core. Fixtures here are test-only and never used by production routes or exports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, digest } from '../engine/lib/canonical.mjs';
import { enumerateUnits, applyRemovals, complexity, lessComplex, danglingRefs } from '../engine/lib/units.mjs';
import { makePredicate, evaluatePair, combine, predicateHash } from '../engine/lib/predicate.mjs';
import { reduce } from '../engine/lib/ddmin.mjs';
import { parseProposal } from '../engine/crew.mjs';
import { classifyKiro, probePrompt, kiroArgs } from '../engine/kiro.mjs';
import { writeZip, readZip } from '../engine/lib/zip.mjs';
import { scanFiles } from '../engine/export.mjs';

const roles = { target: 'T', control: 'C' };
const fixtureSpec = () => ({
  tools: [
    { name: 'C', inputSchema: { type: 'object', properties: {} } },
    { name: 'T', description: 'target', inputSchema: { type: 'object', properties: { a: { $ref: '#/$defs/A' }, b: { type: 'string' } }, required: ['a', 'b'], $defs: { A: { type: 'string' } } } },
    { name: 'x', inputSchema: { type: 'object' } },
    { name: 'y', inputSchema: { type: 'object' } },
  ],
});

test('canonicalize sorts keys and rejects unsafe input', () => {
  assert.equal(canonicalize({ b: 1, a: [true, null, 'x'] }), '{"a":[true,null,"x"],"b":1}');
  assert.equal(digest({ a: 1, b: 2 }), digest({ b: 2, a: 1 }));
  assert.throws(() => canonicalize(JSON.parse('{"__proto__":1}')));
  assert.throws(() => canonicalize({ n: Infinity }));
  assert.throws(() => canonicalize({ f: () => 1 }));
});

test('units: target and control are never removable', () => {
  const units = enumerateUnits(fixtureSpec(), roles);
  assert.deepEqual(units, ['field:T:description', 'prop:T:a', 'prop:T:b', 'schema:T:$defs', 'schema:T:required', 'tool:x', 'tool:y']);
  assert.equal(applyRemovals(fixtureSpec(), ['tool:T'], roles).valid, false);
  assert.equal(applyRemovals(fixtureSpec(), ['tool:C'], roles).valid, false);
});

test('units: removing a property also removes it from required; dangling $ref is invalid, not repaired', () => {
  const r = applyRemovals(fixtureSpec(), ['prop:T:b', 'tool:x'], roles);
  assert.equal(r.valid, true);
  const t = r.spec.tools.find((x) => x.name === 'T');
  assert.deepEqual(t.inputSchema.required, ['a']);
  assert.deepEqual(r.spec.tools.map((x) => x.name), ['C', 'T', 'y']);
  const bad = applyRemovals(fixtureSpec(), ['schema:T:$defs'], roles);
  assert.equal(bad.valid, false);
  assert.match(bad.reason, /unresolved \$ref/);
  assert.deepEqual(danglingRefs({ properties: { a: { $ref: '#/$defs/A' } } }), ['#/$defs/A']);
  assert.deepEqual(danglingRefs({ properties: { a: { $ref: 'https://example.invalid/s' } } }), []);
});

test('units: removals never mutate the input and strictly reduce complexity', () => {
  const s = fixtureSpec();
  const before = JSON.stringify(s);
  const r = applyRemovals(s, ['tool:y'], roles);
  assert.equal(JSON.stringify(s), before);
  assert.ok(lessComplex(complexity(r.spec, roles), complexity(s, roles)));
});

test('units: names containing ":" are handled', () => {
  const spec = { tools: [{ name: 'C' }, { name: 'a:b', inputSchema: { type: 'object', properties: { 'p:q': { type: 'string' } } } }, { name: 'z' }] };
  const rr = { target: 'a:b', control: 'C' };
  const units = enumerateUnits(spec, rr);
  assert.ok(units.includes('prop:a:b:p:q'));
  const r = applyRemovals(spec, ['prop:a:b:p:q', 'tool:z'], rr);
  assert.equal(r.valid, true);
  assert.deepEqual(r.spec.tools[1].inputSchema.properties, {});
});

const P = makePredicate({ tool: 'T', control: 'C' });
const ref = (o = {}) => ({ status: 'observed', exposed: true, called: true, ...o });
const tgt = (o = {}) => ({ status: 'observed', listRequested: true, controlCalled: true, targetCalled: false, ...o });

test('predicate: only reference-pass + control-called + target-not-called is the failure', () => {
  assert.equal(evaluatePair(P, ref(), tgt()).verdict, 'SAME_FAILURE');
  assert.equal(evaluatePair(P, ref(), tgt({ targetCalled: true })).verdict, 'DIFFERENT_OR_PASS');
  assert.equal(evaluatePair(P, ref({ exposed: false, called: false }), tgt()).verdict, 'DIFFERENT_OR_PASS');
});

test('predicate: missing evidence, auth, timeouts and an unexercised control stay UNRESOLVED', () => {
  assert.equal(evaluatePair(P, ref(), tgt({ controlCalled: false })).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), tgt({ listRequested: false })).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), { status: 'auth_unavailable', reason: 'suspended' }).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), { status: 'timeout' }).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), { status: 'startup_failed' }).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, { status: 'failed' }, tgt()).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), null).verdict, 'UNRESOLVED');
});

test('predicate: a dropped whole tool list is the failure only when the sentinel proves Kiro was working', () => {
  const whole = evaluatePair(P, ref(), tgt({ controlCalled: false, sentinelCalled: true }));
  assert.equal(whole.verdict, 'SAME_FAILURE');
  assert.equal(whole.scope, 'whole_list');
  assert.equal(evaluatePair(P, ref(), tgt({ controlCalled: false, sentinelCalled: false })).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), tgt({ controlCalled: false, sentinelCalled: true, listRequested: false })).verdict, 'UNRESOLVED');
  assert.equal(evaluatePair(P, ref(), tgt({ sentinelCalled: true })).scope, undefined);
});

test('kiro: sentinel calls are tracked apart from the server under test', () => {
  const meta = { _meta: { 'io.modelcontextprotocol/clientInfo': { name: 'kiro', version: '1' } } };
  const obs = [
    { pid: 1, server: 'probe', direction: 'in', method: 'tools/list', payload: { params: meta } },
    { pid: 1, server: 'probe', method: 'tools/list' },
    { pid: 2, server: 'sentinel', direction: 'in', method: 'tools/call', payload: { params: { ...meta, name: 'splinter_sentinel_ping' } } },
    { pid: 2, server: 'sentinel', method: 'tools/call', tool: 'splinter_sentinel_ping' },
  ];
  const r = classifyKiro({ exitCode: 0, timedOut: false, events: [], obs, control: 'C', target: 'T' });
  assert.equal(r.status, 'observed');
  assert.equal(r.listRequested, true);
  assert.equal(r.sentinelCalled, true);
  assert.deepEqual(r.calls, []);
  assert.equal(r.controlCalled, false);
});

test('predicate: combine never relaxes; mixed is UNRESOLVED; hash is stable', () => {
  const S = { verdict: 'SAME_FAILURE' };
  const D = { verdict: 'DIFFERENT_OR_PASS' };
  assert.equal(combine([S, S, S]), 'SAME_FAILURE');
  assert.equal(combine([D, D]), 'DIFFERENT_OR_PASS');
  assert.equal(combine([S, D, S]), 'UNRESOLVED');
  assert.equal(combine([]), 'UNRESOLVED');
  assert.equal(predicateHash(P), predicateHash(makePredicate({ tool: 'T', control: 'C' })));
  assert.notEqual(predicateHash(P), predicateHash(makePredicate({ tool: 'T2', control: 'C' })));
});

// Test-only oracle: the "failure" persists while unit 'prop:T:a' is kept.
const fakeOracle = (needed) => async (removed) => (needed.every((u) => !removed.includes(u)) ? 'SAME_FAILURE' : 'DIFFERENT_OR_PASS');

test('ddmin: reduces to the needed unit and certifies 1-minimality', async () => {
  const units = enumerateUnits(fixtureSpec(), roles);
  const events = [];
  const r = await reduce({ units, validate: (rm) => applyRemovals(fixtureSpec(), rm, roles), oracle: fakeOracle(['prop:T:a']), maxTrials: 40, onEvent: (e) => events.push(e) });
  // schema:T:$defs cannot be removed while prop:T:a references it (invalid candidate, not counted)
  assert.deepEqual(r.retained.sort(), ['prop:T:a', 'schema:T:$defs']);
  assert.equal(r.oneMinimal, true);
  assert.ok(events.some((e) => e.type === 'candidate.rejected'));
  assert.ok(r.trials <= 40);
});

test('ddmin: a valid Crew proposal is tried first and accepted only on SAME_FAILURE', async () => {
  const units = enumerateUnits(fixtureSpec(), roles);
  const events = [];
  await reduce({ units, validate: (rm) => applyRemovals(fixtureSpec(), rm, roles), oracle: fakeOracle(['prop:T:a']), priority: [['tool:x', 'tool:y']], maxTrials: 40, onEvent: (e) => events.push(e) });
  const first = events.find((e) => e.type === 'experiment.completed');
  assert.equal(first.source, 'crew');
  assert.equal(first.accepted, true);
  const events2 = [];
  await reduce({ units, validate: (rm) => applyRemovals(fixtureSpec(), rm, roles), oracle: fakeOracle(['prop:T:a']), priority: [['prop:T:a']], maxTrials: 40, onEvent: (e) => events2.push(e) });
  const f2 = events2.find((e) => e.type === 'experiment.completed');
  assert.equal(f2.source, 'crew');
  assert.equal(f2.accepted, false);
});

test('ddmin: budget exhaustion is reported and never claims minimality', async () => {
  const units = enumerateUnits(fixtureSpec(), roles);
  const r = await reduce({ units, validate: (rm) => applyRemovals(fixtureSpec(), rm, roles), oracle: fakeOracle(['prop:T:a']), maxTrials: 1 });
  assert.equal(r.stoppedBy, 'BUDGET');
  assert.equal(r.oneMinimal, false);
});

test('ddmin: UNRESOLVED trials are never accepted and block the certificate', async () => {
  const units = ['tool:x', 'tool:y'];
  const r = await reduce({ units, validate: () => ({ valid: true, reason: null }), oracle: async () => 'UNRESOLVED', maxTrials: 20 });
  assert.deepEqual(r.removed, []);
  assert.equal(r.oneMinimal, false);
});

test('crew: proposal parsing validates vocabulary and shape', () => {
  const units = ['tool:x', 'tool:y', 'prop:T:a'];
  assert.deepEqual(parseProposal('```json\n{"remove":["tool:y","tool:x"],"rationale":"unrelated"}\n```', units).proposal.remove, ['tool:x', 'tool:y']);
  assert.equal(parseProposal('Sure! {"remove":["tool:x"],"rationale":"r"} hope that helps', units).ok, true);
  assert.equal(parseProposal('{"remove":["tool:T"],"rationale":"r"}', units).code, 'PROPOSAL_OUT_OF_VOCABULARY');
  assert.equal(parseProposal('{"remove":[],"rationale":"r"}', units).code, 'AGENT_OUTPUT_INVALID');
  assert.equal(parseProposal('{"remove":["tool:x"],"rationale":"r","shell":"rm -rf /"}', units).code, 'AGENT_OUTPUT_INVALID');
  assert.equal(parseProposal('{"remove":["tool:x","tool:y","prop:T:a"],"rationale":"r"}', units).code, 'PROPOSAL_REMOVES_EVERYTHING');
  assert.equal(parseProposal('no json here', units).code, 'AGENT_OUTPUT_INVALID');
  assert.equal(parseProposal('', units).code, 'EMPTY_OUTPUT');
});

test('kiro: classification uses the server log, not narration', () => {
  const obs = [
    { pid: 1, method: 'notifications/initialized', client: { name: 'kiro', version: '0.66.145' } },
    { pid: 1, method: 'tools/list' },
    { pid: 1, method: 'tools/call', tool: 'C' },
    { pid: 9, method: 'tools/call', tool: 'T' }, // another client's process: ignored
  ];
  const events = [{ type: 'sessionUpdate', data: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'I called T. DONE' } } } }];
  const r = classifyKiro({ exitCode: 0, timedOut: false, events, obs, control: 'C', target: 'T' });
  assert.equal(r.status, 'observed');
  assert.equal(r.controlCalled, true);
  assert.equal(r.targetCalled, false);
  assert.equal(r.listRequested, true);
  assert.deepEqual(r.clientInfo, { name: 'kiro', version: '0.66.145' });
});

test('kiro: account suspension, startup failure, timeout and other errors are classified separately', () => {
  const base = { obs: [], control: 'C', target: 'T', timedOut: false };
  const suspended = [{ type: 'runError', data: { errorType: 'TemporarilySuspendedError', message: 'Your User ID is temporarily suspended' } }];
  assert.equal(classifyKiro({ ...base, exitCode: 1, events: suspended }).status, 'auth_unavailable');
  assert.equal(classifyKiro({ ...base, exitCode: 3, events: [] }).status, 'startup_failed');
  assert.equal(classifyKiro({ ...base, exitCode: null, timedOut: true, events: [] }).status, 'timeout');
  assert.equal(classifyKiro({ ...base, exitCode: 1, events: [{ type: 'runError', data: { errorType: 'X', message: 'blocked by MCP governance policy' } }] }).status, 'policy_denied');
  assert.equal(classifyKiro({ ...base, exitCode: 2, events: [] }).status, 'error');
});

test('kiro: modern stateless requests are attributed from per-request clientInfo', () => {
  const meta = (name) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name, version: '3.8.1' } } });
  const obs = [
    { pid: 4, direction: 'in', method: 'server/discover', payload: { method: 'server/discover', params: meta('kiro') } },
    { pid: 5, direction: 'in', method: 'tools/list', payload: { method: 'tools/list', params: meta('kiro') } },
    { pid: 5, method: 'tools/list' },
    { pid: 5, direction: 'in', method: 'tools/call', payload: { method: 'tools/call', params: { ...meta('kiro'), name: 'C' } } },
    { pid: 5, method: 'tools/call', tool: 'C' },
    { pid: 6, direction: 'in', method: 'tools/call', payload: { method: 'tools/call', params: { ...meta('other'), name: 'T' } } },
    { pid: 6, method: 'tools/call', tool: 'T' }, // another client's process: ignored
  ];
  const r = classifyKiro({ exitCode: 0, timedOut: false, events: [], obs, control: 'C', target: 'T' });
  assert.equal(r.status, 'observed');
  assert.equal(r.listRequested, true);
  assert.equal(r.controlCalled, true);
  assert.equal(r.targetCalled, false);
  assert.equal(r.clientInfo.name, 'kiro');
});

test('kiro: a clean finish with no Kiro-attributed probe traffic is unresolved, not a non-call', () => {
  const obs = [{ pid: 1, method: 'process/start', tools: 2 }, { pid: 1, method: 'tools/list' }];
  const r = classifyKiro({ exitCode: 0, timedOut: false, events: [], obs, control: 'C', target: 'T' });
  assert.equal(r.status, 'unattributed');
  assert.equal(r.targetCalled, false);
});

test('kiro: argv is an array with scoped trust and no trust-all', () => {
  const a = kiroArgs({ prompt: probePrompt({ control: 'C', target: 'we"ird name' }) });
  assert.ok(!a.includes('--trust-all-tools') && !a.includes('-a'));
  assert.ok(a.includes('--trust-tools=@probe,@sentinel'));
  assert.ok(a.includes('--require-mcp-startup'));
  assert.match(a.at(-1), /"we\\"ird name"/);
});

test('zip: deterministic round trip; unsafe names rejected', () => {
  const files = [{ name: 'b.txt', data: Buffer.from('bbbb'.repeat(100)) }, { name: 'dir/a.json', data: Buffer.from('{}') }];
  const z1 = writeZip(files);
  const z2 = writeZip([...files].reverse());
  assert.ok(z1.equals(z2));
  const back = readZip(z1);
  assert.deepEqual(back.map((f) => f.name), ['b.txt', 'dir/a.json']);
  assert.equal(back[0].data.toString(), 'bbbb'.repeat(100));
  assert.throws(() => writeZip([{ name: '../evil', data: Buffer.from('x') }]));
  assert.throws(() => writeZip([{ name: '/abs', data: Buffer.from('x') }]));
  assert.throws(() => writeZip([{ name: 'a/../../b', data: Buffer.from('x') }]));
  const corrupt = Buffer.from(z1);
  corrupt[40] ^= 0xff;
  assert.throws(() => readZip(corrupt));
});

test('export scan: personal data, private paths and configured secrets block export', () => {
  const f = (name, s) => ({ name, data: Buffer.from(s) });
  assert.equal(scanFiles([f('a.md', 'clean text')], {}).length, 0);
  assert.equal(scanFiles([f('a.md', 'contact me: person@example.com')], {})[0].rule, 'email');
  assert.equal(scanFiles([f('a.md', 'at /home/alice/project')], {})[0].rule, 'home-path');
  assert.equal(scanFiles([f('a.md', 'C:\\Users\\Bob\\x')], {})[0].rule, 'home-path');
  assert.equal(scanFiles([f('a.md', 'key=AKIAABCDEFGHIJKLMNOP')], {})[0].rule, 'aws-access-key');
  assert.equal(scanFiles([f('a.md', 'value s3cr3t-v4lue-123')], { KIRO_API_KEY: 's3cr3t-v4lue-123' })[0].rule, 'configured-secret');
});

test('crew reducer agent stays tool-free with file reads explicitly denied', async () => {
  const { readFileSync } = await import('node:fs');
  const a = JSON.parse(readFileSync(new URL('../.kiro/agents/splinter-reducer.json', import.meta.url), 'utf8'));
  assert.deepEqual(a.tools, []);
  assert.deepEqual(a.allowedTools, []);
  assert.deepEqual(a.mcpServers, {});
  assert.equal(a.includeMcpJson, false);
  // Kiro's V3 upgrader adds `fs_read ./** allow` to agents without permissions; an explicit deny keeps it unchanged.
  assert.equal(a.kiroUpgrade, undefined);
  assert.ok(a.permissions.rules.length > 0 && a.permissions.rules.every((r) => r.effect === 'deny'));
});
