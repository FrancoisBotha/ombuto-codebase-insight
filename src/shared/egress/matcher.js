import { loadCatalogues } from './catalogue.js';

let bundled;
const normaliseModule = value => value?.replace(/^node:/, '');
const glob = (pattern, value) => new RegExp(`^${pattern.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(value);

/**
 * Matches raw_call {callee_name, receiver_text} records. The caller supplies
 * resolved binding {module, imported?} (including instance types/member paths),
 * shadowed=true for local definitions, and literal argument evidence when known.
 * No import/type inference is attempted from an arbitrary receiver variable name.
 * Vocabulary follows security/matcher.js: callee, receiver globs, module, bare,
 * globals and argument predicates. Missing binding evidence is a non-match.
 */
function matches(entry, call, context) {
  if (context.shadowed) return false;
  const m = entry.matcher;
  const receiver = call.receiver_text ?? null;
  const binding = context.binding;
  if (m.receiver && !m.module && binding) return false;
  const name = receiver === null ? binding?.imported ?? call.callee_name : call.callee_name;
  if (!m.callee.includes('*') && !m.callee.includes(name)) return false;
  if (m.bare && receiver !== null) return false;
  if (m.receiver && (receiver === null || !m.receiver.some(p => glob(p, receiver)))) return false;
  const global = !binding && (receiver === null || ['window', 'globalThis', 'self'].includes(receiver)) && m.globals?.includes(name);
  if (m.module && !global && !m.module.some(mod => normaliseModule(mod) === normaliseModule(binding?.module))) return false;
  if (m.globals && !m.module && !global) return false;
  if (m.argument) {
    const arg = context.arguments?.[m.argument.index];
    if (arg?.kind !== 'literal' || typeof arg.value !== 'string' || !new RegExp(m.argument.textPattern).test(arg.value)) return false;
  }
  if (entry.requiresPersistence && !context.persisted) return false;
  return true;
}

function entries(kind, context = {}) {
  const catalogue = context.catalogue ?? (bundled ??= loadCatalogues());
  return catalogue.catalogues.filter(c => c.languages?.includes(context.language)).flatMap(c => c[kind] ?? []);
}
export function matchCall(call, context = {}) {
  return entries('apis', context).filter(e => matches(e, call, context));
}
/** Also accepts member reads such as navigator.userAgent in raw_call shape. */
export function matchIdentity(call, context = {}) {
  return entries('identities', context).filter(e => matches(e, call, context));
}
export function matchPackage(name, catalogue = bundled ??= loadCatalogues()) {
  if (typeof name !== 'string') return [];
  return catalogue.catalogues.flatMap(c => c.packages ?? []).filter(e => e.name.endsWith('/*') ? name.startsWith(e.name.slice(0, -1)) && name.length > e.name.length - 1 : name === e.name);
}
