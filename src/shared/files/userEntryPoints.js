// User-defined entry points (FLOW-002, epic 27 FR-167): the per-repo
// "Entry points" setting. Each entry is a repo-relative file path (its
// top-level code is the handler) or `path#symbol` (a function, method or
// other declaration in that file, by qualified name such as `Runner.start`
// or by a unique plain name). Shared by main (the settings store) and the
// worker (Transform applies the list it gets with START_RUN).
//
// Normalising: surrounding whitespace is trimmed, backslashes become forward
// slashes, leading `./` and `/` are removed, and an empty `#symbol` part is
// dropped. An entry is invalid when it is not a string, has no path, or
// climbs out of the repo (`..`). Entries whose file or symbol does not exist
// are valid: they are kept and Transform reports them as unresolved.

/** Most entries a repo can store; more is almost certainly a mistake. */
export const MAX_USER_ENTRY_POINTS = 200;
/** Longest entry accepted, in characters. */
export const MAX_USER_ENTRY_POINT_LENGTH = 1000;

/**
 * @param {unknown} spec
 * @returns {{ok: true, value: string} | {ok: false, message: string}}
 */
export function normaliseUserEntryPoint(spec) {
  if (typeof spec !== 'string') return { ok: false, message: 'An entry point must be a file path or path#symbol.' };
  const trimmed = spec.trim();
  if (trimmed.length > MAX_USER_ENTRY_POINT_LENGTH) {
    return { ok: false, message: `An entry point can be at most ${MAX_USER_ENTRY_POINT_LENGTH} characters.` };
  }
  const hash = trimmed.indexOf('#');
  let filePath = (hash === -1 ? trimmed : trimmed.slice(0, hash)).trim().replace(/\\/g, '/');
  const symbol = hash === -1 ? '' : trimmed.slice(hash + 1).trim();
  for (;;) {
    if (filePath.startsWith('./')) filePath = filePath.slice(2);
    else if (filePath.startsWith('/')) filePath = filePath.slice(1);
    else break;
  }
  filePath = filePath.replace(/\/{2,}/g, '/').replace(/\/$/, '');
  if (filePath === '' || filePath === '.') return { ok: false, message: 'An entry point needs a file path (path or path#symbol).' };
  const segments = filePath.split('/');
  if (segments.includes('..')) return { ok: false, message: 'An entry point must be inside the repository (no "..").' };
  const cleanPath = segments.filter((s) => s !== '.').join('/');
  return { ok: true, value: symbol === '' ? cleanPath : `${cleanPath}#${symbol}` };
}

/**
 * The valid entries of `list`, normalised, first occurrence kept, at most
 * MAX_USER_ENTRY_POINTS. Anything that is not an array gives [].
 *
 * @param {unknown} list
 * @returns {string[]}
 */
export function normaliseUserEntryPoints(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const spec of list) {
    const r = normaliseUserEntryPoint(spec);
    if (!r.ok || seen.has(r.value)) continue;
    seen.add(r.value);
    out.push(r.value);
    if (out.length >= MAX_USER_ENTRY_POINTS) break;
  }
  return out;
}

/**
 * Splits a normalised entry into its file path and symbol (null for a file).
 *
 * @param {string} spec
 * @returns {{path: string, symbol: string|null}}
 */
export function splitUserEntryPoint(spec) {
  const hash = spec.indexOf('#');
  return hash === -1 ? { path: spec, symbol: null } : { path: spec.slice(0, hash), symbol: spec.slice(hash + 1) };
}
