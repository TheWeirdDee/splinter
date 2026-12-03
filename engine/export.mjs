// Reproduction package: build, scan, and verify in a clean room.
// The archive bundles the same engine files Splinter itself runs (copied byte-for-byte), the reduced spec, the immutable
// predicate, expected/observed results, versions, redacted evidence and an issue draft. Verification extracts the exact
// ZIP bytes that will be served into an empty directory, installs pinned dependencies with `npm ci`, and runs
// `node reproduce.mjs` in fresh processes. Only a package that passes is offered as a verified download.
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProcess } from './lib/process.mjs';
import { redact } from './lib/privacy.mjs';
import { sha256, canonicalize } from './lib/canonical.mjs';
import { writeZip, readZip } from './lib/zip.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const GENERATOR = 'splinter-export/1';
const BUNDLED = ['engine/upstream.mjs', 'engine/lib/process.mjs', 'engine/lib/privacy.mjs', 'engine/probe-server.mjs', 'engine/reference-client.mjs', 'engine/reference.mjs', 'engine/kiro.mjs', 'engine/lib/predicate.mjs', 'engine/lib/canonical.mjs'];
const TEMPLATE = ['package.json', 'package-lock.json', 'reproduce.mjs'];

// ---------- secret / private-data scan ----------
const PATTERNS = [
  ['aws-access-key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['bearer', /\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{20,}/],
  ['generic-key', /\b(?:sk|pk|ksk|ghp|gho|github_pat|xox[abp])[-_][A-Za-z0-9_-]{16,}/],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['home-path', /(?:\/root\/|\/home\/[a-z_][a-z0-9_-]*\/|\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\)/],
];
const ALLOW = /** @type {RegExp[]} */ ([]);

/** Scan text files for secrets, personal data and private paths. Exact values of configured secrets are also checked. */
export function scanFiles(files, env = process.env) {
  const findings = [];
  const exact = Object.entries(env).filter(([k, v]) => /(?:secret|token|password|api_key)$/i.test(k) && v?.length >= 8).flatMap(([,v]) => [v, Buffer.from(v).toString('base64'), encodeURIComponent(v)]);
  for (const f of files) {

    const text = f.data.toString('utf8');
    for (const [id, re] of PATTERNS) {
      const m = text.match(re);
      if (m && !ALLOW.some((a) => a.test(m[0]))) findings.push({ file: f.name, rule: id });
    }
    for (const v of exact) if (text.includes(v)) findings.push({ file: f.name, rule: 'configured-secret' });
  }
  return findings;
}

// ---------- build ----------
const j = (v) => Buffer.from(`${JSON.stringify(v, null, 2)}\n`);

export function buildExport({ kase, reducedSpec, reduction, baseline, verification, trace, environment, runId, createdAt }) {
  const short = sha256(canonicalize(reducedSpec)).slice(0, 10);
  const files = [];
  const add = (name, data) => files.push({ name, data: Buffer.isBuffer(data) ? data : Buffer.from(data) });
  for (const f of BUNDLED) add(f, readFileSync(join(root, f)));
  for (const f of TEMPLATE) add(f, readFileSync(join(root, 'export-template', f)));
  add('spec.json', j(reducedSpec));
  add('original.spec.json', j(kase.spec));
  add('predicate.json', j(kase.predicate));
  const lastRef = verification.at(-1)?.reference ?? null;
  const lastTgt = verification.at(-1)?.target ?? null;
  add('expected.json', j({ description: `The reference client lists and successfully calls ${kase.target}.`, observedReference: lastRef }));
  add('observed.json', j({ description: `Kiro calls ${kase.control} from the same server but never calls ${kase.target}.`, observedTarget: lastTgt, verification }));
  add('environment.json', j(environment));
  add('evidence.redacted.jsonl', `${trace.map((t) => JSON.stringify(t)).join('\n')}\n`);
  add('issue.md', issueMarkdown({ kase, reduction, verification, environment }));
  add('README.md', readme({ kase, reduction, environment, short }));
  const payload = files.map((f) => ({ path: f.name, sha256: sha256(f.data), bytes: f.data.length })).sort((a, b) => a.path.localeCompare(b.path));
  const manifest = {
    schema: 1, generator: GENERATOR, runId, createdAt, caseId: kase.id, caseVersion: kase.version,
    provenance: kase.provenance.kind, predicateHash: kase.predicateHash, originalSpecDigest: kase.specDigest,
    reducedSpecDigest: sha256(canonicalize(reducedSpec)), portability: 'dependency_bound',
    dependencies: ['Node.js >= 22', 'npm (installs the pinned packages in package-lock.json)', 'Kiro CLI, signed in (kiro-cli login); runs consume your own Kiro credits', 'Linux, macOS or WSL'],
    reduction: { toolsBefore: reduction.toolsBefore, toolsAfter: reduction.toolsAfter, unitsBefore: reduction.before.units, unitsAfter: reduction.after.units, bytesBefore: reduction.before.bytes, bytesAfter: reduction.after.bytes, oneMinimal: reduction.oneMinimal },
    verification: { repetitions: verification.length, verdicts: verification.map((v) => v.verdict) },
    files: payload,
  };
  add('manifest.json', j(manifest));
  add('SHA256SUMS', `${files.filter((f) => f.name !== 'SHA256SUMS').map((f) => `${sha256(f.data)}  ${f.name}`).sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n')}\n`);
  const zip = writeZip(files);
  return { name: `splinter-repro-${short}.zip`, zip, sha256: sha256(zip), manifest, files };
}

function issueMarkdown({ kase, reduction, verification, environment }) {
  return `# MCP tool ${JSON.stringify(kase.target)} is not used by Kiro CLI ${environment.kiroClient ?? '(version not observed)'}

## Summary
The official MCP TypeScript SDK client (${environment.referenceSdk ?? 'version not observed'}) lists and calls the tool \`${kase.target}\`. Kiro CLI connects to the same stdio server, requests \`tools/list\` and calls the control tool \`${kase.control}\`, but never calls \`${kase.target}\`.

## Environment
- OS: ${environment.os}
- Node.js: ${environment.node}
- Kiro CLI: ${environment.kiroCli ?? 'not observed'} (MCP client info: ${environment.kiroClient ?? 'not observed'})
- Reference: @modelcontextprotocol/sdk ${environment.referenceSdk ?? 'not observed'}
- Transport: stdio

## Steps to reproduce
\`\`\`bash
npm ci
kiro-cli login   # if not already signed in
node reproduce.mjs
\`\`\`

## Expected behaviour
Kiro calls \`${kase.target}\`, as the reference client does (see \`expected.json\`).

## Observed behaviour
Kiro calls \`${kase.control}\` but not \`${kase.target}\` (see \`observed.json\`; evidence comes from the server's own request log).

## Reduced input
${reduction.toolsBefore} tools reduced to ${reduction.toolsAfter}; removable units ${reduction.before.units} reduced to ${reduction.after.units}. ${reduction.oneMinimal ? 'Every single remaining removal was tested and lost the failure (1-minimal for this grammar).' : '1-minimality not established.'}

## Verification
${verification.length} fresh paired runs: ${verification.map((v) => v.verdict).join(', ')}.

## Limitations
Kiro is an agent: the probe asks it to call both tools, and a missing call only counts when the control tool was called in the same run. Results depend on the Kiro CLI version and account; this package needs your own signed-in Kiro CLI.
`;
}

function readme({ kase, reduction, environment, short }) {
  return `# Splinter reproduction ${short}

${kase.title}

**What fails:** the official MCP TypeScript SDK client lists and calls \`${kase.target}\`; Kiro CLI starts the same server, requests the tool list and calls \`${kase.control}\`, but never calls \`${kase.target}\`.

## Run it

Requirements: Node.js 22+, npm, Kiro CLI signed in (\`kiro-cli login\`), Linux, macOS or WSL. Each run uses your own Kiro credits.

\`\`\`bash
npm ci
node reproduce.mjs            # 3 fresh paired runs; add --json for machine-readable output
\`\`\`

| Exit | Meaning |
|---|---|
| 0 | Reproduced in every run |
| 1 | Not reproduced (valid comparison, predicate not met) |
| 2 | Environment problem or mixed/insufficient evidence |
| 3 | Kiro sign-in, account or policy problem |

## Contents

| File | What it is |
|---|---|
| \`spec.json\` | The reduced tool list (${reduction.toolsAfter} of ${reduction.toolsBefore} tools) |
| \`original.spec.json\` | The case before reduction |
| \`predicate.json\` | The exact condition being tested |
| \`expected.json\`, \`observed.json\` | Recorded reference and Kiro observations |
| \`environment.json\` | Versions observed when this package was verified |
| \`evidence.redacted.jsonl\` | Every paired run of the investigation, redacted |
| \`issue.md\` | A draft issue (not published anywhere) |
| \`engine/\` | The probe server, reference client and Kiro adapter, unchanged from Splinter |
| \`SHA256SUMS\` | Checksums of every other file |

Provenance: ${kase.provenance.kind.replace(/_/g, ' ')}. Generated by ${GENERATOR}; verified on ${environment.os} with Kiro CLI ${environment.kiroCli ?? '(not observed)'}.
`;
}

// ---------- clean-room verification ----------
function run(cmd, args, opts) { return runProcess(cmd, args, opts); }

/**
 * Verify the exact ZIP bytes: integrity, checksums, scan, clean install, fresh reproduction.
 * @returns {Promise<{ status: 'verified'|'blocked'|'failed', reason: string|null, exitCode?: number, summary?: object }>}
 */
export async function verifyExport(zipBuf, { repetitions = 3, env = process.env, npm = 'npm', keep = false, cancelled = () => false } = {}) {
  let entries;
  try { entries = readZip(zipBuf); } catch (e) { return { status: 'failed', reason: `archive unreadable: ${e.message}` }; }
  const findings = scanFiles(entries, env);
  if (findings.length) return { status: 'blocked', reason: `scan found ${findings.map((f) => `${f.rule} in ${f.file}`).join(', ')}` };
  const sums = entries.find((e) => e.name === 'SHA256SUMS')?.data.toString('utf8') ?? '';
  for (const e of entries) {
    if (e.name === 'SHA256SUMS') continue;
    if (!sums.includes(`${sha256(e.data)}  ${e.name}\n`)) return { status: 'failed', reason: `checksum missing or wrong for ${e.name}` };
  }
  const dir = mkdtempSync(join(tmpdir(), 'splinter-cleanroom-'));
  try {
    for (const e of entries) {
      mkdirSync(dirname(join(dir, e.name)), { recursive: true });
      writeFileSync(join(dir, e.name), e.data, { mode: 0o644 });
    }
    const cleanEnv = { HOME: env.HOME ?? '', PATH: env.PATH ?? '', LANG: 'C.UTF-8', ...(env.KIRO_API_KEY ? { KIRO_API_KEY: env.KIRO_API_KEY } : {}), ...(env.KIRO_HOME ? { KIRO_HOME: env.KIRO_HOME } : {}), ...(env.SPLINTER_KIRO_BIN ? { SPLINTER_KIRO_BIN: env.SPLINTER_KIRO_BIN } : {}), npm_config_cache: join(dir, '.npm-cache') };
    const exportedSpec=JSON.parse(entries.find(e=>e.name==='spec.json').data.toString());
    for(const reference of Object.values(exportedSpec.source?.envRefs??{})) if(env[reference]!==undefined) cleanEnv[reference]=env[reference];
    const install = await run(npm, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, env: cleanEnv, cancelled, timeoutMs: 300_000 });
    if (install.code !== 0) return { status: 'failed', reason: `npm ci failed (exit ${install.code})` };
    const r = await run(process.execPath, ['reproduce.mjs', '--json', '--repetitions', String(repetitions)], { cwd: dir, env: cleanEnv, cancelled, timeoutMs: 1_200_000 });
    let summary = null;
    try { summary = JSON.parse(r.out.trim().split('\n').pop() ?? ''); } catch { /* reported below */ }
    if (r.code === 0 && summary?.verdict === 'SAME_FAILURE') return { status: 'verified', reason: null, exitCode: 0, summary };
    return { status: 'failed', reason: `reproduce.mjs exited ${r.code}${summary ? ` (${summary.verdict})` : ''}`, exitCode: r.code ?? -1, summary };
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}
