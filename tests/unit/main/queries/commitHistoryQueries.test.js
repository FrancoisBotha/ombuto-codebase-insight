// Read-only Commit History queries (OWNHI-004, FR-027): the stat strip, the
// 26-week heatmap, the reverts and review-concentration cards, the paginated
// commit list (full graph or first-parent) and the commit detail. Seeded with
// a history that has two merges (one a GitHub PR merge), a squash-merged PR
// subject, a revert, a large change and a commit not reachable from HEAD that
// must never count. Hotspots come from the real Transform stage's metric_file.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getCommitStats,
  getCommitHeatmap,
  getCommitInsights,
  getCommitList,
  getCommitDetail,
  STATS_WINDOW_DAYS,
  HEATMAP_WEEKS,
  COMMIT_PAGE_SIZE,
} from '../../../../src/main/queries/commitHistoryQueries.js';
import { LARGE_CHANGE_LINES } from '../../../../src/shared/history/commitNotes.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, seedHistory, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const at = (iso) => Date.parse(iso) / 1000;
const T = at('2023-11-14T12:00:00Z'); // HEAD (COMMIT_A), a Tuesday

const MG2 = '2'.repeat(40);
const F2 = '3'.repeat(40);
const M2 = '4'.repeat(40);
const MG1 = '5'.repeat(40);
const F1 = '6'.repeat(40);
const M1 = '7'.repeat(40);
const OLD = '8'.repeat(40);
const R0 = '9'.repeat(40);
const UNREACHABLE = 'e'.repeat(40);

const FILES = [
  { path: 'README.md', content: '# Title\n' },
  { path: 'src/app.js', content: 'function a() {}\nfunction b() {}\n' },
  { path: 'src/feature.js', content: 'function f() {}\n' },
  { path: 'src/util.js', content: 'const x = 1;\n' },
];

// Newest first: A ← MG2 (M2 + F2) ← M2 ← MG1 (M1 + F1) ← M1/F1 ← OLD ← R0.
const HISTORY = [
  {
    sha: COMMIT_A, parents: [MG2], author: 'Ada', committedAt: T, subject: 'Revert "Tweak app"',
    body: `This reverts commit ${M1}.`,
    files: [{ path: 'src/app.js', added: 5, deleted: 10 }],
  },
  {
    sha: MG2, parents: [M2, F2], author: 'Bob', committer: 'Cy', committedAt: at('2023-11-13T10:00:00Z'),
    subject: 'Merge pull request #12 from bob/feature', body: 'Feature work',
  },
  {
    sha: F2, parents: [F1], author: 'Bob', committedAt: at('2023-11-11T12:00:00Z'), subject: 'Feature part 2', // Saturday
    files: [{ path: 'src/feature.js', added: 20, deleted: 5 }],
  },
  {
    sha: M2, parents: [MG1], author: 'Ada', committedAt: at('2023-11-09T12:00:00Z'), authoredAt: at('2023-11-09T23:00:00Z'),
    subject: 'Big refactor (#45)',
    files: [
      { path: 'src/app.js', added: 400, deleted: 200 },
      { path: 'src/util.js', added: 10, deleted: 0 },
    ],
  },
  {
    sha: MG1, parents: [M1, F1], author: 'Ada', committer: 'Cy', committedAt: at('2023-11-08T09:00:00Z'), subject: "Merge branch 'feature'",
  },
  {
    sha: F1, parents: [OLD], author: 'Bob', committedAt: at('2023-11-07T14:00:00Z'), subject: 'Add feature',
    files: [{ path: 'src/feature.js', changeType: 'A', added: 30, deleted: 0 }],
  },
  {
    sha: M1, parents: [OLD], author: 'Ada', committedAt: at('2023-11-06T15:00:00Z'), subject: 'Tweak app',
    files: [{ path: 'src/app.js', added: 10, deleted: 5 }],
  },
  {
    sha: OLD, parents: [R0], author: 'Dee', committedAt: at('2023-06-01T12:00:00Z'), subject: 'Old work',
    files: [{ path: 'src/util.js', added: 1, deleted: 1 }],
  },
  {
    sha: R0, parents: [], author: 'Ada', committedAt: at('2023-01-02T12:00:00Z'), subject: 'Initial commit',
    files: [
      { path: 'src/app.js', changeType: 'A', added: 100, deleted: 0 },
      { path: 'src/util.js', changeType: 'A', added: 50, deleted: 0 },
      { path: 'README.md', changeType: 'A', added: 1, deleted: 0 },
    ],
  },
  {
    sha: UNREACHABLE, parents: [M2], author: 'Eve', committer: 'Eve', committedAt: at('2023-11-12T12:00:00Z'), subject: 'Revert "x" (#99)',
    files: [{ path: 'src/app.js', added: 1000, deleted: 1000 }],
  },
];

async function seedWithHistory(db) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'done' } } });
  seedHistory(db, HISTORY);
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'a', startLine: 1, endLine: 1, fn: { decisionPoints: 4 } });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'b', startLine: 2, endLine: 2, fn: { decisionPoints: 1 } });
  seedSymbol(db, { blobSha: blob('src/feature.js'), kind: 'function', name: 'f', startLine: 1, endLine: 1, fn: { decisionPoints: 2 } });
  await seedMetrics(db, COMMIT_A, { runId });
}

async function seedWithoutHistory(db) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'skipped', error: 'shallow' } } });
  await seedMetrics(db, COMMIT_A, { runId });
}

describe('commitHistoryQueries', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  describe('getCommitStats', () => {
    it('computes the stat strip over the 90 days before HEAD, reachable commits only', async () => {
      await seedWithHistory(db);
      const s = getCommitStats(db, COMMIT_A);
      expect(STATS_WINDOW_DAYS).toBe(90);
      expect(s).toMatchObject({
        commitSha: COMMIT_A,
        historyAvailable: true,
        headCommittedAt: T,
        windowDays: 90,
        commits: 7,
        commitsPrior: 1, // OLD, in the 90 days before the window
        activeAuthors: 2, // Ada and Bob; Cy only committed merges
        totalAuthors: 3, // + Dee
        mergedPrs: { count: 3, merges: 2, prSubjects: 1, estimate: true },
        reverts: 1,
        offHours: { commits: 2, share: 2 / 7 }, // F2 on a Saturday, M2 authored at 23:00
      });
      // Avg size over the 5 non-merge commits: (5+20+410+30+10)/5 added, (10+5+200+0+5)/5 deleted.
      expect(s.avgSize).toEqual({ commits: 5, added: 95, deleted: 44, lines: 139 });
    });

    it('evaluates off-hours in the given time zone (Date#getTimezoneOffset minutes)', async () => {
      await seedWithHistory(db);
      // UTC-3: M2 was authored at 20:00 local; only F2 (Saturday) stays off-hours.
      expect(getCommitStats(db, COMMIT_A, { tzOffsetMinutes: 180 }).offHours).toEqual({ commits: 1, share: 1 / 7 });
    });

    it('returns nulls without history', async () => {
      await seedWithoutHistory(db);
      expect(getCommitStats(db, COMMIT_A)).toMatchObject({
        historyAvailable: false,
        commits: null,
        activeAuthors: null,
        mergedPrs: null,
        reverts: null,
        avgSize: null,
        offHours: null,
      });
    });
  });

  describe('getCommitHeatmap', () => {
    it('returns 26 Monday-first weeks of daily commit counts ending on HEAD’s day', async () => {
      await seedWithHistory(db);
      const h = getCommitHeatmap(db, COMMIT_A);
      expect(HEATMAP_WEEKS).toBe(26);
      expect(h.historyAvailable).toBe(true);
      expect(h.weeks).toHaveLength(26);
      for (const w of h.weeks) expect(w.days).toHaveLength(7);
      expect(h.startDate).toBe('2023-05-22');
      expect(h.endDate).toBe('2023-11-14');
      const last = h.weeks[25];
      expect(last.weekStart).toBe('2023-11-13');
      expect(last.days.map((d) => d.commits)).toEqual([1, 1, null, null, null, null, null]); // after HEAD: null
      expect(h.weeks[24].days.map((d) => [d.date, d.commits])).toEqual([
        ['2023-11-06', 1],
        ['2023-11-07', 1],
        ['2023-11-08', 1],
        ['2023-11-09', 1],
        ['2023-11-10', 0],
        ['2023-11-11', 1],
        ['2023-11-12', 0], // the unreachable commit is not counted
      ]);
      expect(h.total).toBe(8); // 7 in the last fortnight + OLD on 2023-06-01
      expect(h.max).toBe(1);
      const june1 = h.weeks.flatMap((w) => w.days).find((d) => d.date === '2023-06-01');
      expect(june1.commits).toBe(1);
    });

    it('returns an empty grid without history', async () => {
      await seedWithoutHistory(db);
      expect(getCommitHeatmap(db, COMMIT_A)).toMatchObject({ historyAvailable: false, weeks: [], total: 0, max: 0 });
    });
  });

  describe('getCommitInsights', () => {
    it('summarises reverts and the share of merges by the top committer', async () => {
      await seedWithHistory(db);
      const i = getCommitInsights(db, COMMIT_A);
      expect(i.historyAvailable).toBe(true);
      expect(i.reverts).toMatchObject({ count: 1, windowDays: 90, topFile: { path: 'src/app.js', reverts: 1 } });
      expect(i.reverts.commits).toEqual([
        { sha: COMMIT_A, subject: 'Revert "Tweak app"', authorName: 'Ada', committedAt: T, revertedSha: M1 },
      ]);
      // Merged PRs: MG2 and MG1 committed by Cy, M2 (squash, "(#45)") by Ada.
      expect(i.reviewConcentration.merges).toBe(3);
      expect(i.reviewConcentration.top).toEqual([{ name: 'Cy', merges: 2, share: 2 / 3 }]);
      expect(i.reviewConcentration.topShare).toBeCloseTo(2 / 3);
      expect(i.reviewConcentration.committers).toEqual([
        { name: 'Cy', merges: 2, share: 2 / 3 },
        { name: 'Ada', merges: 1, share: 1 / 3 },
      ]);
    });

    it('lists every committer tied for the top', async () => {
      seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'done' } } });
      seedHistory(db, [
        { sha: COMMIT_A, parents: [MG2, F2], author: 'Ada', committer: 'Zed', committedAt: T, subject: 'Merge pull request #2' },
        { sha: MG2, parents: [M1, F1], author: 'Ada', committer: 'Cy', committedAt: T - 100, subject: 'Merge pull request #1' },
        { sha: F2, parents: [M1], committedAt: T - 50, subject: 'b' },
        { sha: F1, parents: [M1], committedAt: T - 150, subject: 'a' },
        { sha: M1, parents: [], committedAt: T - 200, subject: 'root' },
      ]);
      const rc = getCommitInsights(db, COMMIT_A).reviewConcentration;
      expect(rc.merges).toBe(2);
      expect(rc.top.map((x) => x.name).sort()).toEqual(['Cy', 'Zed']);
      expect(rc.topShare).toBe(1);
      expect(getCommitInsights(db, COMMIT_A).reverts).toMatchObject({ count: 0, commits: [], topFile: null });
    });

    it('returns null cards without history', async () => {
      await seedWithoutHistory(db);
      expect(getCommitInsights(db, COMMIT_A)).toMatchObject({ historyAvailable: false, reverts: null, reviewConcentration: null });
    });
  });

  describe('getCommitList', () => {
    it('lists reachable commits newest first in topological order with parents, author and +/- lines', async () => {
      await seedWithHistory(db);
      const l = getCommitList(db, COMMIT_A);
      expect(l).toMatchObject({ historyAvailable: true, firstParent: false, offset: 0, limit: COMMIT_PAGE_SIZE, total: 9 });
      expect(l.commits.map((c) => c.sha)).toEqual([COMMIT_A, MG2, F2, M2, MG1, F1, M1, OLD, R0]);
      expect(l.commits[0]).toEqual({
        sha: COMMIT_A,
        parentShas: [MG2],
        subject: 'Revert "Tweak app"',
        authorName: 'Ada',
        authorEmail: 'ada@example.com',
        authorKind: 'human',
        identityName: 'Ada',
        authoredAt: T,
        committedAt: T,
        linesAdded: 5,
        linesDeleted: 10,
        filesChanged: 1,
        isMerge: false,
        isRevert: true,
      });
      expect(l.commits[1]).toMatchObject({ sha: MG2, parentShas: [M2, F2], authorName: 'Bob', isMerge: true, linesAdded: 0, linesDeleted: 0 });
      expect(l.commits.some((c) => c.sha === UNREACHABLE)).toBe(false);
    });

    it('paginates with offset and limit', async () => {
      await seedWithHistory(db);
      const p = getCommitList(db, COMMIT_A, { offset: 1, limit: 2 });
      expect(p).toMatchObject({ offset: 1, limit: 2, total: 9, hasMore: true });
      expect(p.commits.map((c) => c.sha)).toEqual([MG2, F2]);
      const end = getCommitList(db, COMMIT_A, { offset: 8, limit: 5 });
      expect(end.commits.map((c) => c.sha)).toEqual([R0]);
      expect(end.hasMore).toBe(false);
      expect(getCommitList(db, COMMIT_A, { offset: 50 }).commits).toEqual([]);
    });

    it('follows first parents only when asked', async () => {
      await seedWithHistory(db);
      const l = getCommitList(db, COMMIT_A, { firstParent: true });
      expect(l.firstParent).toBe(true);
      expect(l.total).toBe(7);
      expect(l.commits.map((c) => c.sha)).toEqual([COMMIT_A, MG2, M2, MG1, M1, OLD, R0]);
      expect(l.commits[1].parentShas).toEqual([M2, F2]); // parents kept; the layout decides what to draw
    });

    it('returns an empty page without history', async () => {
      await seedWithoutHistory(db);
      expect(getCommitList(db, COMMIT_A)).toMatchObject({ historyAvailable: false, total: 0, commits: [] });
    });
  });

  describe('getCommitDetail', () => {
    it('returns the full message, author, +/-, auto-notes and changed files with hotspot flags', async () => {
      await seedWithHistory(db);
      const d = getCommitDetail(db, COMMIT_A, M2);
      expect(d).toMatchObject({
        sha: M2,
        parentShas: [MG1],
        subject: 'Big refactor (#45)',
        message: 'Big refactor (#45)',
        authorName: 'Ada',
        authorEmail: 'ada@example.com',
        committerName: 'Ada',
        authoredAt: at('2023-11-09T23:00:00Z'),
        linesAdded: 410,
        linesDeleted: 200,
        isMerge: false,
        isRevert: false,
      });
      expect(d.notes).toEqual([
        { kind: 'large_change', lines: 610, threshold: LARGE_CHANGE_LINES },
        { kind: 'hotspot_touched', paths: ['src/app.js'] },
        { kind: 'hotspot_untested', paths: ['src/app.js'] }, // no test maps to src/app.js (has_test = 0)
      ]);
      expect(d.files).toEqual([
        { path: 'src/app.js', oldPath: null, changeType: 'M', linesAdded: 400, linesDeleted: 200, isHotspot: true },
        { path: 'src/util.js', oldPath: null, changeType: 'M', linesAdded: 10, linesDeleted: 0, isHotspot: false },
      ]);
    });

    it('notes a revert with the reverted commit, and joins subject and body into the full message', async () => {
      await seedWithHistory(db);
      const d = getCommitDetail(db, COMMIT_A, COMMIT_A);
      expect(d.message).toBe(`Revert "Tweak app"\n\nThis reverts commit ${M1}.`);
      expect(d.notes).toEqual([
        { kind: 'revert', revertedSha: M1 },
        { kind: 'hotspot_touched', paths: ['src/app.js'] },
        { kind: 'hotspot_untested', paths: ['src/app.js'] },
      ]);
      expect(d.files[0]).toMatchObject({ path: 'src/app.js', isHotspot: true });
    });

    it('adds the "hotspot touched without tests" note only for hotspots with has_test = 0 (CQUAL-007)', async () => {
      await seedWithHistory(db);
      expect(db.prepare('SELECT has_test FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, 'src/app.js').has_test).toBe(0);
      db.prepare('UPDATE metric_file SET has_test = 1 WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'src/app.js');
      expect(getCommitDetail(db, COMMIT_A, M2).notes.map((n) => n.kind)).toEqual(['large_change', 'hotspot_touched']);
      // Unknown (NULL: not analysed) is not "without tests" either.
      db.prepare('UPDATE metric_file SET has_test = NULL WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'src/app.js');
      expect(getCommitDetail(db, COMMIT_A, M2).notes.map((n) => n.kind)).toEqual(['large_change', 'hotspot_touched']);
    });

    it('returns a merge with its committer and no notes', async () => {
      await seedWithHistory(db);
      const d = getCommitDetail(db, COMMIT_A, MG2);
      expect(d).toMatchObject({ isMerge: true, authorName: 'Bob', committerName: 'Cy', message: 'Merge pull request #12 from bob/feature\n\nFeature work' });
      expect(d.notes).toEqual([]);
      expect(d.files).toEqual([]);
    });

    it('returns null for unknown or unreachable commits, and without history', async () => {
      await seedWithHistory(db);
      expect(getCommitDetail(db, COMMIT_A, 'f'.repeat(40))).toBeNull();
      expect(getCommitDetail(db, COMMIT_A, UNREACHABLE)).toBeNull();
      expect(() => getCommitDetail(db, COMMIT_A, 42)).toThrow(TypeError);
    });

    it('returns null without history', async () => {
      await seedWithoutHistory(db);
      expect(getCommitDetail(db, COMMIT_A, COMMIT_A)).toBeNull();
    });
  });
});
