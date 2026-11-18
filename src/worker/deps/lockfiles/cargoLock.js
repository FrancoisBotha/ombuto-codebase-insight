// Cargo.lock parser (lockfile versions 1–4).
//
// Packages without a `source` are the project's own crates (the root crate,
// workspace members, path dependencies) and are not output. The crates they
// depend on are direct; a Cargo.lock lists dev-dependencies there too, so dev
// comes from the sibling Cargo.toml: a direct crate named only under
// [dev-dependencies] (or a target's dev-dependencies) is a dev root, and a
// crate reachable only from dev roots is dev. Without Cargo.toml nothing is
// dev. Crates named in Cargo.toml (renames resolved through `package = …`)
// also count as direct, which covers a lockfile with no local crate.
//
// Dependency references are `name`, `name version` or
// `name version (source)`; the version is only written when the name is
// ambiguous.
import { parseToml } from './miniToml.js';
import { devOnlyNodes, finaliseEntries, objectOr } from './common.js';

/** Crate names in each dependency kind of a Cargo.toml; null when missing or malformed. */
export function readCargoToml(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim() === '') return null;
  let doc;
  try {
    doc = parseToml(manifestText);
  } catch {
    return null;
  }
  const prod = new Set();
  const dev = new Set();
  const collect = (table, into) => {
    for (const [key, spec] of Object.entries(objectOr(table))) {
      const renamed = objectOr(spec).package;
      into.add(typeof renamed === 'string' ? renamed : key);
    }
  };
  const collectAll = (scope) => {
    collect(scope.dependencies, prod);
    collect(scope['build-dependencies'], prod);
    collect(scope['dev-dependencies'], dev);
  };
  collectAll(doc);
  for (const target of Object.values(objectOr(doc.target))) collectAll(objectOr(target));
  collect(objectOr(doc.workspace).dependencies, prod);
  for (const n of prod) dev.delete(n);
  return { prod, dev };
}

/**
 * @param {string} text  Cargo.lock content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling Cargo.toml
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseCargoLock(text, { manifestText = null } = {}) {
  const doc = parseToml(text);
  if (doc.package === undefined) return [];
  if (!Array.isArray(doc.package)) throw new Error('Cargo.lock: "package" is not an array of tables');

  const packages = doc.package.map((p, i) => {
    if (typeof p.name !== 'string' || typeof p.version !== 'string') {
      throw new Error(`Cargo.lock: package #${i + 1} has no name or version`);
    }
    return {
      id: i,
      name: p.name,
      version: p.version,
      local: typeof p.source !== 'string',
      deps: Array.isArray(p.dependencies) ? p.dependencies.map(String) : [],
    };
  });
  const byName = new Map();
  for (const p of packages) {
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const resolve = (ref) => {
    const [name, version] = ref.trim().split(/\s+/);
    const candidates = byName.get(name) ?? [];
    if (version) return candidates.find((p) => p.version === version)?.id;
    return candidates.length === 1 ? candidates[0].id : undefined;
  };
  const edges = packages.map((p) => p.deps.map(resolve).filter((id) => id !== undefined));

  const manifest = readCargoToml(manifestText);
  const direct = new Set();
  for (const p of packages) {
    if (!p.local) continue;
    for (const id of edges[p.id]) if (!packages[id].local) direct.add(id);
  }
  if (manifest) {
    for (const name of [...manifest.prod, ...manifest.dev]) {
      const candidates = (byName.get(name) ?? []).filter((p) => !p.local);
      if (candidates.length === 1) direct.add(candidates[0].id);
    }
  }
  const isDevRoot = (id) => Boolean(manifest && manifest.dev.has(packages[id].name));
  const devOnly = devOnlyNodes(
    (id) => edges[id],
    [...direct].filter((id) => !isDevRoot(id)),
    [...direct].filter(isDevRoot),
  );

  return finaliseEntries(
    packages
      .filter((p) => !p.local)
      .map((p) => ({ package: p.name, version: p.version, isDirect: direct.has(p.id), isDev: devOnly.has(p.id) })),
  );
}
