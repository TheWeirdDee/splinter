// Deterministic JSON canonicalisation (sorted object keys, no whitespace) and SHA-256 digests.
// Used to hash specs, predicates and candidates so the same input always has the same identity.
import { createHash } from 'node:crypto';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** @param {unknown} value @returns {string} */
export function canonicalize(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number cannot be canonicalised');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    for (const k of keys) if (UNSAFE_KEYS.has(k)) throw new TypeError(`unsafe object key: ${k}`);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(/** @type {any} */ (value)[k])}`).join(',')}}`;
  }
  throw new TypeError(`value of type ${typeof value} cannot be canonicalised`);
}

/** @param {string | Uint8Array} data */
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** @param {unknown} value */
export const digest = (value) => sha256(canonicalize(value));
