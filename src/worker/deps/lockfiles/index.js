// Lockfile format registry (DEPHL-001, FR-049).
//
// Each format is `{ format, ecosystem, match, manifest, parse }`:
//   format     raw_lockfile.format (package-lock | yarn | pnpm | poetry | requirements | cargo …)
//   ecosystem  raw_lockfile.ecosystem (npm | pypi | crates …)
//   match      (fileName) => boolean, the lockfile's base name
//   manifest   sibling manifest file name read for direct/dev flags, or null
//   parse      (text, { path, manifestText }) => [{ package, version, isDirect, isDev }]
//              Pure: it reads text only and never runs a package manager.
//              Throws on a malformed lockfile; manifestText is null when the
//              manifest is missing.
//
// The deps_secrets stage only talks to a registry, so a new format (DEPHL-002:
// go.sum, nuget-lock, gradle, maven) is added by appending to LOCKFILE_FORMATS
// without touching the stage.
import { parsePackageLock } from './packageLock.js';
import { parseYarnLock } from './yarnLock.js';
import { parsePnpmLock } from './pnpmLock.js';
import { parsePoetryLock } from './poetryLock.js';
import { parseRequirements } from './requirements.js';
import { parseCargoLock } from './cargoLock.js';

const exactName = (name) => (fileName) => fileName === name;

export const LOCKFILE_FORMATS = Object.freeze([
  Object.freeze({
    format: 'package-lock',
    ecosystem: 'npm',
    match: exactName('package-lock.json'),
    manifest: 'package.json',
    parse: parsePackageLock,
  }),
  Object.freeze({ format: 'yarn', ecosystem: 'npm', match: exactName('yarn.lock'), manifest: 'package.json', parse: parseYarnLock }),
  Object.freeze({ format: 'pnpm', ecosystem: 'npm', match: exactName('pnpm-lock.yaml'), manifest: null, parse: parsePnpmLock }),
  Object.freeze({ format: 'poetry', ecosystem: 'pypi', match: exactName('poetry.lock'), manifest: 'pyproject.toml', parse: parsePoetryLock }),
  Object.freeze({
    format: 'requirements',
    ecosystem: 'pypi',
    match: (fileName) => /^requirements.*\.txt$/i.test(fileName),
    manifest: null,
    parse: parseRequirements,
  }),
  Object.freeze({ format: 'cargo', ecosystem: 'crates', match: exactName('Cargo.lock'), manifest: 'Cargo.toml', parse: parseCargoLock }),
]);

function validate(def) {
  if (!def || typeof def !== 'object') throw new TypeError('lockfile format must be an object');
  for (const key of ['format', 'ecosystem']) {
    if (typeof def[key] !== 'string' || def[key] === '') throw new TypeError(`lockfile format needs a string ${key}`);
  }
  if (typeof def.match !== 'function') throw new TypeError(`lockfile format ${def.format} needs a match function`);
  if (typeof def.parse !== 'function') throw new TypeError(`lockfile format ${def.format} needs a parse function`);
  if (def.manifest !== null && def.manifest !== undefined && typeof def.manifest !== 'string') {
    throw new TypeError(`lockfile format ${def.format} manifest must be a file name or null`);
  }
}

/**
 * Builds a registry over a list of formats. The first format whose `match`
 * accepts a path's base name wins.
 *
 * @param {ReadonlyArray<object>} [formats]
 * @returns {{formats: ReadonlyArray<object>, formatForPath: (path: string) => object|null}}
 */
export function createLockfileRegistry(formats = LOCKFILE_FORMATS) {
  const list = Object.freeze([...formats]);
  const seen = new Set();
  for (const def of list) {
    validate(def);
    if (seen.has(def.format)) throw new TypeError(`duplicate lockfile format ${def.format}`);
    seen.add(def.format);
  }
  return Object.freeze({
    formats: list,
    formatForPath(path) {
      const fileName = String(path ?? '').split('/').pop();
      if (!fileName) return null;
      return list.find((def) => def.match(fileName)) ?? null;
    },
  });
}

export const defaultLockfileRegistry = createLockfileRegistry();
