// Read-only ownership queries (OWNHI-003, FR-026, FR-028): the Hotspots
// Ownership metric, the inspector's file ownership (authors, top owner, bus
// factor, top authors) and the Files blame-age strip. Seeded with a small
// history and blame; metrics come from the real Transform stage.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getFileOwnership, getBlameStrip } from '../../../../src/main/queries/ownershipQueries.js';
import { getHotspots } from '../../../../src/main/queries/historyQueries.js';
import { HOTSPOT_METRICS, ownershipScore } from '../../../../src/shared/history/hotspotMetrics.js';
import { SHALLOW_REASON } from '../../../../src/worker/stages/extractHistory.js';
import { makeTempDb, seedCommit, seedMetrics, seedHistory, seedBlame, COMMIT_A } from './seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/shared.js', lines: 6 },
  { path: 'README.md', lines: 2 },
  { path: 'lib/failed.js', lines: 3 }, // blame failed: no raw_blame_range rows
];

const HISTORY = [
  {
    sha: H1, author: 'Ann', committedAt: T - 100 * DAY, subject: 'Initial commit',
    files: ['src/app.js', 'src/shared.js', 'README.md', 'lib/failed.js'].map((path) => ({ path, changeType: 'A', added: 1 })),
  },
  {
    sha: H2, parents: [H1], author: 'Bob', authoredAt: T - 60 * DAY, committedAt: T - 50 * DAY, subject: 'Edit',
    files: [{ path: 'src/app.js' }, { path: 'src/shared.js' }],
  },
  { sha: H3, parents: [H2], author: 'Cy', committedAt: T - 10 * DAY, subject: 'Share', files: [{ path: 'src/shared.js' }] },
  { sha: COMMIT_A, parents: [H3], author: 'Ann', committedAt: T, subject: 'Tweak', files: [{ path: 'src/app.js' }] },
];

function seedBlames(db) {
  // src/app.js: Ann 8 (H1 1-6, HEAD 9-10), Bob 2 (H2 7-8) → bus factor 1, top 0.8.
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 2, sha: H2 },
    { start: 9, count: 2, sha: COMMIT_A },
  ]);
  // src/shared.js: Ann, Bob, Cy 2 lines each → bus factor 2, top 1/3 (Ann: lowest author id).
  seedBlame(db, COMMIT_A, 'src/shared.js', [
    { start: 1, count: 2, sha: H1 },
    { start: 3, count: 2, sha: H2 },
    { start: 5, count: 2, sha: H3 },
  ]);
  // README.md: Ann only → bus factor 1, top 1.
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 2, sha: H1 }]);
}

async function seedAnalysed(db) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    files: FILES,
    stages: { extract_history: { status: 'done' }, extract_blame: { status: 'done' } },
  });
  seedHistory(db, HISTORY);
  seedBlames(db);
  await seedMetrics(db, COMMIT_A, { runId });
}

/** History extracted by an earlier run, then a shallow run: old blame rows remain but must not be used. */
async function seedHistoryUnavailable(db) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, runStatus: null });
  seedHistory(db, HISTORY);
  seedBlames(db);
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    files: FILES,
    stages: { extract_history: { status: 'skipped', error: SHALLOW_REASON }, extract_blame: { status: 'skipped' } },
  });
  await seedMetrics(db, COMMIT_A, { runId });
}

describe('ownershipQueries', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  describe('Hotspots Ownership metric', () => {
    it('is a documented hotspot metric: top owner share divided by bus factor, null when not blamed', () => {
      expect(HOTSPOT_METRICS).toContain('ownership');
      expect(ownershipScore({ busFactor: 1, topOwnerShare: 1 })).toBe(1);
      expect(ownershipScore({ busFactor: 2, topOwnerShare: 0.4 })).toBeCloseTo(0.2);
      expect(ownershipScore({ busFactor: null, topOwnerShare: null })).toBeNull();
      expect(ownershipScore({ busFactor: 0, topOwnerShare: 0 })).toBeNull();
    });

    it('exposes an ownership value and the ownership fields per file', async () => {
      await seedAnalysed(db);
      // The Ownership metric lists every source file (SCORE-006); README.md is docs.
      const r = getHotspots(db, COMMIT_A, { metric: 'ownership' });
      const byPath = Object.fromEntries(r.files.map((f) => [f.path, f]));
      expect(byPath['src/app.js'].metrics.ownership).toBeCloseTo(0.8);
      expect(byPath['src/app.js']).toMatchObject({ authorCount: 2, busFactor: 1, topOwnerName: 'Ann' });
      expect(byPath['src/app.js'].topOwnerShare).toBeCloseTo(0.8);
      expect(byPath['src/shared.js'].metrics.ownership).toBeCloseTo(1 / 6);
      expect(byPath['src/shared.js']).toMatchObject({ authorCount: 3, busFactor: 2, topOwnerName: 'Ann' });
      expect(byPath['README.md']).toBeUndefined();
      expect(byPath['lib/failed.js'].metrics.ownership).toBeNull();
      expect(byPath['lib/failed.js']).toMatchObject({ authorCount: null, busFactor: null, topOwnerName: null, topOwnerShare: null });
    });

    it('ranks by ownership like the other metrics, unblamed files last', async () => {
      await seedAnalysed(db);
      const r = getHotspots(db, COMMIT_A, { metric: 'ownership' });
      expect(r.metric).toBe('ownership');
      expect(r.files.map((f) => f.path)).toEqual(['src/app.js', 'src/shared.js', 'lib/failed.js']);
      expect(r.files.map((f) => f.rank)).toEqual([1, 2, 3]);
    });

    it('is null for every file when history is unavailable', async () => {
      await seedHistoryUnavailable(db);
      const r = getHotspots(db, COMMIT_A, { metric: 'ownership' });
      for (const f of r.files) {
        expect(f.metrics.ownership, f.path).toBeNull();
        expect(f.busFactor, f.path).toBeNull();
      }
    });
  });

  describe('getFileOwnership', () => {
    it('returns author_count, bus_factor, top owner and the top authors list', async () => {
      await seedAnalysed(db);
      const r = getFileOwnership(db, COMMIT_A, 'src/app.js');
      expect(r).toMatchObject({ commitSha: COMMIT_A, path: 'src/app.js', historyAvailable: true, blamed: true, authorCount: 2, busFactor: 1, lines: 10 });
      expect(r.topOwner.name).toBe('Ann');
      expect(r.topOwner.share).toBeCloseTo(0.8);
      expect(r.authors).toEqual([
        { name: 'Ann', email: 'ann@example.com', linesOwned: 8, share: 0.8, commitCount: 2 },
        { name: 'Bob', email: 'bob@example.com', linesOwned: 2, share: 0.2, commitCount: 1 },
      ]);
    });

    it('orders authors by lines owned and honours a limit', async () => {
      await seedAnalysed(db);
      const all = getFileOwnership(db, COMMIT_A, 'src/shared.js');
      expect(all).toMatchObject({ authorCount: 3, busFactor: 2 });
      expect(all.authors.map((a) => [a.name, a.linesOwned, a.commitCount])).toEqual([
        ['Ann', 2, 1],
        ['Bob', 2, 1],
        ['Cy', 2, 1],
      ]);
      const top2 = getFileOwnership(db, COMMIT_A, 'src/shared.js', { limit: 2 });
      expect(top2.authors.map((a) => a.name)).toEqual(['Ann', 'Bob']);
      expect(top2.authorCount).toBe(3);
    });

    it('returns nulls and an empty list for a file that was not blamed', async () => {
      await seedAnalysed(db);
      expect(getFileOwnership(db, COMMIT_A, 'lib/failed.js')).toMatchObject({
        historyAvailable: true,
        blamed: false,
        authorCount: null,
        busFactor: null,
        topOwner: null,
        authors: [],
      });
    });

    it('returns nulls and an empty list when history is unavailable, even with old blame rows', async () => {
      await seedHistoryUnavailable(db);
      expect(getFileOwnership(db, COMMIT_A, 'src/app.js')).toMatchObject({
        historyAvailable: false,
        blamed: false,
        authorCount: null,
        busFactor: null,
        topOwner: null,
        authors: [],
      });
    });

    it('returns nulls, not an error, for an unknown path or an empty database', async () => {
      expect(getFileOwnership(db, COMMIT_A, 'nope.js')).toMatchObject({ authorCount: null, topOwner: null, authors: [] });
      await seedAnalysed(db);
      expect(getFileOwnership(db, COMMIT_A, 'nope.js')).toMatchObject({ blamed: false, authorCount: null, authors: [] });
    });

    it('rejects a non-string path', () => {
      expect(() => getFileOwnership(db, COMMIT_A, 42)).toThrow(TypeError);
    });
  });

  describe('getBlameStrip', () => {
    it('returns the line ranges with each commit authored_at, author name and sha', async () => {
      await seedAnalysed(db);
      const r = getBlameStrip(db, COMMIT_A, 'src/app.js');
      expect(r).toMatchObject({ commitSha: COMMIT_A, path: 'src/app.js', historyAvailable: true, blamed: true, lines: 10, headCommittedAt: T });
      expect(r.ranges).toEqual([
        { startLine: 1, endLine: 6, lineCount: 6, sha: H1, authoredAt: T - 100 * DAY, authorName: 'Ann', authorEmail: 'ann@example.com', identityName: 'Ann', authorKind: 'human' },
        { startLine: 7, endLine: 8, lineCount: 2, sha: H2, authoredAt: T - 60 * DAY, authorName: 'Bob', authorEmail: 'bob@example.com', identityName: 'Bob', authorKind: 'human' },
        { startLine: 9, endLine: 10, lineCount: 2, sha: COMMIT_A, authoredAt: T, authorName: 'Ann', authorEmail: 'ann@example.com', identityName: 'Ann', authorKind: 'human' },
      ]);
      expect(r.oldestAt).toBe(T - 100 * DAY);
      expect(r.newestAt).toBe(T);
    });

    it('returns an empty strip for a file that was not blamed', async () => {
      await seedAnalysed(db);
      expect(getBlameStrip(db, COMMIT_A, 'lib/failed.js')).toMatchObject({ blamed: false, ranges: [], oldestAt: null, newestAt: null });
    });

    it('returns an empty strip when history is unavailable, even with old blame rows', async () => {
      await seedHistoryUnavailable(db);
      expect(getBlameStrip(db, COMMIT_A, 'src/app.js')).toMatchObject({ historyAvailable: false, blamed: false, ranges: [] });
    });

    it('returns an empty strip, not an error, for an unknown path or an empty database', async () => {
      expect(getBlameStrip(db, COMMIT_A, 'nope.js')).toMatchObject({ ranges: [], lines: null });
      await seedAnalysed(db);
      expect(getBlameStrip(db, COMMIT_A, 'nope.js')).toMatchObject({ blamed: false, ranges: [] });
    });

    it('rejects a non-string path', () => {
      expect(() => getBlameStrip(db, COMMIT_A, null)).toThrow(TypeError);
    });
  });
});
