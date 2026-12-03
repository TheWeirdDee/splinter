#!/usr/bin/env node
// TEST FIXTURE ONLY. A stand-in for `kiro-cli` used by integration tests so the reduction and clean-room export machinery
// can be exercised without a Kiro account. It is never referenced by production code, routes, landing visuals or exports.
// Behaviour: reads the generated agent config, connects to every MCP server in it with the MCP SDK, and calls the tools
// the prompt names, in order. Two hard-coded markers simulate client defects (Splinter passes only an allowlisted
// environment to the Kiro process, so the behaviour cannot be configured through env):
//   "fixture-trigger"   in a tool's JSON: that single tool is hidden and never called;
//   "fixture-drop-list" in any tool's JSON: the whole tool list of that server is dropped.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const prompt = process.argv.at(-1);
const names = [...prompt.matchAll(/call the tool named ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
const agent = JSON.parse(readFileSync(join(process.cwd(), '.kiro', 'agents', 'splinter-probe.json'), 'utf8'));
const emit = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
emit({ type: 'runStarted', data: { engine: 'test-fixture' } });
const servers = [];
for (const srv of Object.values(agent.mcpServers)) {
  const client = new Client({ name: 'kiro', version: 'test-fixture' });
  await client.connect(new StdioClientTransport({ command: srv.command, args: srv.args, env: { ...process.env, ...srv.env } }));
  const { tools } = await client.listTools();
  const dropped = tools.some((t) => JSON.stringify(t).includes('fixture-drop-list'));
  const visible = dropped ? [] : tools.filter((t) => !JSON.stringify(t).includes('fixture-trigger'));
  servers.push({ client, visible });
}
for (const name of names) {
  const owner = servers.find((s) => s.visible.some((t) => t.name === name));
  if (owner) await owner.client.callTool({ name, arguments: {} });
}
for (const s of servers) await s.client.close();
emit({ type: 'metadata', data: {} });
process.exit(0);
