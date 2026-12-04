import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { blocked } from '../scripts/hooks/guard-evidence.mjs';

const guard = new URL('../scripts/hooks/guard-evidence.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const run = (event) => spawnSync(process.execPath, [guard], { input: JSON.stringify(event), encoding: 'utf8' });

test('evidence guard blocks writes to recorded evidence', () => {
  assert.equal(blocked({ tool_input: { path: 'cases/basic-stdio/evidence.json', command: 'create' } }).length, 1);
  assert.equal(blocked({ tool_input: { path: 'evidence/crew-check.json' } }).length, 1);
  assert.equal(blocked({ tool_input: { command: 'echo {} > cases/basic-stdio/evidence.json' } }).length, 1);
  assert.equal(blocked({ tool_input: { command: "sed -i 's/a/b/' evidence/crew-check.json" } }).length, 1);
  const r = run({ tool_name: 'fs_write', tool_input: { path: 'cases/x/evidence.json', file_text: '{}' } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /record-evidence\.mjs/);
});

test('evidence guard allows reads, recorders and unrelated edits', () => {
  assert.equal(blocked({ tool_input: { command: 'cat cases/basic-stdio/evidence.json' } }).length, 0);
  assert.equal(blocked({ tool_input: { command: 'node scripts/record-evidence.mjs --data .data --run x > /tmp/log' } }).length, 0);
  assert.equal(blocked({ tool_input: { path: 'README.md', file_text: 'see cases/<id>/evidence.json > here' } }).length, 0);
  assert.equal(blocked({ tool_input: { path: 'cases/basic-stdio/case.json' } }).length, 0);
  assert.equal(run({ tool_name: 'fs_read', tool_input: { path: 'cases/x/evidence.json' } }).status, 0);
  assert.equal(run({}).status, 0);
});

test('development agent wires its hooks to scripts that exist; reducer stays tool-free', () => {
  const dev = JSON.parse(readFileSync(new URL('../.kiro/agents/splinter-dev.json', import.meta.url), 'utf8'));
  const triggers = new Set(dev.hooks.map((h) => h.trigger));
  for (const t of ['agentSpawn', 'preToolUse', 'stop']) assert.ok(triggers.has(t), t);
  // V3 tool names: a matcher on the old execute_bash name would silently never fire.
  assert.deepEqual(dev.hooks.filter((h) => h.trigger === 'preToolUse').map((h) => h.matcher).sort(), ['shell', 'write']);
  for (const h of dev.hooks) {
    for (const script of h.action.command.match(/scripts\/[\w/.-]+\.mjs/g) ?? []) assert.ok(existsSync(new URL(`../${script}`, import.meta.url)), script);
  }
  const reducer = JSON.parse(readFileSync(new URL('../.kiro/agents/splinter-reducer.json', import.meta.url), 'utf8'));
  assert.deepEqual(reducer.tools, []);
  assert.equal(reducer.hooks, undefined);
});
