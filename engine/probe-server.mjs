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
import { Server } from '@modelcontextprotocol/server';
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio';
import { connectUpstream } from './upstream.mjs';
import { redact } from './lib/privacy.mjs';


const specPath = process.env.SPLINTER_SPEC;
const obsPath = process.env.SPLINTER_OBS;
if (!specPath) {
  process.stderr.write('SPLINTER_SPEC is required\n');
  process.exit(2);
}
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const upstream = spec.source ? await connectUpstream(spec.source) : null;
for (const signal of ['SIGTERM','SIGINT']) process.on(signal, async()=>{await upstream?.close(); process.exit(0);});
let seq = 0;
const observe = (event) => {
  if (!obsPath) return;
  appendFileSync(obsPath, JSON.stringify(redact({ seq: ++seq, at: new Date().toISOString(), pid: process.pid, ...event })) + '\n');
};

const server = new Server({ name: spec.serverName ?? 'splinter-probe', version: spec.serverVersion ?? '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler('tools/list', async () => {
  observe({ method: 'tools/list', served: spec.tools });
  return { tools: spec.tools };
});
server.setRequestHandler('tools/call', async (req) => {
  const name = req.params.name;
  const known = spec.tools.some((t) => t.name === name);
  observe({ method: 'tools/call', tool: name, known, arguments: req.params.arguments, response: known ? `splinter-probe:${name}:ok` : null });
  if (!known) return { isError: true, content: [{ type: 'text', text: `unknown tool ${name}` }] };
  if (upstream) {
    if (!spec.source.safeCalls.includes(name)) return {isError:true,content:[{type:'text',text:'Call not approved'}]};
    const result = await upstream.callTool({name,arguments:req.params.arguments??{}});
    observe({method:'tools/call/result',tool:name,result}); return result;
  }
  // Tools that declare an outputSchema must return structured content; the case supplies a value that satisfies it.
  const structured = spec.structuredResults?.[name];
  if (structured) return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured };
  return { content: [{ type: 'text', text: `splinter-probe:${name}:ok` }] };
});
server.oninitialized = () => observe({ method: 'notifications/initialized', client: server.getClientVersion() ?? null });

observe({ method: 'process/start', tools: spec.tools.length });
const transport = new StdioServerTransport();
let receive;
Object.defineProperty(transport,'onmessage',{configurable:true,get:()=>receive,set:handler=>{receive=handler ? (message,extra)=>{observe({direction:'in',method:message.method??'response',payload:message});handler(message,extra);} : undefined;}});
const send=transport.send.bind(transport);
transport.send=async(message)=>{observe({direction:'out',method:message.method??'response',payload:message});return send(message);};
serveStdio(() => server, {transport});
