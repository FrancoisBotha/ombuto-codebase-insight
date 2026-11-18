// package-lock.json parser (npm; lockfileVersion 1, 2 and 3).
//
// v2/v3: every `packages["…node_modules/<name>"]` entry with a version is a
// package; `link: true` entries (workspace symlinks) are skipped. Dev comes
// from the entry's `dev: true`. Direct packages are the ones installed right
// under the root (or a workspace folder) whose name the root (or workspace)
// entry lists; when the root entry has no dependency sections the sibling
// package.json is used instead.
//
// v1: the nested `dependencies` tree; direct packages are top-level ones named
// in the sibling package.json (the v1 lockfile does not record them).
import { finaliseEntries, objectOr, readPackageJson } from './common.js';

const NM = 'node_modules/';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `npm:real-name@1.2.3` (an aliased install) → { name, version }; otherwise the inputs. */
function unalias(name, version) {
  const m = /^npm:((?:@[^/]+\/)?[^@]+)@(.+)$/.exec(version);
  return m ? { name: m[1], version: m[2] } : { name, version };
}

function namesOf(entry) {
  const prod = new Set();
  const dev = new Set();
  for (const s of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const n of Object.keys(objectOr(entry[s]))) prod.add(n);
  }
  for (const n of Object.keys(objectOr(entry.devDependencies))) dev.add(n);
  return { prod, dev, any: prod.size + dev.size > 0 };
}

function fromManifest(manifestText) {
  const m = readPackageJson(manifestText);
  if (!m) return null;
  return { prod: new Set(m.prod.keys()), dev: new Set(m.dev.keys()), any: true };
}

function fromPackages(packages, manifestText) {
  const directByBase = new Map();
  const root = packages[''];
  const rootNames = isObject(root) ? namesOf(root) : null;
  const rootSets = rootNames && rootNames.any ? rootNames : fromManifest(manifestText);
  if (rootSets) directByBase.set('', rootSets);
  for (const [key, entry] of Object.entries(packages)) {
    // Workspace folders ("packages/a") list their own direct dependencies.
    if (key !== '' && !key.includes(NM) && isObject(entry) && !entry.link) directByBase.set(key, namesOf(entry));
  }

  const out = [];
  for (const [key, entry] of Object.entries(packages)) {
    const idx = key.lastIndexOf(NM);
    if (idx === -1 || !isObject(entry) || entry.link) continue;
    if (typeof entry.version !== 'string' || entry.version === '') continue;
    const folderName = key.slice(idx + NM.length);
    const base = key.slice(0, idx).replace(/\/$/, '');
    const sets = directByBase.get(base);
    const { name, version } = unalias(typeof entry.name === 'string' ? entry.name : folderName, entry.version);
    out.push({
      package: name,
      version,
      isDirect: Boolean(sets && (sets.prod.has(folderName) || sets.dev.has(folderName))),
      isDev: entry.dev === true,
    });
  }
  return out;
}

function fromV1(dependencies, manifestText) {
  const direct = fromManifest(manifestText);
  const out = [];
  const walk = (deps, depth) => {
    for (const [folderName, dep] of Object.entries(deps)) {
      if (!isObject(dep)) continue;
      if (typeof dep.version === 'string' && dep.version !== '' && !dep.version.startsWith('file:')) {
        const { name, version } = unalias(folderName, dep.version);
        out.push({
          package: name,
          version,
          isDirect: Boolean(depth === 0 && direct && (direct.prod.has(folderName) || direct.dev.has(folderName))),
          isDev: dep.dev === true,
        });
      }
      if (isObject(dep.dependencies)) walk(dep.dependencies, depth + 1);
    }
  };
  walk(dependencies, 0);
  return out;
}

/**
 * @param {string} text  package-lock.json content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling package.json
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parsePackageLock(text, { manifestText = null } = {}) {
  const lock = JSON.parse(text);
  if (!isObject(lock)) throw new Error('package-lock: expected a JSON object');
  if (isObject(lock.packages)) return finaliseEntries(fromPackages(lock.packages, manifestText));
  if (isObject(lock.dependencies)) return finaliseEntries(fromV1(lock.dependencies, manifestText));
  if (typeof lock.lockfileVersion === 'number') return [];
  throw new Error('package-lock: no "packages" or "dependencies" section');
}
