// TREND-007 (epic 14 FR-092): the queries behind the Hotspots and Commit
// History period selects. history:status reports the analysed window
// (raw_snapshot.history_since) and HEAD's commit time; Hotspots and the commit
// list take a `since` and count only commits from then on.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getHistoryStatus, getHotspots } from '../../../../src/main/queries/historyQueries.js';
import { getCommitList } from '../../../../src/main/queries/commitHistoryQueries.js';
import { makeTempDb, seedCommit, seedHistory, seedMetrics, COMMIT_A } from './seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);
const C3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', content: 'function a() {}\n' },
  { path: 'src/util.js', content: 'function b() {}\n' },
];

const HISTORY = [
  {
    sha: C1, parents: [], author: 'Ada', committedAt: T - 300 * DAY, subject: 'Initial commit',
    files: [
      { path: 'src/app.js', changeType: 'A', added: 10, deleted: 0 },
      { path: 'src/util.js', changeType: 'A', added: 5, deleted: 0 },
    ],
  },
  {
    sha: C2, parents: [C1], author: 'Bob', committedAt: T - 200 * DAY, subject: 'fix: util crash',
    files: [{ path: 'src/util.js', added: 4, deleted: 4 }],
  },
  {
    sha: C3, parents: [C2], author: 'Ada', committedAt: T - 20 * DAY, subject: 'fix: app bug',
    files: [{ path: 'src/app.js', added: 2, deleted: 1 }],
  },
  {
    sha: COMMIT_A, parents: [C3], author: 'Ada', committedAt: T, subject: 'Tidy app',
    files: [{ path: 'src/app.js', added: 1, deleted: 1 }],
  },
];

async function seed(db, { historySince = null } = {}) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, committedAt: T, files: FILES, stages: { extract_history: { status: 'done' } } });
  seedHistory(db, HISTORY);
  db.prepare('UPDATE raw_snapshot SET history_since = ? WHERE commit_sha = ?').run(historySince, COMMIT_A);
  await seedMetrics(db, COMMIT_A, { runId });
}

describe('history window queries (TREND-007)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  it('history status reports the window start (null = full history) and HEAD’s commit time', async () => {
    await seed(db);
    expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: true, historySince: null, headCommittedAt: T });
    db.prepare('UPDATE raw_snapshot SET history_since = ? WHERE commit_sha = ?').run(T - 100 * DAY, COMMIT_A);
    expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ historySince: T - 100 * DAY, headCommittedAt: T });
  });

  it('history status has null window fields for a commit with no snapshot', () => {
    expect(getHistoryStatus(db, COMMIT_A)).toMatchObject({ available: false, historySince: null, headCommittedAt: null });
  });

  it('Hotspots counts churn, churn lines and fix commits from `since` onwards', async () => {
    await seed(db);
    const all = getHotspots(db, COMMIT_A, { metric: 'churn' });
    const byPath = (r) => Object.fromEntries(r.files.map((f) => [f.path, f]));
    expect(all.since).toBeNull();
    expect(byPath(all)['src/app.js'].churnCommits).toBe(3);
    expect(byPath(all)['src/util.js'].churnCommits).toBe(2);

    const recent = getHotspots(db, COMMIT_A, { metric: 'churn', since: T - 30 * DAY });
    const f = byPath(recent);
    expect(recent.since).toBe(T - 30 * DAY);
    expect(recent.rankingSource).toBe('computed');
    expect(f['src/app.js'].churnCommits).toBe(2);
    expect(f['src/app.js'].churnLines).toBe(5);
    expect(f['src/app.js'].fixCommits).toBe(1);
    expect(f['src/util.js'].churnCommits).toBe(0);
    expect(f['src/util.js'].fixCommits).toBe(0);
    expect(recent.files[0].path).toBe('src/app.js');
  });

  it('Hotspots ignores a since that is not a finite number', async () => {
    await seed(db);
    const r = getHotspots(db, COMMIT_A, { metric: 'churn', since: 'yesterday' });
    expect(r.since).toBeNull();
    expect(r.files.find((x) => x.path === 'src/app.js').churnCommits).toBe(3);
  });

  it('the commit list keeps only commits from `since` onwards', async () => {
    await seed(db);
    expect(getCommitList(db, COMMIT_A).total).toBe(4);
    const page = getCommitList(db, COMMIT_A, { since: T - 30 * DAY });
    expect(page.since).toBe(T - 30 * DAY);
    expect(page.total).toBe(2);
    expect(page.commits.map((c) => c.sha)).toEqual([COMMIT_A, C3]);
    expect(getCommitList(db, COMMIT_A, { since: T - 30 * DAY, firstParent: true }).total).toBe(2);
  });
});
