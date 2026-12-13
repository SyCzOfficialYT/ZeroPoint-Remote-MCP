import { timingSafeEqual } from 'node:crypto';

export const MAX_FRAME = 8 * 1024 * 1024;
export const DEVICE_ID = /^[a-z][a-z0-9-]{0,23}$/;
export const TOOL_NAME = /^[a-zA-Z0-9_-]{1,38}$/;

export function secret(value, label) {
  if (typeof value !== 'string' || value.length < 32 || /^(REPLACE|CHANGE|EXAMPLE)/i.test(value))
    throw new Error(label + ' must contain at least 32 characters of random secret material');
  return value;
}
export function equalSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function bearer(header) {
  return typeof header === 'string' && /^Bearer [^\s]+$/i.test(header) ? header.slice(7) : '';
}
export function secureUrl(raw, protocol) {
  const url = new URL(raw);
  if (url.protocol !== protocol || url.username || url.password || url.search || url.hash)
    throw new Error('Expected a ' + protocol + ' URL without credentials, query or fragment');
  return url;
}
export function deviceSecrets(raw, allowEmpty=false) {
  const obj = JSON.parse(raw || '{}');
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') throw new Error('Invalid device map');
  const map = new Map();
  for (const [id, token] of Object.entries(obj)) {
    if (!DEVICE_ID.test(id)) throw new Error('Invalid device ID: ' + id);
    secret(token, 'Device token');
    if ([...map.values()].includes(token)) throw new Error('Device secrets must be unique');
    map.set(id, token);
  }
  if (!map.size && !allowEmpty) throw new Error('Enroll at least one device explicitly');
  return map;
}
export function allowedTools(raw) {
  const names = new Set((raw || '').split(',').map(s => s.trim()).filter(Boolean));
  if (!names.size || [...names].some(n => n !== '*' && !TOOL_NAME.test(n)))
    throw new Error('Set ZP_ALLOWED_TOOLS to explicit tool names or * to opt into all local tools');
  return name => TOOL_NAME.test(name) && (names.has('*') || names.has(name));
}
export function parseFrame(data) {
  if (Buffer.byteLength(data) > MAX_FRAME) throw new Error('Frame too large');
  const value = JSON.parse(data.toString());
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid frame');
  return value;
}
export function cleanTools(tools) {
  if (!Array.isArray(tools) || tools.length > 200) throw new Error('Invalid tool catalog');
  const result = new Map();
  for (const t of tools) {
    if (!t || typeof t.name !== 'string' || !TOOL_NAME.test(t.name) || result.has(t.name) ||
        !t.inputSchema || t.inputSchema.type !== 'object') throw new Error('Invalid tool schema');
    result.set(t.name, { name: t.name, description: String(t.description || '').slice(0, 12000),
      inputSchema: t.inputSchema, ...(t.annotations ? {annotations:t.annotations} : {}) });
  }
  return result;
}

/** Defense in depth: bound argument structure before handing it to a local validator.
 * Does not replace dependency patching or OS access controls.
 */
export function validToolArguments(args) {
  if(!args || Array.isArray(args) || typeof args!=='object')return false;
  const stack=[[args,0]];let nodes=0;
  while(stack.length){
    const [value,depth]=stack.pop();
    if(++nodes>100000||depth>32)return false;
    if(value===null||typeof value==='string'||typeof value==='boolean')continue;
    if(typeof value==='number'){if(!Number.isFinite(value))return false;continue;}
    if(typeof value!=='object')return false;
    const entries=Array.isArray(value)?value:Object.values(value);
    if(entries.length>(Array.isArray(value)?20000:2048))return false;
    if(nodes+stack.length+entries.length>100000)return false;
    for(const entry of entries)stack.push([entry,depth+1]);
  }
  return true;
}
