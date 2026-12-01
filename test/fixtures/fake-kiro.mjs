#!/usr/bin/env node
// TEST FIXTURE ONLY. A stand-in for `kiro-cli` used by integration tests so the reduction and clean-room export machinery
// can be exercised without a Kiro account. It is never referenced by production code, routes, landing visuals or exports.
// Behaviour: reads the generated agent config, connects to the probe server with the MCP SDK, lists tools, calls the
// control tool, and hides any tool whose JSON definition contains the marker "fixture-trigger" (so it is never called).
// The marker is hard-coded because Splinter deliberately passes only an allowlisted environment to the Kiro process.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const prompt = process.argv.at(-1);
const names = [...prompt.matchAll(/call the tool named ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
const [control, target] = names;
const agent = JSON.parse(readFileSync(join(process.cwd(), '.kiro', 'agents', 'splinter-probe.json'), 'utf8'));
const srv = agent.mcpServers.probe;
const client = new Client({ name: 'kiro', version: 'test-fixture' });
await client.connect(new StdioClientTransport({ command: srv.command, args: srv.args, env: { ...process.env, ...srv.env } }));
const { tools } = await client.listTools();
const visible = tools.filter((t) => !JSON.stringify(t).includes('fixture-trigger'));
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
emit({ type: 'runStarted', data: { engine: 'test-fixture' } });
for (const name of [control, target]) {
  if (visible.some((t) => t.name === name)) await client.callTool({ name, arguments: {} });
}
await client.close();
emit({ type: 'metadata', data: {} });
process.exit(0);
