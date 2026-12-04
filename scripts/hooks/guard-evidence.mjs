#!/usr/bin/env node
// Kiro CLI preToolUse hook for the splinter-dev agent. Recorded evidence must come from a finished real run
// (scripts/record-evidence.mjs, scripts/crew-check.mjs), never from an agent editing the file. Exit code 2 blocks the
// tool call and the message on stderr goes back to the agent.
// Reads the hook event JSON on stdin. A path field naming an evidence file is blocked; a shell command is blocked only
// when it writes to one (redirect, tee, cp, mv, sed -i, rm, truncate) and is not one of the two recording scripts.
import { readFileSync } from 'node:fs';

const EVIDENCE_PATH = /(^|[\\/])(cases[\\/][^\\/\s]+[\\/]evidence\.json|evidence[\\/]crew-check\.json)$/;
const EVIDENCE_IN_TEXT = /(cases[\\/][^\\/\s'"]+[\\/]evidence\.json|evidence[\\/]crew-check\.json)/;
const WRITES = /(>|\btee\b|\bcp\b|\bmv\b|\bsed\s+-i|\brm\b|\btruncate\b|writeFile)/;
const RECORDERS = /scripts[\\/](record-evidence|crew-check)\.mjs/;

export function blocked(event) {
  if (/read/i.test(String(event?.tool_name ?? ''))) return []; // reading evidence is always fine
  const hits = [];
  (function walk(v, key = '') {
    if (typeof v === 'string') {
      const s = v.trim();
      if (/path$/i.test(key) && EVIDENCE_PATH.test(s)) hits.push(s);
      if (/^(command|cmd)$/i.test(key) && EVIDENCE_IN_TEXT.test(s) && WRITES.test(s) && !RECORDERS.test(s)) hits.push(s);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  })(event?.tool_input ?? event);
  return hits;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('guard-evidence.mjs')) {
  let event;
  try { event = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }
  const hits = blocked(event);
  if (hits.length) {
    process.stderr.write(`Blocked: this writes recorded evidence (${hits[0].slice(0, 120)}). Evidence files are written only by `
      + `scripts/record-evidence.mjs or scripts/crew-check.mjs from a finished real run; see .kiro/steering/evidence.md.\n`);
    process.exit(2);
  }
  process.exit(0);
}
