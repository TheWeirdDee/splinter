// Reduction grammar for a discovery case. A probe spec is a list of MCP tool definitions; the removable units are
//   tool:<name>                       remove a whole tool (never the target or the control tool)
//   field:<name>:<key>                remove an optional top-level field of the target tool (description, title,
//                                     annotations, outputSchema, _meta)
//   prop:<name>:<property>            remove one inputSchema property of the target tool (and its "required" entry)
//   schema:<name>:<keyword>           remove an optional inputSchema keyword of the target tool ($defs, required,
//                                     additionalProperties, $schema, description, title)
// Units have stable, sorted IDs so reduction order is deterministic. Applying a set of removals never adds content,
// and a candidate whose $ref no longer resolves is reported invalid instead of being "repaired".
import { canonicalize } from './canonical.mjs';

export const GRAMMAR_VERSION = 'discovery-units/1';
const TOOL_FIELDS = ['description', 'title', 'annotations', 'outputSchema', '_meta'];
const SCHEMA_KEYWORDS = ['$defs', 'definitions', 'required', 'additionalProperties', '$schema', 'description', 'title'];

/**
 * @typedef {{ name: string, inputSchema?: any, [k: string]: unknown }} Tool
 * @typedef {{ serverName?: string, serverVersion?: string, tools: Tool[] }} Spec
 */

/** @param {Spec} spec @param {{ target: string, control: string }} roles @returns {string[]} */
export function enumerateUnits(spec, { target, control }) {
  const units = [];
  for (const t of spec.tools) {
    if (t.name !== target && t.name !== control) units.push(`tool:${t.name}`);
  }
  const tt = spec.tools.find((t) => t.name === target);
  if (tt) {
    for (const f of TOOL_FIELDS) if (f in tt) units.push(`field:${target}:${f}`);
    const props = tt.inputSchema?.properties;
    if (props && typeof props === 'object') for (const p of Object.keys(props)) units.push(`prop:${target}:${p}`);
    for (const k of SCHEMA_KEYWORDS) if (tt.inputSchema && k in tt.inputSchema) units.push(`schema:${target}:${k}`);
  }
  const walk = (node,path) => {
    if (!node || typeof node!=='object' || Array.isArray(node)) return;
    for(const [key,value] of Object.entries(node)) {
      const pointer=path+'/'+key.replace(/~/g,'~0').replace(/\//g,'~1');
      if(path !== '' && ['description','title','examples','default'].includes(key)) units.push(`node:${target}:${pointer}`);
      if(key==='properties' && path !== '' && value && typeof value==='object') {
        for(const name of Object.keys(value)) units.push(`node:${target}:${pointer}/${name.replace(/~/g,'~0').replace(/\//g,'~1')}`);
      }
      walk(value,pointer);
    }
  };
  walk(tt?.inputSchema,'');
  return units.sort();
}

/** Parse a unit ID; names and property keys may contain ':' so only the prefix and the first separator are fixed. */
function parseUnit(unit, target) {
  const kind = unit.slice(0, unit.indexOf(':'));
  const rest = unit.slice(kind.length + 1);
  if (kind === 'tool') return { kind, tool: rest };
  if (!rest.startsWith(`${target}:`)) throw new Error(`unit ${unit} does not belong to target ${target}`);
  return { kind, tool: target, key: rest.slice(target.length + 1) };
}

/**
 * Remove the given units from a deep copy of the spec.
 * @param {Spec} spec @param {string[]} removed @param {{ target: string, control: string }} roles
 * @returns {{ spec: Spec, valid: boolean, reason: string | null }}
 */
export function applyRemovals(spec, removed, { target, control }) {
  const out = /** @type {Spec} */ (structuredClone(spec));
  const drop = new Set();
  for (const unit of removed) {
    const u = parseUnit(unit, target);
    if (u.kind === 'tool') {
      if (u.tool === target || u.tool === control) return { spec: out, valid: false, reason: `protected tool ${u.tool}` };
      drop.add(u.tool);
      continue;
    }
    const tt = out.tools.find((t) => t.name === target);
    if (!tt) return { spec: out, valid: false, reason: 'target tool missing' };
    if (u.kind === 'field') delete tt[u.key];
    else if (u.kind === 'prop') {
      if (tt.inputSchema?.properties) delete tt.inputSchema.properties[u.key];
      if (Array.isArray(tt.inputSchema?.required)) {
        tt.inputSchema.required = tt.inputSchema.required.filter((r) => r !== u.key);
      }
    } else if (u.kind === 'node') {
      const segments=u.key.slice(1).split('/').map(x=>x.replace(/~1/g,'/').replace(/~0/g,'~'));
      let parent=tt.inputSchema;
      for(const segment of segments.slice(0,-1)) parent=parent?.[segment];
      if(parent && typeof parent==='object') delete parent[segments.at(-1)];
      if(segments.at(-2)==='properties') {
        let owner=tt.inputSchema; for(const segment of segments.slice(0,-2)) owner=owner?.[segment];
        if(Array.isArray(owner?.required)) owner.required=owner.required.filter(x=>x!==segments.at(-1));
      }
    } else if (u.kind === 'schema') {
      if (tt.inputSchema) delete tt.inputSchema[u.key];
    } else return { spec: out, valid: false, reason: `unknown unit kind ${u.kind}` };
  }
  out.tools = out.tools.filter((t) => !drop.has(t.name));
  const dangling = danglingRefs(out.tools.find((t) => t.name === target)?.inputSchema);
  if (dangling.length) return { spec: out, valid: false, reason: `unresolved $ref ${dangling[0]}` };
  return { spec: out, valid: true, reason: null };
}

/** Local "#/..." references that no longer resolve inside the same schema. */
export function danglingRefs(schema) {
  if (!schema || typeof schema !== 'object') return [];
  const refs = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === 'object') {
      if (typeof node.$ref === 'string') refs.push(node.$ref);
      Object.values(node).forEach(walk);
    }
  };
  walk(schema);
  return refs.filter((ref) => {
    if (!ref.startsWith('#')) return false;
    let cur = schema;
    for (const raw of ref.slice(1).split('/').filter(Boolean)) {
      const seg = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
      if (cur && typeof cur === 'object' && seg in cur) cur = cur[seg];
      else return true;
    }
    return false;
  });
}

/** Complexity: number of remaining removable units, then canonical byte length (lexicographic). */
export function complexity(spec, roles) {
  return { units: enumerateUnits(spec, roles).length, bytes: Buffer.byteLength(canonicalize(spec), 'utf8') };
}

export const lessComplex = (a, b) => a.units < b.units || (a.units === b.units && a.bytes < b.bytes);
