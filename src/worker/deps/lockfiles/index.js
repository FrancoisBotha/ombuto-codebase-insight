// Lockfile format registry (DEPHL-001, FR-049).
//
// Each format is `{ format, ecosystem, match, manifest, parse }`:
//   format     raw_lockfile.format (package-lock | yarn | pnpm | poetry | requirements | cargo |
//              go.sum | nuget-lock | gradle | maven | gemfile-lock)
//   ecosystem  raw_lockfile.ecosystem (npm | pypi | crates | go | nuget | maven | rubygems)
//   match      (fileName) => boolean, the lockfile's base name
//   manifest   sibling manifest file name read for direct/dev flags, or null
//   parse      (text, { path, manifestText }) => [{ package, version, isDirect, isDev }]
//              Pure: it reads text only and never runs a package manager.
//              Throws on a malformed lockfile; manifestText is null when the
//              manifest is missing.
//
// The deps_secrets stage only talks to a registry, so a new format is added by
// appending to LOCKFILE_FORMATS without touching the stage. DEPHL-002 added
// go.sum, nuget-lock, gradle and maven this way; RUBY-008 added gemfile-lock.
//
// Follow-ups (formats or cases left incomplete by DEPHL-002):
//   - gradle: only the single-file gradle.lockfile (Gradle 6.0+) is read. The
//     legacy per-configuration gradle/dependency-locks/*.lockfile layout and
//     settings-gradle.lockfile / buildscript-gradle.lockfile are not matched.
//     Direct dependencies come from a sibling Groovy build.gradle only;
//     build.gradle.kts and version catalogs (libs.versions.toml) are not read,
//     because a format has a single manifest name. Supporting them needs the
//     registry to accept several manifest names, a stage change.
//   - maven: pom.xml is a manifest, not a lockfile, so only the pom's own
//     direct <dependencies> are listed, no transitive ones. Versions managed by
//     an imported BOM or by the parent pom, properties defined in the parent,
//     and version ranges are skipped (the count is logged per pom); resolving
//     them needs the parent/BOM poms or Maven's resolver.
//   - nuget-lock: only packages.lock.json is matched, not a custom
//     NuGetLockFilePath (packages.<project>.lock.json).
//   - gemfile-lock (RUBY-008): no gem is dev, because Gemfile.lock does not
//     record Gemfile groups. Reading `group :development, :test` blocks (and a
//     gemspec's add_development_dependency) from the sibling Gemfile would set
//     isDev. gems.locked (the gems.rb variant) is not matched.
import { parsePackageLock } from './packageLock.js';
import { parseYarnLock } from './yarnLock.js';
import { parsePnpmLock } from './pnpmLock.js';
import { parsePoetryLock } from './poetryLock.js';
import { parseRequirements } from './requirements.js';
import { parseCargoLock } from './cargoLock.js';
import { parseGoSum } from './goSum.js';
import { parseNugetLock } from './nugetLock.js';
import { parseGradleLock } from './gradleLock.js';
import { parseMavenPom } from './mavenPom.js';
import { parseGemfileLock } from './gemfileLock.js';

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
  // DEPHL-002
  Object.freeze({ format: 'go.sum', ecosystem: 'go', match: exactName('go.sum'), manifest: 'go.mod', parse: parseGoSum }),
  Object.freeze({
    format: 'nuget-lock',
    ecosystem: 'nuget',
    match: exactName('packages.lock.json'),
    manifest: null,
    parse: parseNugetLock,
  }),
  Object.freeze({
    format: 'gradle',
    ecosystem: 'maven',
    match: exactName('gradle.lockfile'),
    manifest: 'build.gradle',
    parse: parseGradleLock,
  }),
  Object.freeze({ format: 'maven', ecosystem: 'maven', match: exactName('pom.xml'), manifest: null, parse: parseMavenPom }),
  // RUBY-008
  Object.freeze({
    format: 'gemfile-lock',
    ecosystem: 'rubygems',
    match: exactName('Gemfile.lock'),
    manifest: null,
    parse: parseGemfileLock,
  }),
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
