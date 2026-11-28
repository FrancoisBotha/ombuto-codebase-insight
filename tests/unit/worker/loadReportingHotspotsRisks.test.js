// OVHS-002: the Load reporting stage writes report_hotspot (the Epic 3
// churn x complexity ranking, shared rather than copied, with a computed
// reason) and report_risk rows from the complexity and ownership risk
// providers, ranked by severity, then score, then path, and capped.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting, RISK_LIMIT } from '../../../src/worker/stages/loadReporting.js';
import { HOTSPOT_PROVIDER, RISK_PROVIDERS, SUBSCORE_PROVIDERS } from '../../../src/worker/report/providers.js';
import { churnComplexityScore, compareRankValues, hotspotReason } from '../../../src/shared/history/hotspotMetrics.js';
import { getHotspots } from '../../../src/main/queries/historyQueries.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, seedBlame, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'README.md', lines: 4 },
  { path: 'assets/logo.png', binary: true, bytes: 10 },
];

const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

function seedRepo(db) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  // app.js: complexity 1 + 26 = 27, worst function 26 (very high); b.js: 2.
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'easy', fn: { decisionPoints: 0 } });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', startLine: 3, fn: { decisionPoints: 25 } });
  seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } });
  seedHistory(db, [
    {
      sha: H1,
      committedAt: T - 200 * DAY,
      author: 'Ann',
      subject: 'add',
      files: [
        { path: 'src/app.js', changeType: 'A', added: 10 },
        { path: 'src/b.js', changeType: 'A', added: 5 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, author: 'Cy', subject: 'docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, author: 'Bob', subject: 'edit', files: [{ path: 'src/app.js', added: 4 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  // app.js: Ann 6 lines, Bob 4 (bus factor 1, share 0.6); b.js: Ann; README: Cy.
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
}

describe('load_reporting: report_hotspot and report_risk (OVHS-002)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db);
  });

  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  const runAll = (historyResult = 0) =>
    runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage, loadReportingStage], startRun: startRun() });
  const runLoadOnly = (fn = runLoadReporting) => db.transaction(() => fn({ db, commitSha: COMMIT_A }))();

  const hotspots = () => db.prepare('SELECT * FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
  const risks = () => db.prepare('SELECT * FROM report_risk WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
  const authorId = (name) => db.prepare('SELECT id FROM raw_author WHERE name = ?').get(name).id;

  describe('hotspots', () => {
    it('writes report_hotspot rows ranked by the churn x complexity score', () => {
      expect(runAll().status).toBe('done');
      const rows = hotspots();
      expect(rows.map(({ rank, path, score, churn_commits, complexity_sum, bus_factor, top_owner_id }) => ({
        rank,
        path,
        score,
        churn_commits,
        complexity_sum,
        bus_factor,
        top_owner_id,
      }))).toEqual([
        { rank: 1, path: 'src/app.js', score: 81, churn_commits: 3, complexity_sum: 27, bus_factor: 1, top_owner_id: authorId('Ann') },
        { rank: 2, path: 'src/b.js', score: 2, churn_commits: 1, complexity_sum: 2, bus_factor: 1, top_owner_id: authorId('Ann') },
        { rank: 3, path: 'README.md', score: 0, churn_commits: 2, complexity_sum: 0, bus_factor: 1, top_owner_id: authorId('Cy') },
      ]);
    });

    it('ranks exactly as the interim Epic 3 Hotspots query does', () => {
      runAll();
      const interim = getHotspots(db, COMMIT_A).files.map((f) => ({ path: f.path, score: f.metrics.churn_x_complexity }));
      expect(hotspots().map((r) => ({ path: r.path, score: r.score }))).toEqual(interim);
    });

    it('shares the scoring and ordering code with the interim ranking', () => {
      expect(typeof HOTSPOT_PROVIDER.rank).toBe('function');
      expect(churnComplexityScore({ churnCommits: 3, complexitySum: 27 })).toBe(81);
      // highest first, nulls last, ties by path
      const values = [
        { path: 'b', v: 2 },
        { path: 'a', v: 2 },
        { path: 'c', v: null },
        { path: 'd', v: 5 },
      ];
      values.sort((x, y) => compareRankValues(x.v, y.v, x.path, y.path));
      expect(values.map((x) => x.path)).toEqual(['d', 'a', 'b', 'c']);
    });

    it('gives each hotspot a non-empty computed reason', () => {
      runAll();
      const rows = hotspots();
      expect(rows[0].reason).toBe('Changed in 3 commits, complexity 27, 1 owner');
      for (const r of rows) expect(r.reason).toMatch(/^Changed in \d+ commits?, complexity \d+, \d+ owners?$/);
      expect(hotspotReason({ churnCommits: 1, complexitySum: 310, busFactor: 2 })).toBe('Changed in 1 commit, complexity 310, 2 owners');
    });

    it('writes no hotspots when history is unavailable', () => {
      expect(runAll({ skipped: 'shallow clone' }).status).toBe('done');
      expect(hotspots()).toEqual([]);
    });
  });

  describe('risks', () => {
    it('registers a complexity and an ownership risk provider', () => {
      expect(RISK_PROVIDERS.map((p) => p.id)).toEqual(expect.arrayContaining(['complexity', 'ownership']));
    });

    it('writes complexity, ownership and (CQUAL-006) untested-hotspot risks with valid severities, file targets and computed text', () => {
      runAll();
      const rows = risks();
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(['complexity', 'ownership', 'quality']).toContain(r.category);
        expect(['low', 'medium', 'high', 'critical']).toContain(r.severity);
        expect(r.title).not.toBe('');
        expect(r.detail).not.toBe('');
        expect(r.target_kind).toBe('file');
        expect(r.title).toContain(r.target_ref);
      }
      const complexity = rows.filter((r) => r.category === 'complexity');
      expect(complexity.map((r) => r.target_ref)).toEqual(['src/app.js']);
      expect(complexity[0].severity).toBe('high');
      expect(complexity[0].detail).toContain('26');
      const ownership = rows.filter((r) => r.category === 'ownership');
      // README.md is single-owner too, but not a source file (KRISK-001).
      expect(ownership.map((r) => r.target_ref).sort()).toEqual(['src/app.js', 'src/b.js']);
      expect(ownership.find((r) => r.target_ref === 'src/b.js').detail).toContain('Ann');
    });

    it('ranks risks by severity, then score, then path', () => {
      runAll();
      expect(risks().map((r) => [r.rank, r.category, r.severity, r.target_ref])).toEqual([
        // Untested hotspots at rank 1 to 3 are critical (KRISK-003).
        [1, 'quality', 'critical', 'src/app.js'],
        [2, 'quality', 'critical', 'src/b.js'],
        [3, 'complexity', 'high', 'src/app.js'],
        [4, 'ownership', 'medium', 'src/b.js'],
        [5, 'ownership', 'low', 'src/app.js'],
      ]);
    });

    it('orders ties by path and caps the list at RISK_LIMIT', () => {
      runAll();
      const many = {
        id: 'many',
        collect: () =>
          Array.from({ length: 30 }, (_, i) => ({
            category: 'complexity',
            severity: i % 2 === 0 ? 'low' : 'critical',
            score: i % 3,
            title: `t${i}`,
            detail: 'd',
            targetKind: 'file',
            targetRef: `f${String(29 - i).padStart(2, '0')}`,
          })),
      };
      runLoadOnly((ctx) => runLoadReporting(ctx, { subscoreProviders: SUBSCORE_PROVIDERS, riskProviders: [many] }));
      const rows = risks();
      expect(RISK_LIMIT).toBeGreaterThan(0);
      expect(RISK_LIMIT).toBeLessThanOrEqual(20);
      expect(rows).toHaveLength(Math.min(RISK_LIMIT, 30));
      const sev = { critical: 0, high: 1, medium: 2, low: 3 };
      const all = many.collect().sort(
        (a, b) => sev[a.severity] - sev[b.severity] || b.score - a.score || (a.targetRef < b.targetRef ? -1 : 1),
      );
      expect(rows.map((r) => r.target_ref)).toEqual(all.slice(0, RISK_LIMIT).map((r) => r.targetRef));
    });

    it('produces no ownership risks and no errors for files without history', () => {
      expect(runAll({ skipped: 'shallow clone' }).status).toBe('done');
      const rows = risks();
      expect(rows.filter((r) => r.category === 'ownership')).toEqual([]);
      expect(rows.filter((r) => r.category === 'complexity').map((r) => r.target_ref)).toEqual(['src/app.js']);
    });

    it('produces no ownership risk for a file without blame', () => {
      db.prepare("DELETE FROM raw_blame_range WHERE path = 'README.md'").run();
      expect(runAll().status).toBe('done');
      expect(risks().filter((r) => r.category === 'ownership').map((r) => r.target_ref).sort()).toEqual(['src/app.js', 'src/b.js']);
    });

    it('produces no ownership risks and no errors when nothing was blamed', () => {
      db.prepare('DELETE FROM raw_blame_range').run();
      expect(runAll().status).toBe('done');
      expect(risks().filter((r) => r.category === 'ownership')).toEqual([]);
    });
  });

  it('re-running only the load stage gives identical report_hotspot and report_risk rows', () => {
    runAll();
    const rows = () => ({ hotspot: hotspots(), risk: risks() });
    const first = rows();
    expect(first.hotspot.length).toBeGreaterThan(0);
    expect(first.risk.length).toBeGreaterThan(0);
    runLoadOnly();
    expect(rows()).toEqual(first);
    runLoadOnly();
    expect(rows()).toEqual(first);
  });
});
