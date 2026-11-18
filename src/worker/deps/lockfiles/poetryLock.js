// poetry.lock parser (Poetry lock-version 1.x and 2.x).
//
// Each `[[package]]` gives name and version; names are PEP 503 normalised.
// Direct: named in the sibling pyproject.toml — `[tool.poetry.dependencies]`
// (except `python`), `[tool.poetry.dev-dependencies]`,
// `[tool.poetry.group.<g>.dependencies]`, PEP 621 `[project] dependencies`
// and `optional-dependencies`, or PEP 735 `[dependency-groups]`.
// Dev: the package's `category = "dev"` (older lockfiles) or `groups` without
// "main" when present; otherwise reachable only from dev roots through each
// package's `[package.dependencies]`.
import { parseToml } from './miniToml.js';
import { devOnlyNodes, finaliseEntries, normalisePypiName, objectOr, pep508Name } from './common.js';

/** Direct dependency names from pyproject.toml; null when missing or malformed. */
export function readPyproject(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim() === '') return null;
  let doc;
  try {
    doc = parseToml(manifestText);
  } catch {
    return null;
  }
  const prod = new Set();
  const dev = new Set();
  const poetry = objectOr(objectOr(doc.tool).poetry);
  for (const name of Object.keys(objectOr(poetry.dependencies))) {
    if (name.toLowerCase() !== 'python') prod.add(normalisePypiName(name));
  }
  for (const name of Object.keys(objectOr(poetry['dev-dependencies']))) dev.add(normalisePypiName(name));
  for (const [group, def] of Object.entries(objectOr(poetry.group))) {
    for (const name of Object.keys(objectOr(objectOr(def).dependencies))) {
      (group === 'main' ? prod : dev).add(normalisePypiName(name));
    }
  }
  const project = objectOr(doc.project);
  const requirements = (list) => (Array.isArray(list) ? list.map(pep508Name).filter(Boolean) : []);
  for (const n of requirements(project.dependencies)) prod.add(n);
  for (const list of Object.values(objectOr(project['optional-dependencies']))) for (const n of requirements(list)) prod.add(n);
  for (const list of Object.values(objectOr(doc['dependency-groups']))) {
    for (const n of requirements(Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [])) dev.add(n);
  }
  for (const n of prod) dev.delete(n);
  return { prod, dev };
}

/**
 * @param {string} text  poetry.lock content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling pyproject.toml
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parsePoetryLock(text, { manifestText = null } = {}) {
  const doc = parseToml(text);
  if (doc.package === undefined) {
    if (doc.metadata) return [];
    throw new Error('poetry.lock: no [[package]] entries or [metadata]');
  }
  if (!Array.isArray(doc.package)) throw new Error('poetry.lock: "package" is not an array of tables');

  const packages = doc.package.map((p, i) => {
    if (typeof p.name !== 'string' || p.version === undefined) throw new Error(`poetry.lock: package #${i + 1} has no name or version`);
    return {
      name: normalisePypiName(p.name),
      version: String(p.version),
      category: typeof p.category === 'string' ? p.category : null,
      groups: Array.isArray(p.groups) ? p.groups : null,
      deps: Object.keys(objectOr(p.dependencies)).map(normalisePypiName),
    };
  });
  const byName = new Map(packages.map((p) => [p.name, p]));
  const manifest = readPyproject(manifestText);
  const prodRoots = manifest ? [...manifest.prod].filter((n) => byName.has(n)) : [];
  const devRoots = manifest ? [...manifest.dev].filter((n) => byName.has(n)) : [];
  const devOnly = devOnlyNodes((n) => byName.get(n)?.deps ?? [], prodRoots, devRoots);

  return finaliseEntries(
    packages.map((p) => {
      let isDev;
      if (p.category !== null) isDev = p.category === 'dev';
      else if (p.groups !== null) isDev = !p.groups.includes('main');
      else isDev = devOnly.has(p.name);
      const isDirect = Boolean(manifest && (manifest.prod.has(p.name) || manifest.dev.has(p.name)));
      return { package: p.name, version: p.version, isDirect, isDev };
    }),
  );
}
