// SCORE-006 (epic 50, FR-248): the stored hotspot ranking (report_hotspot)
// holds files of role source (fileRole, epic 48) with known churn and bus
// factor and a score above zero. Tests, docs and score-0 files are left out,
// so "Top 10 of N ranked files" counts only real hotspots. getHotspots
// defaults to source files (includeTests adds test files) and never returns a
// score-0 row for churn x complexity; the other metrics keep their own rule.
// The Overview's top hotspots and mini treemap, the untested-hotspot risks
// and the README badge read the stored ranking.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { HOTSPOT_PROVIDER } from '../../../src/worker/report/providers.js';
import { getHotspots } from '../../../src/main/queries/historyQueries.js';
import { getTopHotspots } from '../../../src/main/queries/reportQueries.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { getBadgeValues } from '../../../src/main/report/reportBadgesIpc.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, seedBlame, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'src/consts.js', lines: 3 },
  { path: 'tests/b.test.js', lines: 6 },
  { path: 'README.md', lines: 4 },
];

const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

function seedRepo(db) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  // app.js: complexity 27; b.js: 2; consts.js: no functions (complexity 0); the test: 4.
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'easy', fn: { decisionPoints: 0 } });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', startLine: 3, fn: { decisionPoints: 25 } });
  seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } });
  seedSymbol(db, { blobSha: blob('tests/b.test.js'), kind: 'function', name: 'check', fn: { decisionPoints: 3 } });
  const all = FILES.map((f) => ({ path: f.path, changeType: 'A', added: f.lines }));
  seedHistory(db, [
    { sha: H1, committedAt: T - 200 * DAY, author: 'Ann', subject: 'add', files: all },
    { sha: H2, parents: [H1], committedAt: T - 30 * DAY, author: 'Ann', subject: 'edit', files: all.map((f) => ({ ...f, changeType: 'M' })) },
    { sha: COMMIT_A, parents: [H2], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  for (const f of FILES) seedBlame(db, COMMIT_A, f.path, [{ start: 1, count: f.lines, sha: H1 }]);
}

describe('hotspot scope: source files with a non-zero score (SCORE-006)', () => {
  let t;
  let db;

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T });
  const fakeHistoryStage = { id: 'extract_history', label: 'Extract history', run: () => 0 };
  const runAll = () => runPipeline({ db, stages: [fakeHistoryStage, transformStage], startRun: startRun() });
  const runReport = () => runPipeline({ db, stages: [fakeHistoryStage, transformStage, loadReportingStage], startRun: startRun() });
  const stored = () => db.prepare('SELECT rank, path, score FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db);
  });

  afterEach(() => t.cleanup());

  describe('HOTSPOT_PROVIDER', () => {
    const file = (over) => ({
      path: 'src/x.js',
      language: 'javascript',
      churnCommits: 2,
      complexitySum: 3,
      busFactor: 1,
      topOwnerId: 1,
      isGenerated: false,
      ...over,
    });

    it('ranks source files with churn and bus factor known and score > 0 only', () => {
      const files = [
        file({ path: 'src/a.js' }),
        file({ path: 'src/zero.js', complexitySum: 0 }),
        file({ path: 'src/nochurn.js', churnCommits: null }),
        file({ path: 'src/noblame.js', busFactor: null }),
        file({ path: 'src/a.test.js' }),
        file({ path: 'tests/helper.js' }),
        file({ path: 'docs/guide.md', language: 'markdown' }),
        file({ path: 'dist/bundle.js', isGenerated: true }),
      ];
      expect(HOTSPOT_PROVIDER.rank({ files }).map((h) => h.path)).toEqual(['src/a.js']);
    });
  });

  describe('report_hotspot', () => {
    it('has no row with score 0 and no test or docs path', () => {
      expect(runReport().status).toBe('done');
      expect(stored()).toEqual([
        { rank: 1, path: 'src/app.js', score: 81 },
        { rank: 2, path: 'src/b.js', score: 4 },
      ]);
    });

    it('"Top 10 of N ranked files" uses the new N', () => {
      runReport();
      expect(getTopHotspots(db, COMMIT_A).total).toBe(2);
      const section = buildReportModel(db, COMMIT_A, { sections: ['hotspots'] }).sections.hotspots;
      expect(section.total).toBe(2);
    });

    it('the Overview top hotspots and mini treemap follow the stored ranking', () => {
      runReport();
      const top = getTopHotspots(db, COMMIT_A, { limit: 10, treemapLimit: 10 });
      expect(top.hotspots.map((h) => h.path)).toEqual(stored().map((r) => r.path));
      expect(top.treemap.map((h) => [h.path, h.score])).toEqual(stored().map((r) => [r.path, r.score]));
    });

    it('untested-hotspot risks and the hotspots badge still work', () => {
      runReport();
      const risk = db
        .prepare("SELECT severity, target_ref FROM report_risk WHERE commit_sha = ? AND title LIKE 'Untested hotspot:%'")
        .all(COMMIT_A);
      expect(risk).toEqual([{ severity: 'critical', target_ref: 'src/app.js' }]);
      expect(getBadgeValues(db, COMMIT_A).criticalHotspots).toBeGreaterThanOrEqual(1);
    });
  });

  describe('getHotspots', () => {
    const paths = (r) => r.files.map((f) => f.path);

    it('defaults to source files and leaves out score-0 rows for churn x complexity (stored ranking)', () => {
      runReport();
      const r = getHotspots(db, COMMIT_A);
      expect(r.rankingSource).toBe('report_hotspot');
      expect(paths(r)).toEqual(['src/app.js', 'src/b.js']);
      for (const f of r.files) expect(f.metrics.churn_x_complexity).toBeGreaterThan(0);
    });

    it('leaves out score-0 rows for churn x complexity when computed (no report)', () => {
      runAll();
      const r = getHotspots(db, COMMIT_A);
      expect(r.rankingSource).toBe('computed');
      expect(paths(r)).toEqual(['src/app.js', 'src/b.js']);
    });

    it('includeTests adds test files after the stored ranking, still without score 0', () => {
      runReport();
      const r = getHotspots(db, COMMIT_A, { includeTests: true });
      expect(paths(r)).toEqual(['src/app.js', 'src/b.js', 'tests/b.test.js']);
      expect(r.files.map((f) => f.rank)).toEqual([1, 2, 3]);
      expect(r.includeTests).toBe(true);
      expect(getHotspots(db, COMMIT_A).includeTests).toBe(false);
    });

    it('other metrics keep their own rule (score-0 files stay) but default to source files', () => {
      runReport();
      expect(paths(getHotspots(db, COMMIT_A, { metric: 'churn' })).sort()).toEqual(['src/app.js', 'src/b.js', 'src/consts.js']);
      expect(paths(getHotspots(db, COMMIT_A, { metric: 'ownership' })).sort()).toEqual(['src/app.js', 'src/b.js', 'src/consts.js']);
      expect(paths(getHotspots(db, COMMIT_A, { metric: 'churn', includeTests: true })).sort()).toEqual([
        'src/app.js',
        'src/b.js',
        'src/consts.js',
        'tests/b.test.js',
      ]);
    });
  });
});
