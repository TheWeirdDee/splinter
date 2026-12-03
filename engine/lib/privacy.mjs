export function redact(value, env = process.env) {
  let text = JSON.stringify(value);
  for (const [key, secret] of Object.entries(env)) {
    if (!/(?:secret|token|password|api_key)$/i.test(key) || !secret || secret.length < 8) continue;
    for (const encoded of [secret, Buffer.from(secret).toString('base64'), encodeURIComponent(secret)]) {
      text = text.split(JSON.stringify(encoded).slice(1, -1)).join('[REDACTED]');
    }
  }
  text = text.replace(/(?:AKIA|ASIA)[0-9A-Z]{16}|(?:sk|ghp|github_pat|xox[bap])[-_][A-Za-z0-9_-]{16,}/g, '[REDACTED]');
  return JSON.parse(text);
}

export function boundedJson(text, maxBytes = 262144, maxDepth = 40) {
  if (Buffer.byteLength(text) > maxBytes) throw new Error('JSON exceeds byte limit');
  // Bound nesting before JSON.parse and validation allocate objects.
  let depth = 0, quoted = false, escaped = false;
  for (const c of text) {
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '[' || c === '{') { if (++depth > maxDepth) throw new Error('JSON exceeds depth limit'); }
    else if (c === ']' || c === '}') depth--;
  }
  return JSON.parse(text);
}
