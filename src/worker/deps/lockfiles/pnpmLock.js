// pnpm-lock.yaml parser (lockfileVersion 5.x, 6.x and 9.x).
//
// Package keys by version:
//   v5  `/name/1.2.3` or `/@scope/name/1.2.3_peer@1.0.0`
//   v6  `/name@1.2.3` or `/@scope/name@1.2.3(peer@1.0.0)`
//   v9  `name@1.2.3` in `packages`, `name@1.2.3(peer@1.0.0)` in `snapshots`
// Peer suffixes are dropped from the stored version.
//
// Direct: the versions an importer (the root or a workspace project; v5/v6
// without `importers` use the top-level sections) lists in dependencies,
// devDependencies or optionalDependencies, except `link:` workspace links.
// Dev: the package's `dev:` flag when the lockfile has one (v5/v6), otherwise
// reachable only from devDependencies (v9, following snapshot dependencies).
// The lockfile is self-contained, so no sibling manifest is needed.
import { parseYaml } from './miniYaml.js';
import { devOnlyNodes, finaliseEntries, objectOr } from './common.js';

const SECTIONS = ['dependencies', 'optionalDependencies', 'devDependencies'];

/** Drops a v6+/v9 `(peer@x)` suffix or a v5 `_peer@x` suffix. */
function stripPeers(version) {
  const paren = version.indexOf('(');
  const v = paren === -1 ? version : version.slice(0, paren);
  const underscore = v.indexOf('_');
  return underscore === -1 ? v : v.slice(0, underscore);
}

/** Package key → { name, version } (version without peers); null if it cannot be read. */
function parseKey(key, v5) {
  const k = key.startsWith('/') ? key.slice(1) : key;
  if (v5) {
    const slash = k.lastIndexOf('/');
    if (slash <= 0) return null;
    return { name: k.slice(0, slash), version: stripPeers(k.slice(slash + 1)) };
  }
  const base = k.split('(')[0];
  const at = base.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: base.slice(0, at), version: stripPeers(base.slice(at + 1)) };
}

/**
 * @param {string} text  pnpm-lock.yaml content
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parsePnpmLock(text) {
  const doc = parseYaml(text);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('pnpm-lock: expected a mapping');
  const lockVersion = Number.parseFloat(String(doc.lockfileVersion ?? ''));
  if (!Number.isFinite(lockVersion)) throw new Error('pnpm-lock: missing lockfileVersion');
  const v5 = lockVersion < 6;
  const v9 = lockVersion >= 9;

  // Node id for the dependency graph: the package/snapshot key as written.
  const keyFor = (name, version) => {
    const plain = stripPeers(version);
    if (version.startsWith('/')) return version; // v5/v6 alias written as a full key
    if (plain.includes('@') && !plain.startsWith('@')) return v9 ? version : `/${version}`; // alias: other-name@1.0.0
    if (v9) return `${name}@${version}`;
    return v5 ? `/${name}/${version}` : `/${name}@${version}`;
  };

  const nodes = objectOr(v9 && doc.snapshots ? doc.snapshots : doc.packages);
  const packages = objectOr(doc.packages);

  const importers = doc.importers ? objectOr(doc.importers) : { '.': doc };
  const prodRoots = new Set();
  const devRoots = new Set();
  for (const importer of Object.values(importers)) {
    for (const section of SECTIONS) {
      for (const [name, spec] of Object.entries(objectOr(objectOr(importer)[section]))) {
        const version = typeof spec === 'string' ? spec : objectOr(spec).version;
        if (typeof version !== 'string' || version.startsWith('link:') || version.startsWith('file:')) continue;
        (section === 'devDependencies' ? devRoots : prodRoots).add(keyFor(name, version));
      }
    }
  }

  const edgesOf = (id) => {
    const node = objectOr(nodes[id]);
    const out = [];
    for (const section of ['dependencies', 'optionalDependencies']) {
      for (const [name, version] of Object.entries(objectOr(node[section]))) {
        if (typeof version === 'string' && !version.startsWith('link:')) out.push(keyFor(name, version));
      }
    }
    return out;
  };
  const hasDevFlags = Object.values(packages).some((p) => typeof objectOr(p).dev === 'boolean');
  const devOnly = hasDevFlags ? null : devOnlyNodes(edgesOf, prodRoots, devRoots);

  // Direct is decided on name@version so peer variants of a direct package count.
  const directKeys = new Set();
  for (const id of [...prodRoots, ...devRoots]) {
    const p = parseKey(id, v5);
    if (p) directKeys.add(`${p.name}@${p.version}`);
  }

  const out = [];
  for (const [key, value] of Object.entries(nodes)) {
    const node = objectOr(value);
    const meta = objectOr(packages[key] ?? packages[key.split('(')[0]]);
    const parsed = parseKey(key, v5);
    const name = typeof meta.name === 'string' ? meta.name : parsed?.name;
    const version = typeof meta.version === 'string' ? meta.version : parsed?.version;
    if (!name || !version) throw new Error(`pnpm-lock: cannot read package key ${JSON.stringify(key)}`);
    const dev = hasDevFlags ? (node.dev ?? meta.dev) === true : devOnly.has(key);
    out.push({ package: name, version, isDirect: directKeys.has(`${name}@${version}`), isDev: dev });
  }
  return finaliseEntries(out);
}
