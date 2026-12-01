// Approved case definitions. A case is data under cases/<id>/ (case.json + spec.json); the hosted app can only run cases
// listed here, by ID. Nothing in a case is executable: the server command is always Splinter's own probe server.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { digest } from './lib/canonical.mjs';
import { makePredicate, predicateHash } from './lib/predicate.mjs';
import { enumerateUnits } from './lib/units.mjs';

export const CASES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'cases');
const ID = /^[a-z0-9][a-z0-9-]{1,62}$/;

const ToolSchema = z.object({ name: z.string().min(1).max(256) }).passthrough();
export const SpecSchema = z
  .object({ serverName: z.string().max(100).optional(), serverVersion: z.string().max(50).optional(), tools: z.array(ToolSchema).min(2).max(200) })
  .strict();

export const CaseSchema = z
  .object({
    id: z.string().regex(ID),
    version: z.number().int().min(1),
    title: z.string().min(1).max(160),
    summary: z.string().min(1).max(600),
    provenance: z
      .object({
        kind: z.enum(['observed_current', 'observed_historical', 'controlled_fault']),
        observedAt: z.string().max(40).nullable(),
        notes: z.string().max(1200),
      })
      .strict(),
    transport: z.literal('stdio'),
    specFile: z.literal('spec.json'),
    target: z.string().min(1).max(256),
    control: z.string().min(1).max(256),
    budget: z
      .object({
        maxTrials: z.number().int().min(1).max(40),
        exploreRepetitions: z.number().int().min(1).max(3),
        verifyRepetitions: z.number().int().min(3).max(5),
        perProbeMs: z.number().int().min(10_000).max(300_000),
      })
      .strict(),
    hosted: z.boolean(),
  })
  .strict();

/** Load and validate one case directory. Throws on anything malformed. */
export function loadCase(dir) {
  const def = CaseSchema.parse(JSON.parse(readFileSync(join(dir, 'case.json'), 'utf8')));
  const spec = SpecSchema.parse(JSON.parse(readFileSync(join(dir, def.specFile), 'utf8')));
  const names = spec.tools.map((t) => t.name);
  if (new Set(names).size !== names.length) throw new Error(`case ${def.id}: duplicate tool names`);
  if (!names.includes(def.target) || !names.includes(def.control)) throw new Error(`case ${def.id}: target/control missing from spec`);
  if (def.target === def.control) throw new Error(`case ${def.id}: target and control must differ`);
  const predicate = makePredicate({ tool: def.target, control: def.control, repetitions: def.budget.verifyRepetitions });
  const roles = { target: def.target, control: def.control };
  return { ...def, dir, spec, predicate, predicateHash: predicateHash(predicate), specDigest: digest(spec), units: enumerateUnits(spec, roles), roles };
}

/** All approved cases (directories with a case.json). Exploratory catalogs without case.json are ignored. */
export function listCases(root = CASES_DIR) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, 'case.json')))
    .map((d) => loadCase(join(root, d.name)))
    .sort((a, b) => a.id.localeCompare(b.id));
}
