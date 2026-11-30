// Shared helpers for the lockfile parsers (DEPHL-001).
//
// Every parser returns entries `{ package, version, isDirect, isDev }`. They
// are deduplicated by (package, version), the raw_lockfile_entry primary key:
// an entry is direct if any occurrence is, and dev only if every occurrence is.
// An entry with no version is dropped, unless the format records packages
// without one (allowMissingVersion, CCPP-009: a vcpkg.json port with no
// override); those keep version '' (raw_lockfile_entry.version is NOT NULL).

/**
 * @typedef {{package: string, version: string, isDirect: boolean, isDev: boolean}} LockfileEntry
 */

/**
 * Deduplicates and sorts entries by package then version.
 *
 * @param {Iterable<LockfileEntry>} entries
 * @param {{allowMissingVersion?: boolean}} [options]  keep entries with no version, as version ''
 * @returns {LockfileEntry[]}
 */
export function finaliseEntries(entries, { allowMissingVersion = false } = {}) {
  const byKey = new Map();
  for (const raw of entries) {
    if (!raw || typeof raw.package !== 'string' || raw.package === '') continue;
    const missing = raw.version === undefined || raw.version === null || raw.version === '';
    if (missing ? !allowMissingVersion : typeof raw.version !== 'string') continue;
    const e = missing ? { ...raw, version: '' } : raw;
    const key = `${e.package}\0${e.version}`;
    const prev = byKey.get(key);
    if (prev) {
      prev.isDirect = prev.isDirect || Boolean(e.isDirect);
      prev.isDev = prev.isDev && Boolean(e.isDev);
    } else {
      byKey.set(key, { package: e.package, version: e.version, isDirect: Boolean(e.isDirect), isDev: Boolean(e.isDev) });
    }
  }
  return [...byKey.values()].sort((a, b) => cmp(a.package, b.package) || cmp(a.version, b.version));
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Marks dev-only nodes of a dependency graph: a node is dev when it is
 * reachable from a dev root and not from any production root. Nodes reachable
 * from neither are not dev (unknown is treated as production).
 *
 * @param {(id: string) => Iterable<string>} edgesOf  ids a node depends on
 * @param {Iterable<string>} prodRoots
 * @param {Iterable<string>} devRoots
 * @returns {Set<string>} dev-only node ids
 */
export function devOnlyNodes(edgesOf, prodRoots, devRoots) {
  const reach = (roots) => {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length > 0) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of edgesOf(id) ?? []) if (!seen.has(next)) stack.push(next);
    }
    return seen;
  };
  const prod = reach(prodRoots);
  const dev = reach(devRoots);
  return new Set([...dev].filter((id) => !prod.has(id)));
}

/** Parses JSON, returning null for missing or malformed text (manifests are optional). */
export function tryParseJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Returns `value` when it is a plain object, else `{}`. */
export function objectOr(value) {
  return isObject(value) ? value : {};
}

/**
 * Reads the dependency sections of a package.json.
 *
 * @param {string|null|undefined} manifestText
 * @returns {{prod: Map<string, string>, dev: Map<string, string>} | null}  name → range; null when missing or malformed
 */
export function readPackageJson(manifestText) {
  const pkg = tryParseJson(manifestText);
  if (!isObject(pkg)) return null;
  const prod = new Map();
  const dev = new Map();
  for (const section of ['dependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(objectOr(pkg[section]))) prod.set(name, String(range));
  }
  for (const [name, range] of Object.entries(objectOr(pkg.devDependencies))) {
    if (!prod.has(name)) dev.set(name, String(range));
  }
  return { prod, dev };
}

/** PEP 503 name normalisation: lower case, runs of `-`, `_` and `.` become `-`. */
export function normalisePypiName(name) {
  return String(name).trim().toLowerCase().replace(/[-_.]+/g, '-');
}

/** The distribution name at the start of a PEP 508 requirement string, normalised; null if none. */
export function pep508Name(requirement) {
  const m = /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/.exec(String(requirement ?? ''));
  return m ? normalisePypiName(m[1]) : null;
}
