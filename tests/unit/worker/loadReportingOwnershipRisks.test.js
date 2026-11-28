// OVHS-006 (epic 5, FR-150): the per-repo "single-owner risks" setting in the
// report stage. 'auto' (the default) counts single-owner (bus factor 1) files
// as risks only when the analysed history has more than one author; true /
// false override that. When not counted there are no 'ownership' risks and no
// 'ownership' sub-score (left out of the health score, the other weights
// rescale), and report_snapshot.ownership_risks records 0. Bus factor, owners,
// metric_ownership and the Hotspots ownership metric are unchanged.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SUBSCORE_PROVIDERS, historyWindowAuthorCount } from '../../../src/worker/report/providers.js';
import { WEIGHTS } from '../../../src/shared/report/healthScore.js';
import {
  OWNERSHIP_RISKS_AUTO,
  normaliseOwnershipRisksSetting,
  resolveOwnershipRisks,
  ownershipRisksStatus,
} from '../../../src/shared/report/ownershipRisks.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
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
];

const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

/** History with the given author per commit (H1, H2, H3, COMMIT_A), blame on every file. */
function seedRepo(db, authors) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', fn: { decisionPoints: 25 } });
  seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } });
  const [a1, a2, a3, a4] = authors;
  seedHistory(db, [
    {
      sha: H1,
      committedAt: T - 200 * DAY,
      author: a1,
      subject: 'add',
      files: [
        { path: 'src/app.js', changeType: 'A', added: 10 },
        { path: 'src/b.js', changeType: 'A', added: 5 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, author: a2, subject: 'docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, author: a3, subject: 'edit', files: [{ path: 'src/app.js', added: 4 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, author: a4, subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
}

describe('ownership risks setting (pure)', () => {
  it("normalises the setting to 'auto', true or false ('auto' for anything else)", () => {
    expect(OWNERSHIP_RISKS_AUTO).toBe('auto');
    expect(normaliseOwnershipRisksSetting(undefined)).toBe('auto');
    expect(normaliseOwnershipRisksSetting(null)).toBe('auto');
    expect(normaliseOwnershipRisksSetting('auto')).toBe('auto');
    expect(normaliseOwnershipRisksSetting(true)).toBe(true);
    expect(normaliseOwnershipRisksSetting(false)).toBe(false);
    expect(normaliseOwnershipRisksSetting('yes')).toBe('auto');
    expect(normaliseOwnershipRisksSetting(0)).toBe('auto');
  });

  it("resolves 'auto' to false with at most one author and true with several", () => {
    expect(resolveOwnershipRisks('auto', 0)).toEqual({ counted: false, fromAuto: true });
    expect(resolveOwnershipRisks('auto', 1)).toEqual({ counted: false, fromAuto: true });
    expect(resolveOwnershipRisks('auto', 2)).toEqual({ counted: true, fromAuto: true });
    expect(resolveOwnershipRisks(undefined, 5)).toEqual({ counted: true, fromAuto: true });
  });

  it("lets an explicit true / false override 'auto'", () => {
    expect(resolveOwnershipRisks(true, 1)).toEqual({ counted: true, fromAuto: false });
    expect(resolveOwnershipRisks(false, 7)).toEqual({ counted: false, fromAuto: false });
  });

  it('gives the UI a reason for each outcome', () => {
    expect(ownershipRisksStatus({ counted: false, setting: 'auto', authorCount: 1 })).toMatchObject({
      counted: false,
      setting: 'auto',
      fromAuto: true,
      pending: false,
    });
    expect(ownershipRisksStatus({ counted: false, setting: 'auto', authorCount: 1 }).reason).toMatch(/one author/i);
    expect(ownershipRisksStatus({ counted: false, setting: false, authorCount: 4 })).toMatchObject({ fromAuto: false, pending: false });
    expect(ownershipRisksStatus({ counted: false, setting: false, authorCount: 4 }).reason).toMatch(/off for this repo/i);
    // Setting changed since the run: the stored value is out of date until re-analysis.
    expect(ownershipRisksStatus({ counted: true, setting: false, authorCount: 4 })).toMatchObject({ pending: true });
  });
});

describe('load_reporting · single-owner risks setting (OVHS-006)', () => {
  let t;
  let db;

  afterEach(() => t?.cleanup());

  const startRun = (extra = {}) => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T, ...extra });
  const fakeHistoryStage = { id: 'extract_history', label: 'Extract history', run: () => 0 };
  const runAll = (extra) => runPipeline({ db, stages: [fakeHistoryStage, transformStage, loadReportingStage], startRun: startRun(extra) });
  const runLoadOnly = (ctx = {}) => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A, ...ctx }))();
  const ownershipRiskRows = () => db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'ownership'").all(COMMIT_A);
  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);
  const subscores = () => db.prepare('SELECT score_key, score, weight FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A);
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const fileOwnership = () =>
    db.prepare('SELECT path, author_count, bus_factor, top_owner_id, top_owner_share FROM metric_file WHERE commit_sha = ? ORDER BY path').all(COMMIT_A);
  const metricOwnership = () => db.prepare('SELECT * FROM metric_ownership WHERE commit_sha = ? ORDER BY path, author_id').all(COMMIT_A);

  describe('one author', () => {
    beforeEach(() => {
      t = makeTempDb();
      db = t.db;
      seedRepo(db, ['Ann', 'Ann', 'Ann', 'Ann']);
    });

    it('counts the authors reachable in the history window', () => {
      runAll();
      expect(historyWindowAuthorCount(db, COMMIT_A)).toBe(1);
    });

    it("'auto' (the default) resolves to off: no ownership risks, no ownership sub-score, ownership_risks = 0", () => {
      expect(runAll().status).toBe('done');
      expect(ownershipRiskRows()).toEqual([]);
      expect(subscore('ownership')).toBeUndefined();
      expect(snapshot().ownership_risks).toBe(0);
    });

    it('the other sub-scores rescale to sum to 1 and make up the health score', () => {
      runAll();
      const rows = subscores();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.map((r) => r.score_key)).not.toContain('ownership');
      expect(rows.reduce((n, r) => n + r.weight, 0)).toBeCloseTo(1);
      const total = rows.reduce((n, r) => n + WEIGHTS[r.score_key], 0);
      for (const r of rows) expect(r.weight).toBeCloseTo(WEIGHTS[r.score_key] / total);
      expect(snapshot().health_score).toBeCloseTo(rows.reduce((n, r) => n + r.score * r.weight, 0), 0);
    });

    it('an explicit true overrides auto: ownership risks and sub-score are written, ownership_risks = 1', () => {
      expect(runAll({ ownershipRisks: true }).status).toBe('done');
      expect(ownershipRiskRows().length).toBeGreaterThan(0);
      expect(subscore('ownership')).toBeDefined();
      expect(snapshot().ownership_risks).toBe(1);
    });

    it('the overview IPC reports the resolved value and that it came from auto, with the reason', () => {
      runAll();
      const ov = getReportOverview(db, COMMIT_A, { ownershipRisksSetting: 'auto' });
      expect(ov.ownershipRisks).toMatchObject({ counted: false, setting: 'auto', fromAuto: true, pending: false });
      expect(ov.ownershipRisks.reason).toMatch(/one author/i);
      expect(ov.subscores.find((s) => s.key === 'ownership')).toMatchObject({ status: 'not_analysed' });
    });
  });

  describe('several authors', () => {
    beforeEach(() => {
      t = makeTempDb();
      db = t.db;
      seedRepo(db, ['Ann', 'Cy', 'Bob', 'Ann']);
    });

    it("'auto' resolves to on: ownership risks and sub-score are written, ownership_risks = 1", () => {
      runAll();
      expect(historyWindowAuthorCount(db, COMMIT_A)).toBe(3);
      expect(ownershipRiskRows().length).toBeGreaterThan(0);
      expect(subscore('ownership')).toBeDefined();
      expect(snapshot().ownership_risks).toBe(1);
      const ov = getReportOverview(db, COMMIT_A, { ownershipRisksSetting: 'auto' });
      expect(ov.ownershipRisks).toMatchObject({ counted: true, fromAuto: true });
    });

    it('an explicit false overrides auto: no ownership rows, sub-score left out, other weights rescale', () => {
      runAll();
      const before = subscores();
      runLoadOnly({ ownershipRisks: false });
      expect(ownershipRiskRows()).toEqual([]);
      expect(subscore('ownership')).toBeUndefined();
      expect(snapshot().ownership_risks).toBe(0);
      const after = subscores();
      expect(after.map((r) => r.score_key).sort()).toEqual(before.map((r) => r.score_key).filter((k) => k !== 'ownership').sort());
      expect(after.reduce((n, r) => n + r.weight, 0)).toBeCloseTo(1);
      const ov = getReportOverview(db, COMMIT_A, { ownershipRisksSetting: false });
      expect(ov.ownershipRisks).toMatchObject({ counted: false, setting: false, fromAuto: false });
      expect(ov.ownershipRisks.reason).toMatch(/off for this repo/i);
    });

    it('leaves bus factor, owners, metric_ownership and the Hotspots ownership metric unchanged', () => {
      runAll({ ownershipRisks: true });
      const files = fileOwnership();
      const owners = metricOwnership();
      const hot = getHotspots(db, COMMIT_A).files.map((f) => ({ path: f.path, metrics: f.metrics }));
      const reportHot = db.prepare('SELECT path, bus_factor, top_owner_id FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
      runAll({ ownershipRisks: false });
      expect(fileOwnership()).toEqual(files);
      expect(metricOwnership()).toEqual(owners);
      expect(getHotspots(db, COMMIT_A).files.map((f) => ({ path: f.path, metrics: f.metrics }))).toEqual(hot);
      expect(db.prepare('SELECT path, bus_factor, top_owner_id FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A)).toEqual(reportHot);
    });
  });

  describe('providers', () => {
    beforeEach(() => {
      t = makeTempDb();
      db = t.db;
      seedRepo(db, ['Ann', 'Cy', 'Bob', 'Ann']);
    });

    it('the ownership sub-score compute returns null and ownershipRisks() returns nothing when off', () => {
      runAll();
      const files = db
        .prepare(
          'SELECT path, loc, bus_factor, top_owner_id, top_owner_share, churn_commits, author_count, is_test, has_test FROM metric_file WHERE commit_sha = ?',
        )
        .all(COMMIT_A)
        .map((r) => ({
          path: r.path,
          loc: r.loc,
          isTest: r.is_test === 1,
          hasTest: r.has_test,
          busFactor: r.bus_factor,
          topOwnerId: r.top_owner_id,
          topOwnerShare: r.top_owner_share,
          churnCommits: r.churn_commits,
          authorCount: r.author_count,
        }));
      const sub = SUBSCORE_PROVIDERS.find((p) => p.key === 'ownership');
      const risk = RISK_PROVIDERS.find((p) => p.id === 'ownership');
      const ctx = { db, commitSha: COMMIT_A, files, hotspots: [] };
      expect(sub.compute({ ...ctx, ownershipRisks: false })).toBeNull();
      expect(risk.collect({ ...ctx, ownershipRisks: false })).toEqual([]);
      expect(sub.compute({ ...ctx, ownershipRisks: true })).not.toBeNull();
      expect(risk.collect({ ...ctx, ownershipRisks: true }).length).toBeGreaterThan(0);
    });
  });
});
