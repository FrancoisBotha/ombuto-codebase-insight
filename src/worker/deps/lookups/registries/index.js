// Registry lookups for latest version, licence and deprecation (DEPHL-005,
// epic 8 FR-051, NFR-013, NFR-014).
//
// One client per ecosystem: npm, PyPI, Maven Central, NuGet, the Go module
// proxy, crates.io and rubygems.org (see the sibling modules). Each registry gets its own
// DEPHL-004 HTTP helper (rate limit, timeout, generic User-Agent), and the
// registries run side by side, so one slow or broken registry never holds up
// or fails the others.
//
// Only ecosystem, package name and version reach a client, and only the name
// and version reach the registry (NFR-013). Each package is asked about once,
// however many of its versions are locked.
//
// Never throws for network trouble. A package whose lookup failed comes back
// in `failed` (every asked-about version of it) and the reason in `errors`,
// prefixed with the registry's name. After a network error, a timeout, a 429
// or a 5xx the registry is treated as down: its remaining packages are not
// asked about and are failed too. A 404 only fails that package. A registry
// still busy after `budgetMs` stops there; the rest are asked on a later run
// (the stage's freshness cache keeps what was already answered).
//
// Packages are asked about in the order given, with up to
// REGISTRY_CONCURRENCY requests in flight per registry (DEPCK-003, epic 47
// FR-233), so the budget runs out on the packages listed last.
import { createHttpClient } from '../httpClient.js';
import * as npm from './npm.js';
import * as pypi from './pypi.js';
import * as mavenCentral from './mavenCentral.js';
import * as nuget from './nuget.js';
import * as goProxy from './goProxy.js';
import * as cratesIo from './cratesIo.js';
import * as rubygems from './rubygems.js';

/**
 * raw_lockfile.ecosystem → registry. `minIntervalMs` overrides the HTTP
 * helper's default rate limit where a registry asks for a slower one.
 */
export const REGISTRIES = Object.freeze({
  npm: Object.freeze({ id: 'npm', name: 'npm registry', lookup: npm.lookup }),
  pypi: Object.freeze({ id: 'pypi', name: 'PyPI', lookup: pypi.lookup }),
  maven: Object.freeze({ id: 'maven', name: 'Maven Central', lookup: mavenCentral.lookup }),
  nuget: Object.freeze({ id: 'nuget', name: 'NuGet', lookup: nuget.lookup }),
  go: Object.freeze({ id: 'go', name: 'Go module proxy', lookup: goProxy.lookup }),
  // crates.io's crawler policy: at most one request a second.
  crates: Object.freeze({ id: 'crates', name: 'crates.io', lookup: cratesIo.lookup, minIntervalMs: 1_000 }),
  rubygems: Object.freeze({ id: 'rubygems', name: 'rubygems.org', lookup: rubygems.lookup }),
});

/** Time one registry may spend per run before the rest wait for the next run. */
export const REGISTRY_BUDGET_MS = 4 * 60_000;

const keyOf = (p) => `${p.ecosystem}\u0000${p.package}\u0000${p.version}`;
const pick = (p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version });
const reason = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const registryDown = (err) => err?.kind === 'network' || err?.kind === 'timeout' || err?.status === 429 || err?.status >= 500;

const defaultCreateHttp = (registry) =>
  createHttpClient(registry.minIntervalMs === undefined ? {} : { minIntervalMs: registry.minIntervalMs });

/**
 * Requests in flight per registry (DEPCK-003, epic 47 FR-233). Request starts
 * are still spaced by the registry's HTTP helper (`minIntervalMs`), so the
 * request rate rises at most this many times.
 */
export const REGISTRY_CONCURRENCY = 4;

// Packages are taken in the order given (the stage hands them over direct
// runtime first; see ../../registryLookups.js). The first request goes out
// alone, so a registry that is down costs one request; once it answers, up to
// REGISTRY_CONCURRENCY workers take the next package each. When the budget
// ends or the registry goes down, no new request starts: those in flight
// finish or time out, and every package not yet taken stays for a later run.
// Results are collected per package and returned in the order given.
async function lookupOneRegistry(registry, byPackage, { http, budgetMs, now }) {
  const entries = [...byPackage];
  const results = new Array(entries.length).fill(null);
  const errors = [];
  const addError = (msg) => {
    const line = `${registry.name}: ${msg}`;
    if (!errors.includes(line)) errors.push(line);
  };

  const start = now();
  let stopped = false;
  let next = 0;
  let unlisted = 0;

  async function lookupAt(i) {
    const [name, versions] = entries[i];
    const res = { packages: [], versions: [], failed: [] };
    results[i] = res;
    try {
      const answer = await registry.lookup(http, name, versions);
      res.packages.push({ ecosystem: registry.id, package: name, latestVersion: answer?.latestVersion ?? null });
      const got = new Map((Array.isArray(answer?.versions) ? answer.versions : []).map((v) => [v.version, v]));
      for (const version of versions) {
        const v = got.get(version);
        if (v) res.versions.push({ ecosystem: registry.id, package: name, ...v, version });
        else {
          res.failed.push({ ecosystem: registry.id, package: name, version });
          unlisted++;
        }
      }
    } catch (err) {
      for (const version of versions) res.failed.push({ ecosystem: registry.id, package: name, version });
      addError(reason(err));
      if (registryDown(err)) stopped = true;
    }
  }

  /** Index of the next package to ask about, or -1 once stopped or done. */
  function take() {
    if (stopped || next >= entries.length) return -1;
    if (now() - start >= budgetMs) {
      stopped = true;
      addError(`stopped after ${Math.round(budgetMs / 1000)} s (time budget); the rest are checked on a later run`);
      return -1;
    }
    return next++;
  }

  async function worker() {
    for (let i = take(); i !== -1; i = take()) await lookupAt(i);
  }

  const first = take();
  if (first !== -1) {
    await lookupAt(first);
    await Promise.all(Array.from({ length: REGISTRY_CONCURRENCY }, worker));
  }

  const out = { packages: [], versions: [], failed: [], errors };
  entries.forEach(([name, versions], i) => {
    const res = results[i];
    if (!res) {
      for (const version of versions) out.failed.push({ ecosystem: registry.id, package: name, version });
      return;
    }
    out.packages.push(...res.packages);
    out.versions.push(...res.versions);
    out.failed.push(...res.failed);
  });
  if (unlisted > 0) addError(`${plural(unlisted, 'version')} not listed`);
  return out;
}

/**
 * Looks up latest version, licence, deprecation and publish date on each
 * package's registry.
 *
 * @param {Array<{ecosystem: string, package: string, version: string}>} packages  extra fields are ignored and never sent
 * @param {object} [options]
 * @param {(registry: {id: string, name: string, minIntervalMs?: number}) => ReturnType<typeof createHttpClient>} [options.createHttp]
 *        one HTTP helper per registry (tests inject a stubbed fetch)
 * @param {number} [options.budgetMs=REGISTRY_BUDGET_MS]  per registry
 * @param {() => number} [options.now=Date.now]  milliseconds
 * @returns {Promise<{
 *   packages: Array<{ecosystem: string, package: string, latestVersion: string|null}>,
 *   versions: Array<{ecosystem: string, package: string, version: string, license: string|null,
 *                    isDeprecated: boolean, deprecationMsg: string|null, publishedAt: number|null}>,
 *   failed: Array<{ecosystem: string, package: string, version: string}>,
 *   errors: string[]}>}
 */
export async function lookupRegistries(packages, { createHttp = defaultCreateHttp, budgetMs = REGISTRY_BUDGET_MS, now = Date.now } = {}) {
  const failed = [];
  const seen = new Set();
  /** @type {Map<string, Map<string, string[]>>} ecosystem → package → versions */
  const groups = new Map();
  for (const raw of packages ?? []) {
    const p = pick(raw);
    if (seen.has(keyOf(p))) continue;
    seen.add(keyOf(p));
    const ok = Object.hasOwn(REGISTRIES, p.ecosystem) && typeof p.package === 'string' && p.package !== '' && typeof p.version === 'string' && p.version !== '';
    if (!ok) {
      failed.push(p);
      continue;
    }
    if (!groups.has(p.ecosystem)) groups.set(p.ecosystem, new Map());
    const byPackage = groups.get(p.ecosystem);
    if (!byPackage.has(p.package)) byPackage.set(p.package, []);
    byPackage.get(p.package).push(p.version);
  }

  const answers = await Promise.all(
    [...groups].map(([ecosystem, byPackage]) => {
      const registry = REGISTRIES[ecosystem];
      return lookupOneRegistry(registry, byPackage, { http: createHttp(registry), budgetMs, now });
    }),
  );

  const out = { packages: [], versions: [], failed, errors: [] };
  for (const a of answers) {
    out.packages.push(...a.packages);
    out.versions.push(...a.versions);
    out.failed.push(...a.failed);
    out.errors.push(...a.errors);
  }
  return out;
}

/**
 * Worker-thread entry for the sync bridge (../syncBridge.js): runs the
 * lookups against the real registries with the HTTP helper's defaults.
 *
 * @param {{packages: Array<{ecosystem: string, package: string, version: string}>}} args
 */
export async function lookupRegistriesOnline({ packages }) {
  return lookupRegistries(packages);
}
