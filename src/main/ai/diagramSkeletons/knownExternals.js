// The known-externals table (epic 18 AIDIAG-003, FR-123): which direct
// packages stand for an external system on a C4 diagram, e.g. npm `stripe` →
// Stripe. Bundled as resources/c4/known-externals.json, keyed by the
// metric_dependency ecosystem ids (npm, pypi, maven, nuget, go, crates), each
// with a display label (npm, PyPI, Maven, NuGet, Go, Cargo), exact package
// names and name prefixes. A package that is not in the table maps to null and
// is left out of C4: the table needs upkeep, but the C4 view never guesses.
//
// Names are normalised per ecosystem before matching (normalisePackageName),
// so `Stripe.net`, `stripe.NET`, `async_stripe` and `.../stripe-go/v76` all
// find their entries. Exact names win over prefixes; the longest prefix wins.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const KNOWN_EXTERNALS_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../resources/c4/known-externals.json');

/** Ecosystems the table must cover (metric_dependency.ecosystem values). */
export const KNOWN_EXTERNAL_ECOSYSTEMS = Object.freeze(['npm', 'pypi', 'maven', 'nuget', 'go', 'crates']);

/** A package name in the form the table is matched on. */
export function normalisePackageName(ecosystem, name) {
  if (typeof name !== 'string') return '';
  const n = name.trim().toLowerCase();
  switch (ecosystem) {
    case 'pypi':
      return n.replace(/[-_.]+/g, '-');
    case 'crates':
      return n.replace(/_/g, '-');
    case 'go':
      return n.replace(/\/v\d+$/, '');
    default:
      return n;
  }
}

function normaliseMap(ecosystem, map, what) {
  if (map === undefined) return new Map();
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new TypeError(`known-externals: ${ecosystem}.${what} must be an object`);
  const out = new Map();
  for (const [name, system] of Object.entries(map)) {
    if (typeof system !== 'string' || system.trim() === '') throw new TypeError(`known-externals: ${ecosystem}.${what}["${name}"] needs a system name`);
    const key = normalisePackageName(ecosystem, name);
    if (key !== '') out.set(key, system.trim());
  }
  return out;
}

/**
 * Reads and checks the table.
 *
 * @returns {{version: number, ecosystems: Map<string, {label: string, packages: Map<string, string>, prefixes: Array<[string, string]>}>}}
 */
export function loadKnownExternals(file = KNOWN_EXTERNALS_PATH) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!raw || typeof raw.ecosystems !== 'object' || raw.ecosystems === null) throw new TypeError('known-externals: no "ecosystems" object');
  const ecosystems = new Map();
  for (const [eco, def] of Object.entries(raw.ecosystems)) {
    if (!def || typeof def.label !== 'string') throw new TypeError(`known-externals: ${eco} needs a label`);
    const prefixes = [...normaliseMap(eco, def.prefixes, 'prefixes').entries()].sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1));
    ecosystems.set(eco, { label: def.label, packages: normaliseMap(eco, def.packages, 'packages'), prefixes });
  }
  for (const eco of KNOWN_EXTERNAL_ECOSYSTEMS) {
    if (!ecosystems.has(eco)) throw new TypeError(`known-externals: missing ecosystem ${eco}`);
  }
  return { version: raw.version ?? 1, ecosystems };
}

let cached = null;

/** The bundled table, read once. */
export function knownExternals() {
  cached ??= loadKnownExternals();
  return cached;
}

/**
 * The external system a package stands for, or null when it is not known.
 *
 * @param {string} ecosystem  metric_dependency.ecosystem
 * @param {string} name       the package name as the lockfile writes it
 */
export function lookupExternal(ecosystem, name, table = knownExternals()) {
  const eco = table.ecosystems.get(ecosystem);
  const n = normalisePackageName(ecosystem, name);
  if (!eco || n === '') return null;
  if (eco.packages.has(n)) return eco.packages.get(n);
  for (const [prefix, system] of eco.prefixes) if (n.startsWith(prefix)) return system;
  return null;
}

const startsWithSegment = (spec, base, seps) => spec === base || seps.some((sep) => spec.startsWith(base + sep));

/**
 * Whether an import specifier (raw_import.specifier, as written) uses a
 * package. Relative and absolute paths never match.
 *
 * @param {string} ecosystem
 * @param {string} specifier
 * @param {string} pkg
 */
export function importUsesPackage(ecosystem, specifier, pkg) {
  if (typeof specifier !== 'string' || typeof pkg !== 'string' || specifier === '' || pkg === '') return false;
  const spec = specifier.trim();
  if (spec.startsWith('.') || spec.startsWith('/')) return false;
  switch (ecosystem) {
    case 'npm':
      return startsWithSegment(spec, pkg, ['/']);
    case 'pypi': {
      const s = spec.toLowerCase();
      const p = pkg.toLowerCase();
      return [p.replace(/-/g, '.'), p.replace(/-/g, '_'), p].some((base) => startsWithSegment(s, base, ['.']));
    }
    case 'go':
      return startsWithSegment(spec, pkg, ['/']);
    case 'maven': {
      const group = pkg.split(':')[0];
      return group !== '' && startsWithSegment(spec, group, ['.']);
    }
    case 'nuget': {
      const s = spec.toLowerCase();
      const p = pkg.toLowerCase();
      return startsWithSegment(s, p, ['.']) || startsWithSegment(p, s, ['.']);
    }
    case 'crates': {
      const crate = pkg.toLowerCase().replace(/-/g, '_');
      return startsWithSegment(spec.toLowerCase(), crate, ['::']);
    }
    default:
      return spec === pkg;
  }
}
