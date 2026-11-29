// Read-only report queries (OVHS-003, FR-029..FR-032): the Overview summary
// strip and health score with sub-scores, the key risks, the top hotspots
// (and the mini treemap from the same rows), the lightweight score + tone for
// the sidebar pill and Welcome rows, and the Hotspots ranking read from
// report_hotspot. Seeded through the real Transform and Load reporting stages.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getReportOverview,
  getReportRisks,
  getTopHotspots,
  getHealthScore,
  KNOWN_SUBSCORES,
  DEFAULT_TOP_HOTSPOTS,
} from '../../../../src/main/queries/reportQueries.js';
import { getHotspots } from '../../../../src/main/queries/historyQueries.js';
import { healthTone, riskLevel } from '../../../../src/shared/report/scoreTone.js';
import { WEIGHTS, WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';
import {
  makeTempDb,
  seedCommit,
  seedHistory,
  seedSymbol,
  seedBlame,
  seedMetrics,
  seedReport,
  fakeBlobSha,
  COMMIT_A,
  COMMIT_B,
} from './seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'src/c.js', lines: 3 },
  { path: 'README.md', lines: 4 },
];

const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

/** Commit, functions and history; blame unless `blame: false`. Metrics from the real Transform stage. */
async function seedRepo(db, { blame = true, report = true } = {}) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    analysedAt: T + 100,
    files: FILES,
    stages: { extract_history: { status: 'done' }, ...(report ? { load_reporting: { status: 'done' } } : {}) },
  });
  // app.js: complexity 1 + 26 = 27, worst function 26 (very high); b.js: 2; c.js: 0.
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
        { path: 'src/c.js', changeType: 'A', added: 3 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, author: 'Cy', subject: 'docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, author: 'Bob', subject: 'edit', files: [{ path: 'src/app.js', added: 4 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  if (blame) {
    // app.js: Ann 6 lines, Bob 4 (bus factor 1); b.js: Ann; README: Cy. c.js is never blamed.
    seedBlame(db, COMMIT_A, 'src/app.js', [
      { start: 1, count: 6, sha: H1 },
      { start: 7, count: 4, sha: H3 },
    ]);
    seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
    seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
  }
  await seedMetrics(db, COMMIT_A, { runId });
  if (report) await seedReport(db, COMMIT_A);
}

describe('reportQueries', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => t.cleanup());

  const snapshotRow = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);

  describe('getReportOverview', () => {
    it('returns the summary strip, health score, weights version, provisional flag and sub-scores', async () => {
      await seedRepo(db);
      const snap = snapshotRow();
      const o = getReportOverview(db, COMMIT_A);
      expect(o.commitSha).toBe(COMMIT_A);
      expect(o.available).toBe(true);
      expect(o.generatedAt).toBe(T + 100);
      expect(o.healthScore).toBe(snap.health_score);
      expect(o.weightsVersion).toBe(WEIGHTS_VERSION);
      expect(o.provisional).toBe(true);
      expect(o.tone).toEqual(healthTone(snap.health_score));

      const s = o.summary;
      expect(s.files).toBe(4);
      expect(s.loc).toBe(snap.loc);
      expect(s.commits).toBe(4);
      expect(s.contributors).toBe(3);
      expect(s.activeContributors).toBe(snap.active_author_count);
      expect(s.firstCommitAt).toBe(T - 200 * DAY);
      expect(s.headCommittedAt).toBe(T);
      expect(s.ageDays).toBe(200);
      // Languages: [{ language, loc, share }], largest first, shares summing to 1.
      const langs = JSON.parse(snap.languages);
      expect(s.languages.map((l) => l.language).sort()).toEqual(Object.keys(langs).sort());
      for (const l of s.languages) expect(l.loc).toBe(langs[l.language]);
      for (let i = 1; i < s.languages.length; i++) expect(s.languages[i - 1].loc).toBeGreaterThanOrEqual(s.languages[i].loc);
      const total = s.languages.reduce((n, l) => n + l.share, 0);
      expect(total).toBeCloseTo(1, 6);

      // Every known key, in order, analysed, with its stored score and weight.
      expect(o.subscores.map((x) => x.key)).toEqual(KNOWN_SUBSCORES.map((k) => k.key));
      const rows = db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A);
      for (const r of rows) {
        const x = o.subscores.find((y) => y.key === r.score_key);
        expect(x).toMatchObject({ status: 'analysed', score: r.score, weight: r.weight, detail: JSON.parse(r.detail) });
        expect(typeof x.label).toBe('string');
      }
    });

    it("lists known sub-score keys that have no row as 'not analysed', with null score and weight", async () => {
      await seedRepo(db, { blame: false });
      const o = getReportOverview(db, COMMIT_A);
      expect(o.available).toBe(true);
      const own = o.subscores.find((x) => x.key === 'ownership');
      expect(own).toMatchObject({ key: 'ownership', status: 'not_analysed', score: null, weight: null, detail: null });
      expect(o.subscores.find((x) => x.key === 'complexity').status).toBe('analysed');
      expect(o.subscores.map((x) => x.key)).toEqual(Object.keys(WEIGHTS));
    });

    it('returns nulls and not-analysed sub-scores when the load stage has not run, never an error', async () => {
      await seedRepo(db, { report: false });
      for (const sha of [COMMIT_A, COMMIT_B]) {
        const o = getReportOverview(db, sha);
        expect(o).toMatchObject({
          commitSha: sha,
          available: false,
          generatedAt: null,
          healthScore: null,
          weightsVersion: null,
          provisional: null,
          summary: null,
        });
        expect(o.subscores.every((x) => x.status === 'not_analysed' && x.score === null)).toBe(true);
        expect(o.subscores.map((x) => x.key)).toEqual(KNOWN_SUBSCORES.map((k) => k.key));
      }
    });

    it('works on an empty database', () => {
      expect(getReportOverview(db, COMMIT_A).available).toBe(false);
    });
  });

  describe('getReportRisks', () => {
    it('returns the ranked report_risk rows with their target for deep linking', async () => {
      await seedRepo(db);
      const r = getReportRisks(db, COMMIT_A);
      expect(r.commitSha).toBe(COMMIT_A);
      expect(r.risks.map((x) => [x.rank, x.category, x.severity, x.targetKind, x.targetRef])).toEqual([
        // Untested hotspots at rank 1 to 3 are critical (KRISK-003).
        [1, 'quality', 'critical', 'file', 'src/app.js'],
        [2, 'quality', 'critical', 'file', 'src/b.js'],
        [3, 'complexity', 'high', 'file', 'src/app.js'],
        [4, 'ownership', 'medium', 'file', 'src/b.js'],
        // No ownership risk for README.md: not a source file (KRISK-001).
        [5, 'ownership', 'low', 'file', 'src/app.js'],
      ]);
      for (const x of r.risks) {
        expect(x.title).toContain(x.targetRef);
        expect(x.detail).not.toBe('');
        expect(x.level).toBe(riskLevel(x.severity));
      }
    });

    it('honours a limit', async () => {
      await seedRepo(db);
      expect(getReportRisks(db, COMMIT_A, { limit: 2 }).risks.map((x) => x.rank)).toEqual([1, 2]);
    });

    it('returns an empty list when the load stage has not run', async () => {
      await seedRepo(db, { report: false });
      expect(getReportRisks(db, COMMIT_A)).toEqual({ commitSha: COMMIT_A, risks: [] });
      expect(getReportRisks(db, COMMIT_B)).toEqual({ commitSha: COMMIT_B, risks: [] });
    });
  });

  describe('getTopHotspots', () => {
    it('returns the first N report_hotspot rows with reason and top owner name', async () => {
      await seedRepo(db);
      const h = getTopHotspots(db, COMMIT_A, { limit: 2 });
      expect(h.commitSha).toBe(COMMIT_A);
      expect(h.total).toBe(2); // README.md (score 0) is not ranked (SCORE-006)
      expect(h.hotspots.map((x) => [x.rank, x.path, x.score, x.topOwnerName])).toEqual([
        [1, 'src/app.js', 81, 'Ann'],
        [2, 'src/b.js', 2, 'Ann'],
      ]);
      expect(h.hotspots[0]).toMatchObject({
        churnCommits: 3,
        complexitySum: 27,
        busFactor: 1,
        reason: 'Changed in 3 commits, complexity 27, 1 owner',
        modulePath: expect.any(String),
        loc: expect.any(Number),
      });
    });

    it(`defaults to ${DEFAULT_TOP_HOTSPOTS} rows`, async () => {
      await seedRepo(db);
      expect(DEFAULT_TOP_HOTSPOTS).toBeGreaterThan(0);
      expect(getTopHotspots(db, COMMIT_A).hotspots.length).toBe(Math.min(2, DEFAULT_TOP_HOTSPOTS));
    });

    it('serves the mini treemap from the same report_hotspot rows', async () => {
      await seedRepo(db);
      const h = getTopHotspots(db, COMMIT_A, { limit: 1 });
      expect(h.treemap.map((x) => x.path)).toEqual(['src/app.js', 'src/b.js']);
      for (const x of h.treemap) {
        expect(x).toMatchObject({ path: expect.any(String), modulePath: expect.any(String), loc: expect.any(Number), score: expect.any(Number) });
      }
      expect(getTopHotspots(db, COMMIT_A, { treemapLimit: 2 }).treemap).toHaveLength(2);
    });

    it('returns empty lists when the load stage has not run', async () => {
      await seedRepo(db, { report: false });
      expect(getTopHotspots(db, COMMIT_A)).toEqual({ commitSha: COMMIT_A, total: 0, hotspots: [], treemap: [] });
    });
  });

  describe('getHealthScore', () => {
    it('returns the score and tone for the analysed commit', async () => {
      await seedRepo(db);
      const snap = snapshotRow();
      expect(getHealthScore(db, COMMIT_A)).toEqual({
        commitSha: COMMIT_A,
        score: snap.health_score,
        ...healthTone(snap.health_score),
        weightsVersion: WEIGHTS_VERSION,
        provisional: true,
      });
    });

    it('without a commit, returns the most recently generated snapshot (Welcome rows of repos not open)', async () => {
      await seedRepo(db);
      expect(getHealthScore(db).commitSha).toBe(COMMIT_A);
      expect(getHealthScore(db, null).score).toBe(snapshotRow().health_score);
    });

    it('returns null when the load stage has not run', async () => {
      await seedRepo(db, { report: false });
      expect(getHealthScore(db, COMMIT_A)).toBeNull();
      expect(getHealthScore(db)).toBeNull();
    });
  });

  describe('healthTone / riskLevel', () => {
    it('maps the score to a tone and badge label', () => {
      expect(healthTone(85)).toEqual({ tone: 'green', label: 'GOOD' });
      expect(healthTone(80)).toEqual({ tone: 'green', label: 'GOOD' });
      expect(healthTone(72)).toEqual({ tone: 'yellow', label: 'FAIR' });
      expect(healthTone(60)).toEqual({ tone: 'yellow', label: 'FAIR' });
      expect(healthTone(40)).toEqual({ tone: 'red', label: 'POOR' });
      expect(healthTone(null)).toEqual({ tone: 'neutral', label: null });
    });

    it('maps report_risk severity onto the shared CRITICAL / WARNING / INFO system', () => {
      expect(riskLevel('critical')).toBe('critical');
      expect(riskLevel('high')).toBe('warning');
      expect(riskLevel('medium')).toBe('warning');
      expect(riskLevel('low')).toBe('info');
    });
  });

  describe('getHotspots reads its ranking from report_hotspot', () => {
    it('ranks churn × complexity in report_hotspot order, with the stored reason; score-0 and non-source files are left out (SCORE-006)', async () => {
      await seedRepo(db);
      // Swap the stored ranks of app.js and b.js: the query must follow the table, not recompute.
      db.prepare('UPDATE report_hotspot SET rank = 99 WHERE commit_sha = ? AND rank = 1').run(COMMIT_A);
      db.prepare('UPDATE report_hotspot SET rank = 1 WHERE commit_sha = ? AND rank = 2').run(COMMIT_A);
      db.prepare('UPDATE report_hotspot SET rank = 2 WHERE commit_sha = ? AND rank = 99').run(COMMIT_A);
      const h = getHotspots(db, COMMIT_A);
      expect(h.rankingSource).toBe('report_hotspot');
      expect(h.files.map((f) => [f.rank, f.path])).toEqual([
        [1, 'src/b.js'],
        [2, 'src/app.js'],
      ]);
      expect(h.files[1].reason).toBe('Changed in 3 commits, complexity 27, 1 owner');
      expect(h.files[1].metrics.churn_x_complexity).toBe(81);
    });

    it('still switches to metrics not stored in report_hotspot', async () => {
      await seedRepo(db);
      const cx = getHotspots(db, COMMIT_A, { metric: 'complexity' });
      expect(cx.metric).toBe('complexity');
      expect(cx.rankingSource).toBe('computed');
      // Source files only (SCORE-006): README.md is docs; src/c.js (complexity 0) stays for this metric.
      expect(cx.files.map((f) => f.path)).toEqual(['src/app.js', 'src/b.js', 'src/c.js']);
      const churn = getHotspots(db, COMMIT_A, { metric: 'churn' });
      expect(churn.files[0].path).toBe('src/app.js');
      expect(churn.files[0].metrics.churn).toBe(3);
      expect(churn.files.find((f) => f.path === 'src/app.js').reason).toBe('Changed in 3 commits, complexity 27, 1 owner');
      const age = getHotspots(db, COMMIT_A, { metric: 'code_age' });
      expect(age.files.map((f) => f.metrics.code_age).every((v) => v !== null)).toBe(true);
    });

    it('applies the limit to the report_hotspot ranking', async () => {
      await seedRepo(db);
      expect(getHotspots(db, COMMIT_A, { limit: 2 }).files.map((f) => f.path)).toEqual(['src/app.js', 'src/b.js']);
    });

    it('falls back to the computed ranking, with null reasons, when the load stage has not run', async () => {
      await seedRepo(db, { report: false });
      const h = getHotspots(db, COMMIT_A);
      expect(h.rankingSource).toBe('computed');
      // Score-0 files (README.md, src/c.js) are left out of churn × complexity (SCORE-006).
      expect(h.files.map((f) => f.path)).toEqual(['src/app.js', 'src/b.js']);
      expect(h.files.every((f) => f.reason === null)).toBe(true);
    });
  });
});
