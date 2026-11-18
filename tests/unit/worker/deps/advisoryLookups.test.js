// DEPHL-004 (epic 8 FR-050, FR-054, NFR-013, NFR-014): advisory lookups in
// the deps_secrets stage. With the online-lookups setting off nothing is sent
// and packages stay not_checked (no raw_advisory_query row). With it on, the
// stage hands only ecosystem, package and version to the OSV lookup, stores
// advisories in raw_advisory, caches each checked version by fetched_at and
// skips fresh ones on re-runs. A failed lookup never fails the run: the stage
// finishes with a warning, which is also posted as a progress message so the
// Indexing log shows it. No real network call is made anywhere in this file.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { WORKER_MSG } from '../../../../src/shared/ipcChannels.js';
import { createDepsSecretsStage, depsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import { STAGES } from '../../../../src/worker/stages/index.js';
import { withOnlineLookups } from '../../../../src/worker/pipeline.js';
import { ADVISORY_FRESHNESS_SECONDS } from '../../../../src/worker/deps/advisoryLookups.js';
import { createHttpClient } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupAdvisories } from '../../../../src/worker/deps/lookups/osvClient.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const NOW = 1_800_000_000;
const FILES = [
  { path: 'api/requirements.txt', content: 'requests==2.28.0\nflask==2.0.0\n' },
  { path: 'tools/requirements.txt', content: 'requests==2.28.0\n' }, // same version again: looked up once
  { path: 'src/app.py', content: 'print(1)\n' },
];
const EXPECTED_PACKAGES = [
  { ecosystem: 'pypi', package: 'flask', version: '2.0.0' },
  { ecosystem: 'pypi', package: 'requests', version: '2.28.0' },
];

const ADVISORY = {
  id: 'PYSEC-2023-1',
  ecosystem: 'pypi',
  package: 'requests',
  summary: 'Requests leaks Proxy-Authorization headers',
  severity: 'moderate',
  cvssScore: 5.4,
  affected: [{ package: { ecosystem: 'PyPI', name: 'requests' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.3.0' }, { fixed: '2.31.0' }] }] }],
  publishedAt: 1_684_786_509,
};

/** A synchronous stand-in for the OSV lookup that records what it was given. */
function fakeLookup(behaviour = {}) {
  const calls = [];
  const fn = vi.fn((packages, opts) => {
    calls.push({ packages: packages.map((p) => ({ ...p })), opts });
    if (behaviour.throws) throw new Error(behaviour.throws);
    if (behaviour.result) return behaviour.result;
    return {
      results: packages.map((p) => ({ ...p, advisoryIds: p.package === 'requests' ? [ADVISORY.id] : [] })),
      advisories: packages.some((p) => p.package === 'requests') && !(opts?.knownAdvisoryIds ?? []).includes(ADVISORY.id) ? [ADVISORY] : [],
      failed: [],
      errors: [],
    };
  });
  return { fn, calls };
}

describe('deps_secrets stage: OSV advisory lookups', () => {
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

  const run = (stage, { onlineLookups, events = [] } = {}) =>
    runPipeline({
      db,
      stages: [stage],
      post: (e) => events.push(e),
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', onlineLookups },
    });
  const queryRows = () =>
    db
      .prepare('SELECT ecosystem, package, version, advisory_ids, fetched_at FROM raw_advisory_query ORDER BY package')
      .all()
      .map((r) => ({ ...r, advisory_ids: JSON.parse(r.advisory_ids) }));
  const advisoryRows = () => db.prepare('SELECT * FROM raw_advisory ORDER BY id').all();
  const stageRow = (runId) => db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'deps_secrets'").get(runId);
  const failingFetch = () => {
    const fetch = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('documents a freshness window of one day', () => {
    expect(ADVISORY_FRESHNESS_SECONDS).toBe(24 * 60 * 60);
  });

  it('FR-054: with online lookups off no request is made and packages stay not_checked', () => {
    const fetch = failingFetch();
    const lookup = fakeLookup({ throws: 'lookup must not be called' });
    const stage = createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW });
    const events = [];
    const result = run(stage, { onlineLookups: false, events });

    expect(result.status).toBe('done');
    expect(fetch).not.toHaveBeenCalled();
    expect(lookup.fn).not.toHaveBeenCalled();
    expect(queryRows()).toEqual([]);
    expect(advisoryRows()).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM raw_lockfile_entry').get().n).toBeGreaterThan(0);
    expect(stageRow(result.runId)).toEqual({ status: 'done', error: null });
    const messages = events.filter((e) => e.type === WORKER_MSG.STAGE_PROGRESS).map((e) => e.message);
    expect(messages.some((m) => /lookups are off/i.test(m) && /not checked/i.test(m))).toBe(true);
  });

  it('the registered stage has no network lookup wired in (only the real worker adds one)', () => {
    const fetch = failingFetch();
    const result = run(depsSecretsStage, { onlineLookups: true });
    expect(result.status).toBe('done');
    expect(fetch).not.toHaveBeenCalled();
    expect(queryRows()).toEqual([]);
  });

  it('the real worker swaps in a deps_secrets stage with the lookup wired in and keeps every other stage', () => {
    const lookup = fakeLookup();
    const stages = withOnlineLookups(STAGES, { lookupAdvisories: lookup.fn });
    expect(stages.map((s) => s.id)).toEqual(STAGES.map((s) => s.id));
    stages.forEach((s, i) => (s.id === 'deps_secrets' ? expect(s).not.toBe(STAGES[i]) : expect(s).toBe(STAGES[i])));
    const stage = stages.find((s) => s.id === 'deps_secrets');
    expect(run(stage, { onlineLookups: true }).status).toBe('done');
    expect(lookup.fn).toHaveBeenCalledTimes(1);
  });

  it('NFR-013: hands the lookup only ecosystem, package and version, once per distinct version', () => {
    const lookup = fakeLookup();
    run(createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW }), { onlineLookups: true });
    expect(lookup.fn).toHaveBeenCalledTimes(1);
    expect(lookup.calls[0].packages).toEqual(EXPECTED_PACKAGES);
    for (const p of lookup.calls[0].packages) expect(Object.keys(p).sort()).toEqual(['ecosystem', 'package', 'version']);
  });

  it('FR-050: stores advisories in raw_advisory and records each checked version with fetched_at', () => {
    const lookup = fakeLookup();
    const result = run(createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW }), { onlineLookups: true });
    expect(result.status).toBe('done');
    expect(stageRow(result.runId)).toEqual({ status: 'done', error: null });

    const [adv] = advisoryRows();
    expect(advisoryRows()).toHaveLength(1);
    expect(adv).toMatchObject({
      id: 'PYSEC-2023-1',
      ecosystem: 'pypi',
      package: 'requests',
      summary: ADVISORY.summary,
      severity: 'moderate',
      cvss_score: 5.4,
      published_at: ADVISORY.publishedAt,
      fetched_at: NOW,
    });
    expect(JSON.parse(adv.affected)).toEqual(ADVISORY.affected);
    expect(queryRows()).toEqual([
      { ecosystem: 'pypi', package: 'flask', version: '2.0.0', advisory_ids: [], fetched_at: NOW },
      { ecosystem: 'pypi', package: 'requests', version: '2.28.0', advisory_ids: ['PYSEC-2023-1'], fetched_at: NOW },
    ]);
  });

  it('caches by fetched_at: a re-run inside the freshness window sends nothing; after it, everything again', () => {
    let now = NOW;
    const lookup = fakeLookup();
    const stage = createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => now });
    run(stage, { onlineLookups: true });
    expect(lookup.fn).toHaveBeenCalledTimes(1);

    now = NOW + ADVISORY_FRESHNESS_SECONDS - 60;
    const events = [];
    expect(run(stage, { onlineLookups: true, events }).status).toBe('done');
    expect(lookup.fn).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === WORKER_MSG.STAGE_PROGRESS && /fresh/i.test(e.message ?? ''))).toBe(true);

    // One version drops out of the cache: only it is sent, and the fresh
    // advisory is passed as already known so its details are not re-fetched.
    db.prepare("DELETE FROM raw_advisory_query WHERE package = 'requests'").run();
    run(stage, { onlineLookups: true });
    expect(lookup.fn).toHaveBeenCalledTimes(2);
    expect(lookup.calls[1].packages).toEqual([{ ecosystem: 'pypi', package: 'requests', version: '2.28.0' }]);
    expect(lookup.calls[1].opts.knownAdvisoryIds).toEqual(['PYSEC-2023-1']);

    // Past the window for both rows (requests was re-fetched at the later clock).
    now += ADVISORY_FRESHNESS_SECONDS + 1;
    run(stage, { onlineLookups: true });
    expect(lookup.fn).toHaveBeenCalledTimes(3);
    expect(lookup.calls[2].packages).toEqual(EXPECTED_PACKAGES);
    expect(queryRows().every((r) => r.fetched_at === now)).toBe(true);
  });

  it('NFR-014: a failed lookup never fails the run; packages stay not_checked and the warning says why', () => {
    const lookup = fakeLookup({
      result: { results: [], advisories: [], failed: EXPECTED_PACKAGES, errors: ['OSV.dev request failed: network error (fetch failed)'] },
    });
    const events = [];
    const result = run(createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW }), { onlineLookups: true, events });

    expect(result.status).toBe('done');
    expect(queryRows()).toEqual([]);
    const row = stageRow(result.runId);
    expect(row.status).toBe('done');
    expect(row.error).toMatch(/2 of 2 packages not checked/i);
    expect(row.error).toMatch(/fetch failed/);
    const completed = events.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED);
    expect(completed.warning).toBe(row.error);
    // Shown in the Indexing log as a progress line.
    expect(events.some((e) => e.type === WORKER_MSG.STAGE_PROGRESS && e.message === row.error)).toBe(true);
  });

  it('NFR-014: a lookup that throws is treated like an offline lookup', () => {
    const lookup = fakeLookup({ throws: 'worker crashed' });
    const result = run(createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW }), { onlineLookups: true });
    expect(result.status).toBe('done');
    expect(queryRows()).toEqual([]);
    expect(stageRow(result.runId).error).toMatch(/not checked.*worker crashed/i);
  });

  it('NFR-014: end to end with the real OSV client, a 503 leaves packages not_checked with the status in the warning', async () => {
    const fetch = vi.fn(async () => new Response('unavailable', { status: 503 }));
    const http = createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 1_000 });
    const outcome = await lookupAdvisories(EXPECTED_PACKAGES, { http });
    const result = run(createDepsSecretsStage({ lookupAdvisories: () => outcome, now: () => NOW }), { onlineLookups: true });
    expect(fetch).toHaveBeenCalled();
    expect(result.status).toBe('done');
    expect(queryRows()).toEqual([]);
    expect(stageRow(result.runId).error).toMatch(/503/);
  });

  it('a partial failure stores what succeeded and names how many were not checked', () => {
    const lookup = fakeLookup({
      result: {
        results: [{ ...EXPECTED_PACKAGES[0], advisoryIds: [] }],
        advisories: [],
        failed: [EXPECTED_PACKAGES[1]],
        errors: ['OSV.dev request timed out after 15 s'],
      },
    });
    const result = run(createDepsSecretsStage({ lookupAdvisories: lookup.fn, now: () => NOW }), { onlineLookups: true });
    expect(queryRows().map((r) => r.package)).toEqual(['flask']);
    expect(stageRow(result.runId).error).toMatch(/1 of 2 packages not checked.*timed out/i);
  });
});
