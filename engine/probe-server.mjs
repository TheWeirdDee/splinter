#!/usr/bin/env node
// Splinter probe server: an MCP stdio server whose tool list is read verbatim from a JSON spec file, so a case can be
// reduced by editing data, not code. Every request it receives is appended to an observation log (JSONL) with a monotonic
// sequence number. That server-side record is the ground truth for "the client asked for the list" and "the client called
// tool X": it does not depend on what any model says.
//
//   SPLINTER_SPEC=/path/case.json SPLINTER_OBS=/path/obs.jsonl node probe-server.mjs
//
// The spec shape: { "tools": [ { "name": "...", "description": "...", "inputSchema": {...}, "outputSchema"?: {...} } ] }
// Tool definitions are served exactly as written (no normalisation), because the shape is what is under test.
import { readFileSync, appendFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const specPath = process.env.SPLINTER_SPEC;
const obsPath = process.env.SPLINTER_OBS;
if (!specPath) {
  process.stderr.write('SPLINTER_SPEC is required\n');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
let seq = 0;
const observe = (event) => {
  if (!obsPath) return;
  appendFileSync(obsPath, JSON.stringify({ seq: ++seq, at: new Date().toISOString(), pid: process.pid, ...event }) + '\n');
};

const server = new Server({ name: spec.serverName ?? 'splinter-probe', version: spec.serverVersion ?? '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => {
  observe({ method: 'tools/list', served: spec.tools.map((t) => t.name) });
  return { tools: spec.tools };
});
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const known = spec.tools.some((t) => t.name === name);
  observe({ method: 'tools/call', tool: name, known });
  if (!known) return { isError: true, content: [{ type: 'text', text: `unknown tool ${name}` }] };
  return { content: [{ type: 'text', text: `splinter-probe:${name}:ok` }] };
});
server.oninitialized = () => observe({ method: 'notifications/initialized', client: server.getClientVersion() ?? null });

observe({ method: 'process/start', tools: spec.tools.length });
await server.connect(new StdioServerTransport());
