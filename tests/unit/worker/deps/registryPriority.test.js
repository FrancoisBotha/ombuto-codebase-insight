// DEPCK-003 (epic 47 FR-233, NFR-013, NFR-014): registry lookups go direct
// runtime, direct dev, transitive runtime, transitive dev (then by name), with
// up to REGISTRY_CONCURRENCY requests in flight per registry. Request starts
// stay spaced by the HTTP helper's minimum interval, the per-registry time
// budget is unchanged, and a registry that is down still stops at once. No
// real network: every fetch is a stub.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { createDepsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import { createHttpClient } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupRegistries, REGISTRY_BUDGET_MS, REGISTRY_CONCURRENCY } from '../../../../src/worker/deps/lookups/registries/index.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const NOW = 1_800_000_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const npmName = (url) => decodeURIComponent(new URL(url).pathname.slice(1));
const npmDoc = (name) => ({
  name,
  'dist-tags': { latest: '1.0.0' },
  versions: { '1.0.0': { version: '1.0.0', license: 'MIT' } },
  time: { '1.0.0': '2024-01-01T00:00:00.000Z' },
});

/** Fake fetch answering every npm package; records start times and in-flight peaks. */
function slowNpmFetch({ delayMs = 0, fail = () => null } = {}) {
  const calls = [];
  let inFlight = 0;
  const stats = { maxInFlight: 0 };
  const fetch = vi.fn(async (url) => {
    calls.push({ url, at: Date.now() });
    inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
    try {
      if (delayMs > 0) await sleep(delayMs);
      const failure = fail(url, calls.length);
      if (failure) return failure;
      return new Response(JSON.stringify(npmDoc(npmName(url))), { status: 200 });
    } finally {
      inFlight--;
    }
  });
  return { fetch, calls, stats };
}

/** package-lock.json (v3) whose root lists `direct` (runtime) and `directDev`. */
function packageLock({ direct = [], directDev = [], transitive = [], transitiveDev = [] }) {
  const packages = {
    '': {
      name: 'web',
      dependencies: Object.fromEntries(direct.map((n) => [n, '^1.0.0'])),
      devDependencies: Object.fromEntries(directDev.map((n) => [n, '^1.0.0'])),
    },
  };
  for (const n of direct) packages[`node_modules/${n}`] = { version: '1.0.0' };
  for (const n of directDev) packages[`node_modules/${n}`] = { version: '1.0.0', dev: true };
  for (const n of transitive) packages[`node_modules/${n}`] = { version: '1.0.0' };
  for (const n of transitiveDev) packages[`node_modules/${n}`] = { version: '1.0.0', dev: true };
  return JSON.stringify({ name: 'web', lockfileVersion: 3, packages });
}

const triples = (names) => names.map((name) => ({ ecosystem: 'npm', package: name, version: '1.0.0' }));

describe('DEPCK-003: registry lookup order', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    t.cleanup();
  });

  /** Runs the deps_secrets stage with a lookup stub; returns the packages it was handed. */
  function orderFor(files) {
    seedCommit(db, { commitSha: COMMIT_A, files, runStatus: null });
    const calls = [];
    const lookup = (packages) => {
      calls.push(packages.map((p) => ({ ...p })));
      return { packages: [], versions: [], failed: [], errors: [] };
    };
    runPipeline({
      db,
      stages: [createDepsSecretsStage({ lookupRegistries: lookup, now: () => NOW })],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', onlineLookups: true },
    });
    expect(calls).toHaveLength(1);
    return calls[0];
  }

  it('FR-233: orders stale packages direct runtime, direct dev, transitive runtime, transitive dev, then by name', () => {
    const lock = packageLock({
      direct: ['zeta', 'gamma'],
      directDev: ['mu', 'kappa'],
      transitive: ['delta', 'beta'],
      transitiveDev: ['alpha', 'omega'],
    });
    const order = orderFor([{ path: 'web/package-lock.json', content: lock }]);
    expect(order.map((p) => p.package)).toEqual(['gamma', 'zeta', 'kappa', 'mu', 'beta', 'delta', 'alpha', 'omega']);
  });

  it('NFR-013: the ordered list still carries only ecosystem, package and version', () => {
    const lock = packageLock({ direct: ['b'], transitiveDev: ['a'] });
    const order = orderFor([{ path: 'web/package-lock.json', content: lock }]);
    expect(order).toEqual(triples(['b', 'a']));
    for (const p of order) expect(Object.keys(p).sort()).toEqual(['ecosystem', 'package', 'version']);
  });

  it('100 packages, 10 direct, 50 ms each, budget for about 40 requests: all 10 direct packages are answered', async () => {
    const names = Array.from({ length: 100 }, (_, i) => `pkg-${String(i).padStart(3, '0')}`);
    // The direct ones sort last by name, so only the priority order reaches them.
    const lock = packageLock({ direct: names.slice(95), directDev: names.slice(90, 95), transitive: names.slice(0, 60), transitiveDev: names.slice(60, 90) });
    const order = orderFor([{ path: 'web/package-lock.json', content: lock }]);
    expect(order).toHaveLength(100);

    const reg = slowNpmFetch({ delayMs: 50 });
    const out = await lookupRegistries(order, {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 5_000 }),
      budgetMs: 500,
    });
    const answered = new Set(out.versions.map((v) => v.package));
    for (const name of names.slice(90)) expect(answered.has(name)).toBe(true);
    // The budget really bit: the rest wait for a later run.
    expect(answered.size).toBeGreaterThan(10);
    expect(answered.size).toBeLessThan(100);
    expect(out.failed.length).toBe(100 - answered.size);
    expect(out.errors.join(' ')).toMatch(/npm registry: stopped after .* \(time budget\); the rest are checked on a later run/);
    // NFR-013: the request URLs are the registry's plain package URLs.
    for (const c of reg.calls) expect(c.url).toMatch(/^https:\/\/registry\.npmjs\.org\/pkg-\d{3}$/);
  });
});

describe('DEPCK-003: bounded concurrency per registry', () => {
  it('exports REGISTRY_CONCURRENCY = 4 and keeps REGISTRY_BUDGET_MS at four minutes', () => {
    expect(REGISTRY_CONCURRENCY).toBe(4);
    expect(REGISTRY_BUDGET_MS).toBe(4 * 60_000);
  });

  it('keeps up to REGISTRY_CONCURRENCY requests in flight within one registry', async () => {
    const reg = slowNpmFetch({ delayMs: 30 });
    const out = await lookupRegistries(triples(Array.from({ length: 12 }, (_, i) => `p${i}`)), {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 5_000 }),
    });
    expect(out.versions).toHaveLength(12);
    expect(out.failed).toEqual([]);
    expect(reg.stats.maxInFlight).toBe(REGISTRY_CONCURRENCY);
    // Results come back in the order asked, however the requests interleave.
    expect(out.versions.map((v) => v.package)).toEqual(Array.from({ length: 12 }, (_, i) => `p${i}`));
  });

  it("request starts to one registry stay spaced by the client's minimum interval", async () => {
    const reg = slowNpmFetch({ delayMs: 120 });
    const out = await lookupRegistries(triples(['a', 'b', 'c', 'd', 'e', 'f']), {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 40, timeoutMs: 5_000 }),
    });
    expect(out.versions).toHaveLength(6);
    expect(reg.stats.maxInFlight).toBeGreaterThan(1);
    const starts = reg.calls.map((c) => c.at);
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(35);
  });

  it('when the budget ends, in-flight requests finish and the rest stay for a later run, with the same message', async () => {
    const reg = slowNpmFetch({ delayMs: 100 });
    const names = Array.from({ length: 20 }, (_, i) => `p${String(i).padStart(2, '0')}`);
    const budgetMs = 150;
    const out = await lookupRegistries(triples(names), {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 5_000 }),
      budgetMs,
    });
    const answered = out.versions.map((v) => v.package);
    // Every request that started was answered (none dropped mid-flight) ...
    expect(answered).toEqual(reg.calls.map((c) => npmName(c.url)));
    expect(answered.length).toBeGreaterThan(1);
    // ... in priority order, and the rest are left unchecked.
    expect(answered).toEqual(names.slice(0, answered.length));
    expect(out.failed).toEqual(triples(names.slice(answered.length)));
    expect(out.errors).toEqual([`npm registry: stopped after ${Math.round(budgetMs / 1000)} s (time budget); the rest are checked on a later run`]);
  });

  it('a registry that is down on the first request stops at once', async () => {
    const reg = slowNpmFetch({ delayMs: 10, fail: () => new Response('down', { status: 503 }) });
    const out = await lookupRegistries(triples(Array.from({ length: 10 }, (_, i) => `p${i}`)), {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 5_000 }),
    });
    expect(reg.calls).toHaveLength(1);
    expect(out.failed).toHaveLength(10);
    expect(out.versions).toEqual([]);
    expect(out.errors).toEqual([expect.stringMatching(/^npm registry: HTTP 503/)]);
  });

  it('a registry that goes down mid-run starts no new requests', async () => {
    const reg = slowNpmFetch({ delayMs: 20, fail: (_url, n) => (n >= 3 ? new Response('busy', { status: 429 }) : null) });
    const out = await lookupRegistries(triples(Array.from({ length: 30 }, (_, i) => `p${i}`)), {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 5_000 }),
    });
    // At most the requests already in flight when the 429 came back.
    expect(reg.calls.length).toBeLessThanOrEqual(2 + REGISTRY_CONCURRENCY);
    expect(out.versions.length + out.failed.length).toBe(30);
    expect(out.failed.length).toBeGreaterThanOrEqual(30 - 2 - REGISTRY_CONCURRENCY);
    expect(out.errors.join(' ')).toMatch(/npm registry: HTTP 429/);
  });
});
