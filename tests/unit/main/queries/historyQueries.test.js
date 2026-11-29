// Read-only history queries (HSPOT-003, FR-020..FR-023): the Hotspots ranking,
// the inspector's file timeline, the Files History tab and the history
// status. Seeded with a small history that renames src/old.js → src/new.js,
// plus a commit not reachable from HEAD that must never count. Metrics come
// from the real Transform stage.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getHistoryStatus,
  getHotspots,
  getFileTimeline,
  getFileHistory,
  TIMELINE_WEEKS,
} from '../../../../src/main/queries/historyQueries.js';
import { FIX_COMMIT_KEYWORDS } from '../../../../src/shared/history/hotspotMetrics.js';
import { SHALLOW_REASON } from '../../../../src/worker/stages/extractHistory.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, seedHistory, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000; // HEAD (COMMIT_A) commit time = raw_snapshot.committed_at
const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const C2B = '3'.repeat(40);
const C3 = '4'.repeat(40);
const C4 = '5'.repeat(40);
const UNREACHABLE = 'e'.repeat(40);

const FILES = [
  { path: 'README.md', content: '# Title\n' },
  { path: 'src/app.js', content: 'function a() {}\nfunction b() {}\n' },
  { path: 'src/new.js', content: 'function c() {}\n' },
  { path: 'lib/util.py', content: 'x = 1\n' },
];

const HISTORY = [
  {
    sha: C1, parents: [], author: 'Ada', committedAt: T - 200 * DAY, subject: 'Initial commit',
    files: [
      { path: 'src/old.js', changeType: 'A', added: 10, deleted: 0 },
      { path: 'src/app.js', changeType: 'A', added: 50, deleted: 0 },
      { path: 'README.md', changeType: 'A', added: 1, deleted: 0 },
    ],
  },
  {
    sha: C2B, parents: [C1], author: 'Bob', committedAt: T - 150 * DAY, subject: 'Add prefix option',
    files: [{ path: 'lib/util.py', changeType: 'A', added: 1, deleted: 0 }],
  },
  {
    sha: C2, parents: [C2B], author: 'Ada', committedAt: T - 100 * DAY, subject: 'fix: crash on empty input',
    files: [{ path: 'src/app.js', added: 5, deleted: 2 }],
  },
  {
    sha: C3, parents: [C2], author: 'Bob', committedAt: T - 30 * DAY, subject: 'Rename old to new',
    files: [{ path: 'src/new.js', oldPath: 'src/old.js', changeType: 'R', added: 1, deleted: 1 }],
  },
  {
    sha: C4, parents: [C3], author: 'Cy', committedAt: T - 10 * DAY, subject: 'Hotfix bug in parser',
    files: [
      { path: 'src/new.js', added: 3, deleted: 0 },
      { path: 'src/app.js', added: 1, deleted: 1 },
    ],
  },
  {
    sha: COMMIT_A, parents: [C4], author: 'Ada', committedAt: T, subject: 'Revert "Speed up app"',
    files: [{ path: 'src/app.js', added: 2, deleted: 2 }],
  },
  {
    // A side branch commit not reachable from HEAD: never counted.
    sha: UNREACHABLE, parents: [C4], author: 'Eve', committedAt: T - 5 * DAY, subject: 'fix everything',
    files: [{ path: 'src/app.js', added: 100, deleted: 100 }],
  },
];

const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);

function seedFunctions(db) {
  // src/app.js: cc 5 + 2 = 7 (max 5); src/new.js: cc 10.
  seedSymbol(db, { blobSha: sha(COMMIT_A, 'src/app.js'), kind: 'function', name: 'a', startLine: 1, endLine: 1, fn: { decisionPoints: 4 } });
  seedSymbol(db, { blobSha: sha(COMMIT_A, 'src/app.js'), kind: 'function', name: 'b', startLine: 2, endLine: 2, fn: { decisionPoints: 1 } });
  seedSymbol(db, { blobSha: sha(COMMIT_A, 'src/new.js'), kind: 'function', name: 'c', startLine: 1, endLine: 1, fn: { decisionPoints: 9 } });
}

async function seedWithHistory(db) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'done' } } });
  seedHistory(db, HISTORY);
  seedFunctions(db);
  await seedMetrics(db, COMMIT_A, { runId });
  return runId;
}

async function seedWithoutHistory(db, error) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'skipped', error } } });
  seedFunctions(db);
  await seedMetrics(db, COMMIT_A, { runId });
  return runId;
}

describe('historyQueries', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  describe('getHistoryStatus', () => {
    it('reports history as available when extract_history finished and HEAD is in raw_commit', async () => {
      await seedWithHistory(db);
      expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ commitSha: COMMIT_A, available: true, reason: null, message: null });
    });

    it('reports a shallow clone with the stage message', async () => {
      await seedWithoutHistory(db, SHALLOW_REASON);
      expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: false, reason: 'shallow', message: SHALLOW_REASON });
    });

    it('reports a git error with the stage message', async () => {
      const msg = "History unavailable: git could not read this repository's history (fatal: bad object). Complexity results are still available.";
      await seedWithoutHistory(db, msg);
      expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: false, reason: 'git_error', message: msg });
    });

    it('treats a failed extract_history stage as a git error', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, stages: { extract_history: { status: 'failed', error: 'boom' } } });
      expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: false, reason: 'git_error', message: 'boom' });
    });

    it('reports not analysed when there is no run, or the stage has not run yet', () => {
      expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: false, reason: 'not_analysed' });
      seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: 'running' });
      expect(getHistoryStatus(db, COMMIT_B)).toMatchObject({ available: false, reason: 'not_analysed' });
    });

    it('keeps the last finished run while a refresh is still pending', async () => {
      await seedWithHistory(db);
      seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, runStatus: 'running' });
      expect(getHistoryStatus(db, COMMIT_A).available).toBe(true);
    });
  });

  describe('getHotspots', () => {
    it('returns the source files at HEAD with churn, complexity, code age, fix commits and all metric values', async () => {
      await seedWithHistory(db);
      const r = getHotspots(db, COMMIT_A);
      expect(r.commitSha).toBe(COMMIT_A);
      expect(r.metric).toBe('churn_x_complexity');
      expect(r.historyAvailable).toBe(true);
      expect(r.headCommittedAt).toBe(T);
      expect(r.fixKeywords).toEqual([...FIX_COMMIT_KEYWORDS]);
      // Source files only, and no score-0 file (lib/util.py) for churn × complexity (SCORE-006).
      expect(r.files.map((f) => f.path).sort()).toEqual(['src/app.js', 'src/new.js']);

      const app = r.files.find((f) => f.path === 'src/app.js');
      expect(app).toMatchObject({
        path: 'src/app.js',
        modulePath: 'src',
        churnCommits: 4, // C1, C2, C4, HEAD; the unreachable commit is not counted
        churnLines: 50 + 7 + 2 + 4,
        complexitySum: 7,
        complexityMax: 5,
        firstCommitAt: T - 200 * DAY,
        lastCommitAt: T,
        codeAgeDays: 0,
        fixCommits: 3, // fix:, Hotfix bug, Revert
      });
      expect(typeof app.loc).toBe('number');
      // No blame seeded here: ownership is null (ownershipQueries.test.js covers it).
      expect(app.metrics).toEqual({ churn_x_complexity: 28, churn: 4, complexity: 7, code_age: 0, ownership: null, bug_fixes: 3 });

      const renamed = r.files.find((f) => f.path === 'src/new.js');
      expect(renamed).toMatchObject({ churnCommits: 3, churnLines: 15, fixCommits: 1, codeAgeDays: 10, firstCommitAt: T - 200 * DAY });
      expect(renamed.metrics.churn_x_complexity).toBe(30);
      const util = getHotspots(db, COMMIT_A, { metric: 'churn' }).files.find((f) => f.path === 'lib/util.py');
      expect(util).toMatchObject({ fixCommits: 0, codeAgeDays: 150 });
    });

    it('ranks by the requested metric, highest first, ties by path, with a 1-based rank', async () => {
      await seedWithHistory(db);
      const order = (metric) => getHotspots(db, COMMIT_A, { metric }).files.map((f) => f.path);
      // Source files only (README.md is docs); churn × complexity drops lib/util.py (score 0) (SCORE-006).
      expect(order('churn_x_complexity')).toEqual(['src/new.js', 'src/app.js']);
      expect(order('churn')).toEqual(['src/app.js', 'src/new.js', 'lib/util.py']);
      expect(order('complexity')).toEqual(['src/new.js', 'src/app.js', 'lib/util.py']);
      expect(order('code_age')).toEqual(['lib/util.py', 'src/new.js', 'src/app.js']);
      expect(order('bug_fixes')).toEqual(['src/app.js', 'src/new.js', 'lib/util.py']);
      expect(getHotspots(db, COMMIT_A, { metric: 'churn' }).files.map((f) => f.rank)).toEqual([1, 2, 3]);
      expect(getHotspots(db, COMMIT_A, { metric: 'bogus' }).metric).toBe('churn_x_complexity');
      expect(getHotspots(db, COMMIT_A, { metric: 'churn', limit: 2 }).files.map((f) => f.path)).toEqual(['src/app.js', 'src/new.js']);
    });

    it('returns complexity with null history fields when history is unavailable', async () => {
      await seedWithoutHistory(db, SHALLOW_REASON);
      const r = getHotspots(db, COMMIT_A, { metric: 'churn' });
      expect(r.historyAvailable).toBe(false);
      expect(r.files).toHaveLength(3); // source files only (SCORE-006)
      const app = r.files.find((f) => f.path === 'src/app.js');
      expect(app).toMatchObject({ churnCommits: null, churnLines: null, codeAgeDays: null, fixCommits: null, complexitySum: 7 });
      expect(app.metrics).toEqual({ churn_x_complexity: null, churn: null, complexity: 7, code_age: null, ownership: null, bug_fixes: null });
      // Complexity still ranks.
      expect(getHotspots(db, COMMIT_A, { metric: 'complexity' }).files[0].path).toBe('src/new.js');
    });

    it('returns an empty list for a commit that was never analysed, and never leaks another commit', async () => {
      expect(getHotspots(db, COMMIT_A)).toMatchObject({ commitSha: COMMIT_A, historyAvailable: false, headCommittedAt: null, files: [] });
      await seedWithHistory(db);
      seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'other.js', content: 'x\n' }] });
      await seedMetrics(db, COMMIT_B);
      expect(getHotspots(db, COMMIT_A).files.map((f) => f.path)).not.toContain('other.js');
      expect(getHotspots(db, COMMIT_B, { metric: 'complexity' }).files.map((f) => f.path)).toEqual(['other.js']);
    });
  });

  describe('getFileTimeline', () => {
    it('returns the inspector cells and a 26-week timeline ending at HEAD commit time', async () => {
      await seedWithHistory(db);
      const r = getFileTimeline(db, COMMIT_A, 'src/app.js');
      expect(r).toMatchObject({
        commitSha: COMMIT_A,
        path: 'src/app.js',
        historyAvailable: true,
        churnCommits: 4,
        churnLines: 63,
        complexitySum: 7,
        complexityMax: 5,
        lines: 2,
        codeAgeDays: 0,
        fixCommits: 3,
        fixRatio: 0.75,
      });
      expect(TIMELINE_WEEKS).toBe(26);
      expect(r.timeline).toHaveLength(26);
      expect(r.timeline[25].weekEnd).toBe(T);
      expect(r.timeline[0].weekStart).toBe(T - 26 * 7 * DAY);
      const counts = r.timeline.map((w) => w.commits);
      expect(counts[25]).toBe(1); // HEAD
      expect(counts[24]).toBe(1); // T - 10 days
      expect(counts[25 - 14]).toBe(1); // T - 100 days
      expect(counts.reduce((a, b) => a + b, 0)).toBe(3); // C1 (200 days ago) is outside the window
    });

    it('follows renames', async () => {
      await seedWithHistory(db);
      const r = getFileTimeline(db, COMMIT_A, 'src/new.js');
      expect(r).toMatchObject({ churnCommits: 3, fixCommits: 1, fixRatio: 1 / 3, codeAgeDays: 10 });
      expect(r.timeline.reduce((a, w) => a + w.commits, 0)).toBe(2); // rename (30 days) and C4 (10 days)
    });

    it('returns nulls without history, and null for a path not at HEAD', async () => {
      await seedWithoutHistory(db, SHALLOW_REASON);
      const r = getFileTimeline(db, COMMIT_A, 'src/app.js');
      expect(r).toMatchObject({
        historyAvailable: false, churnCommits: null, churnLines: null, codeAgeDays: null, fixCommits: null, fixRatio: null, timeline: null, complexitySum: 7,
      });
      expect(getFileTimeline(db, COMMIT_A, 'nope.js')).toBeNull();
      expect(getFileTimeline(db, COMMIT_B, 'src/app.js')).toBeNull();
    });
  });

  describe('getFileHistory', () => {
    it('returns the commit list newest first and contiguous monthly counts', async () => {
      await seedWithHistory(db);
      const r = getFileHistory(db, COMMIT_A, 'src/app.js');
      expect(r.historyAvailable).toBe(true);
      expect(r.commits.map((c) => c.sha)).toEqual([COMMIT_A, C4, C2, C1]);
      expect(r.commits[0]).toMatchObject({
        sha: COMMIT_A, subject: 'Revert "Speed up app"', authorName: 'Ada', committedAt: T, linesAdded: 2, linesDeleted: 2, path: 'src/app.js', isFix: true,
      });
      expect(r.commits[3]).toMatchObject({ authorName: 'Ada', linesAdded: 50, linesDeleted: 0, changeType: 'A', isFix: false });
      // T = 2023-11-14; C1 2023-04-28; C2 2023-08-06; C4 2023-11-04.
      expect(r.months).toEqual([
        { month: '2023-04', commits: 1 },
        { month: '2023-05', commits: 0 },
        { month: '2023-06', commits: 0 },
        { month: '2023-07', commits: 0 },
        { month: '2023-08', commits: 1 },
        { month: '2023-09', commits: 0 },
        { month: '2023-10', commits: 0 },
        { month: '2023-11', commits: 2 },
      ]);
    });

    it('follows renames: the old name\'s commits are listed with the path they had then', async () => {
      await seedWithHistory(db);
      const r = getFileHistory(db, COMMIT_A, 'src/new.js');
      expect(r.commits.map((c) => [c.sha, c.path, c.changeType])).toEqual([
        [C4, 'src/new.js', 'M'],
        [C3, 'src/new.js', 'R'],
        [C1, 'src/old.js', 'A'],
      ]);
      expect(r.commits[1].oldPath).toBe('src/old.js');
      expect(r.commits[1].authorName).toBe('Bob');
    });

    it('returns empty lists when history is unavailable or not analysed', async () => {
      expect(getFileHistory(db, COMMIT_A, 'src/app.js')).toEqual({ commitSha: COMMIT_A, path: 'src/app.js', historyAvailable: false, months: [], commits: [] });
      await seedWithoutHistory(db, SHALLOW_REASON);
      expect(getFileHistory(db, COMMIT_A, 'src/app.js')).toMatchObject({ historyAvailable: false, months: [], commits: [] });
    });
  });
});
