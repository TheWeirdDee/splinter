// Static checks with no extra dependencies: every module parses, every approved case loads, the export template lockfile
// matches its package.json, and no tracked text file contains secret-shaped strings.
import { readFileSync, statSync, existsSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listCases } from '../engine/case.mjs';
import { scanFiles } from '../engine/export.mjs';

const root = join(fileURLToPath(import.meta.url), '..', '..');
// Exactly the files git would publish (tracked + untracked-not-ignored); ignored private files are out of scope.
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root })
  .toString('utf8').split('\0').filter(Boolean).map((f) => join(root, f)).filter((f) => existsSync(f) && statSync(f).isFile());

let failures = 0;
const fail = (m) => { failures += 1; console.error(`FAIL ${m}`); };

for (const f of files.filter((x) => ['.mjs', '.js'].includes(extname(x)))) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { fail(`syntax ${relative(root, f)}: ${String(e.stderr).split('\n')[0]}`); }
}

try {
  const cases = listCases();
  console.log(`cases: ${cases.map((c) => `${c.id} (${c.spec.tools.length} tools, ${c.units.length} units, hosted=${c.hosted})`).join('; ') || 'none'}`);
} catch (e) { fail(`case definitions: ${e.message}`); }

const tpl = JSON.parse(readFileSync(join(root, 'export-template', 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(root, 'export-template', 'package-lock.json'), 'utf8'));
for (const [dep, ver] of Object.entries(tpl.dependencies)) {
  if (lock.packages[`node_modules/${dep}`]?.version !== ver) fail(`export-template lockfile does not pin ${dep}@${ver}`);
}

const text = files.filter((f) => ['.mjs', '.js', '.json', '.md', '.html', '.css', '.txt', '.example', '.yml', '.yaml', '.svg'].includes(extname(f)) && !f.endsWith('package-lock.json'));
// The scanner flags email addresses and home paths; these files are allowed to mention them as examples or rules.
const RULE_FILES = new Set(['engine/export.mjs', 'test/core.test.mjs', 'scripts/check.mjs']);
// Vendored third-party bundles (web/assets/vendor) are unmodified upstream files, documented in vendor/README.txt.
const scanned = text.filter((f) => { const r = relative(root, f).split('\\').join('/'); return !RULE_FILES.has(r) && !r.startsWith('web/assets/vendor/'); });
const findings = scanFiles(scanned.map((f) => ({ name: relative(root, f), data: readFileSync(f) })), {});
for (const x of findings) fail(`scan ${x.rule} in ${x.file}`);

if (failures) { console.error(`${failures} check(s) failed`); process.exit(1); }
console.log(`ok: ${files.length} files checked`);
