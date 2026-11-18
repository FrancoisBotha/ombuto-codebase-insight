// DEPHL-005 (epic 8 FR-051, FR-054, NFR-013, NFR-014): registry lookups in
// the deps_secrets stage. With lookups on, the stage hands the registry
// lookup only ecosystem, package and version, stores the latest version in
// raw_package and per-version licence / deprecation / publish date in
// raw_package_version, and skips rows still inside the freshness window. A
// registry that fails leaves its packages not_checked (no fresh
// raw_package_version row) and the stage warning names it. No real network.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { WORKER_MSG } from '../../../../src/shared/ipcChannels.js';
import { createDepsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import { STAGES } from '../../../../src/worker/stages/index.js';
import { withOnlineLookups } from '../../../../src/worker/pipeline.js';
import { REGISTRY_FRESHNESS_SECONDS } from '../../../../src/worker/deps/registryLookups.js';
import { createHttpClient } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupRegistries } from '../../../../src/worker/deps/lookups/registries/index.js';
import { createSyncRegistryLookup } from '../../../../src/worker/deps/lookups/syncBridge.js';
import { fakeRegistryFetch } from '../../../fixtures/registries/registryFixtures.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const NOW = 1_800_000_000;
const PACKAGE_LOCK = JSON.stringify({
  name: 'web',
  lockfileVersion: 3,
  packages: {
    '': { name: 'web', dependencies: { lodash: '^4.17.0', 'left-pad': '^1.3.0' } },
    'node_modules/lodash': { version: '4.17.20' },
    'node_modules/left-pad': { version: '1.3.0' },
  },
});
const FILES = [
  { path: 'web/package-lock.json', content: PACKAGE_LOCK },
  { path: 'api/requirements.txt', content: 'requests==2.28.0\n' },
];
const EXPECTED_PACKAGES = [
  { ecosystem: 'npm', package: 'left-pad', version: '1.3.0' },
  { ecosystem: 'npm', package: 'lodash', version: '4.17.20' },
  { ecosystem: 'pypi', package: 'requests', version: '2.28.0' },
];

const VERSION = (p, extra = {}) => ({ ...p, license: 'MIT', isDeprecated: false, deprecationMsg: null, publishedAt: 1_600_000_000, ...extra });

/** Synchronous stand-in for the registry lookup that records what it was given. */
function fakeLookup(behaviour = {}) {
  const calls = [];
  const fn = vi.fn((packages) => {
    calls.push(packages.map((p) => ({ ...p })));
    if (behaviour.throws) throw new Error(behaviour.throws);
    if (behaviour.result) return behaviour.result;
    const seen = new Map();
    for (const p of packages) seen.set(`${p.ecosystem}|${p.package}`, { ecosystem: p.ecosystem, package: p.package, latestVersion: '9.0.0' });
    return {
      packages: [...seen.values()],
      versions: packages.map((p) =>
        VERSION(p, p.package === 'left-pad' ? { license: null, isDeprecated: true, deprecationMsg: 'use padStart' } : {}),
      ),
      failed: [],
      errors: [],
    };
  });
  return { fn, calls };
}

describe('deps_secrets stage: registry lookups', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    t.cleanup();
  });

  const run = (stage, { onlineLookups = true, events = [] } = {}) =>
    runPipeline({
      db,
      stages: [stage],
      post: (e) => events.push(e),
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', onlineLookups },
    });
  const stageFor = (lookup, now = () => NOW) => createDepsSecretsStage({ lookupRegistries: lookup, now });
  const packageRows = () => db.prepare('SELECT * FROM raw_package ORDER BY ecosystem, package').all();
  const versionRows = () => db.prepare('SELECT * FROM raw_package_version ORDER BY ecosystem, package, version').all();
  const stageRow = (runId) => db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'deps_secrets'").get(runId);

  it('documents a freshness window of one day', () => {
    expect(REGISTRY_FRESHNESS_SECONDS).toBe(24 * 60 * 60);
  });

  it('FR-054: with online lookups off the registry lookup is never called', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const lookup = fakeLookup({ throws: 'must not be called' });
    const result = run(stageFor(lookup.fn), { onlineLookups: false });
    expect(result.status).toBe('done');
    expect(lookup.fn).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(packageRows()).toEqual([]);
    expect(versionRows()).toEqual([]);
  });

  it('NFR-013: hands the lookup only ecosystem, package and version, once per distinct version', () => {
    const lookup = fakeLookup();
    run(stageFor(lookup.fn));
    expect(lookup.fn).toHaveBeenCalledTimes(1);
    expect(lookup.calls[0]).toEqual(EXPECTED_PACKAGES);
    for (const p of lookup.calls[0]) expect(Object.keys(p).sort()).toEqual(['ecosystem', 'package', 'version']);
  });

  it('FR-051: stores the latest version in raw_package and licence, deprecation and publish date in raw_package_version', () => {
    const result = run(stageFor(fakeLookup().fn));
    expect(stageRow(result.runId)).toEqual({ status: 'done', error: null });
    expect(packageRows()).toEqual([
      { ecosystem: 'npm', package: 'left-pad', latest_version: '9.0.0', fetched_at: NOW },
      { ecosystem: 'npm', package: 'lodash', latest_version: '9.0.0', fetched_at: NOW },
      { ecosystem: 'pypi', package: 'requests', latest_version: '9.0.0', fetched_at: NOW },
    ]);
    expect(versionRows()).toEqual([
      {
        ecosystem: 'npm',
        package: 'left-pad',
        version: '1.3.0',
        license: null,
        is_deprecated: 1,
        deprecation_msg: 'use padStart',
        published_at: 1_600_000_000,
        fetched_at: NOW,
      },
      { ecosystem: 'npm', package: 'lodash', version: '4.17.20', license: 'MIT', is_deprecated: 0, deprecation_msg: null, published_at: 1_600_000_000, fetched_at: NOW },
      { ecosystem: 'pypi', package: 'requests', version: '2.28.0', license: 'MIT', is_deprecated: 0, deprecation_msg: null, published_at: 1_600_000_000, fetched_at: NOW },
    ]);
  });

  it('skips lookups while raw_package and raw_package_version rows are fresh; re-asks stale ones only', () => {
    let now = NOW;
    const lookup = fakeLookup();
    const stage = stageFor(lookup.fn, () => now);
    run(stage);
    expect(lookup.fn).toHaveBeenCalledTimes(1);

    now = NOW + REGISTRY_FRESHNESS_SECONDS - 60;
    const events = [];
    run(stage, { events });
    expect(lookup.fn).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === WORKER_MSG.STAGE_PROGRESS && /registr.*fresh/i.test(e.message ?? ''))).toBe(true);

    // A stale version row: only that version is asked about.
    db.prepare("UPDATE raw_package_version SET fetched_at = 0 WHERE package = 'lodash'").run();
    run(stage);
    expect(lookup.fn).toHaveBeenCalledTimes(2);
    expect(lookup.calls[1]).toEqual([{ ecosystem: 'npm', package: 'lodash', version: '4.17.20' }]);

    // A stale package row (latest version) also triggers a lookup.
    db.prepare("UPDATE raw_package SET fetched_at = 0 WHERE package = 'requests'").run();
    run(stage);
    expect(lookup.fn).toHaveBeenCalledTimes(3);
    expect(lookup.calls[2]).toEqual([{ ecosystem: 'pypi', package: 'requests', version: '2.28.0' }]);

    // Past the window, everything again.
    now += REGISTRY_FRESHNESS_SECONDS + 1;
    run(stage);
    expect(lookup.calls[3]).toEqual(EXPECTED_PACKAGES);
  });

  it('NFR-014: a failing registry leaves its packages not_checked, keeps the rest, and the warning names it', () => {
    const lookup = fakeLookup({
      result: {
        packages: [{ ecosystem: 'pypi', package: 'requests', latestVersion: '2.32.3' }],
        versions: [VERSION(EXPECTED_PACKAGES[2])],
        failed: EXPECTED_PACKAGES.slice(0, 2),
        errors: ['npm registry: network error (fetch failed)'],
      },
    });
    const events = [];
    const result = run(stageFor(lookup.fn), { events });
    expect(result.status).toBe('done');
    expect(versionRows().map((r) => r.package)).toEqual(['requests']);
    expect(packageRows().map((r) => r.package)).toEqual(['requests']);
    const row = stageRow(result.runId);
    expect(row.status).toBe('done');
    expect(row.error).toMatch(/2 of 3 packages not checked/);
    expect(row.error).toMatch(/npm registry/);
    expect(events.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED).warning).toBe(row.error);
    expect(events.some((e) => e.type === WORKER_MSG.STAGE_PROGRESS && e.message === row.error)).toBe(true);
  });

  it('NFR-014: end to end with the real clients, an npm outage only affects npm and the warning names the registry', async () => {
    const reg = fakeRegistryFetch({ fail: (url) => (url.host === 'registry.npmjs.org' ? new Response('down', { status: 503 }) : null) });
    const outcome = await lookupRegistries(EXPECTED_PACKAGES, {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 1_000 }),
    });
    const result = run(stageFor(() => outcome));
    expect(result.status).toBe('done');
    expect(versionRows().map((r) => `${r.ecosystem}:${r.package}`)).toEqual(['pypi:requests']);
    expect(packageRows()).toEqual([{ ecosystem: 'pypi', package: 'requests', latest_version: '2.32.3', fetched_at: NOW }]);
    expect(stageRow(result.runId).error).toMatch(/npm registry: HTTP 503/);
    expect(stageRow(result.runId).error).not.toMatch(/PyPI/);
  });

  it('NFR-014: a lookup that throws leaves everything not_checked without failing the run', () => {
    const result = run(stageFor(fakeLookup({ throws: 'worker crashed' }).fn));
    expect(result.status).toBe('done');
    expect(versionRows()).toEqual([]);
    expect(stageRow(result.runId).error).toMatch(/3 of 3 packages not checked.*worker crashed/);
  });

  it('ignores answers for versions it did not ask about', () => {
    const lookup = fakeLookup({
      result: {
        packages: [{ ecosystem: 'npm', package: 'evil', latestVersion: '1' }],
        versions: [VERSION({ ecosystem: 'npm', package: 'evil', version: '1' }), VERSION(EXPECTED_PACKAGES[1])],
        failed: [],
        errors: [],
      },
    });
    run(stageFor(lookup.fn));
    expect(versionRows().map((r) => r.package)).toEqual(['lodash']);
    expect(packageRows()).toEqual([]);
  });

  it('NFR-014: the worker-thread bridge turns an offline worker into not_checked with the reason', () => {
    const lookup = createSyncRegistryLookup({
      moduleUrl: new URL('../../../fixtures/lookups/asyncTasks.js', import.meta.url).href,
      exportName: 'offline',
      timeoutMs: 10_000,
    });
    const result = run(stageFor(lookup));
    expect(result.status).toBe('done');
    expect(versionRows()).toEqual([]);
    expect(stageRow(result.runId).error).toMatch(/Registry lookups: 3 of 3 packages not checked.*fetch failed/);
  });

  it('the real worker wires in the registry lookup alongside the advisory lookup', () => {
    const lookup = fakeLookup();
    const stages = withOnlineLookups(STAGES, { lookupRegistries: lookup.fn });
    expect(stages.map((s) => s.id)).toEqual(STAGES.map((s) => s.id));
    run(stages.find((s) => s.id === 'deps_secrets'));
    expect(lookup.fn).toHaveBeenCalledTimes(1);
    expect(versionRows()).toHaveLength(3);
  });
});
