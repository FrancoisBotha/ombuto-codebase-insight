// The Load reporting stage (OVHS-001, FR-029/030, NFR-010): registered after
// Transform, reads metric_* / raw_* only, writes report_snapshot and
// report_subscore from a list of providers, excludes sub-scores without data
// (renormalising the rest), and is idempotent on re-run. Changing a weight
// constant and re-running only this stage changes the score.
import fs from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SUBSCORE_PROVIDERS } from '../../../src/worker/report/providers.js';
import { WEIGHTS_VERSION } from '../../../src/shared/report/healthScore.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, seedBlame, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000; // HEAD's commit time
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
  // app.js: one low and one very high function; b.js: one low function.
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
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
}

describe('load_reporting stage', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db);
  });

  afterEach(() => {
    t.cleanup();
    vi.doUnmock('../../../src/shared/report/healthScore.js');
    vi.resetModules();
  });

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  /** Extract (faked) + Transform + Load reporting through the real runner. */
  const runAll = (historyResult = 0) =>
    runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage, loadReportingStage], startRun: startRun() });
  /** Only the load stage, on the existing metric_* rows. */
  const runLoadOnly = (fn = runLoadReporting) => db.transaction(() => fn({ db, commitSha: COMMIT_A }))();

  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const subscores = () => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? ORDER BY score_key').all(COMMIT_A);
  const reportRows = () => ({
    snapshot: db.prepare('SELECT * FROM report_snapshot ORDER BY commit_sha').all(),
    subscore: db.prepare('SELECT * FROM report_subscore ORDER BY commit_sha, score_key').all(),
    hotspot: db.prepare('SELECT * FROM report_hotspot ORDER BY commit_sha, rank').all(),
    risk: db.prepare('SELECT * FROM report_risk ORDER BY commit_sha, rank').all(),
  });

  it('is registered in src/worker/stages/index.js as a real stage after transform', () => {
    const ids = STAGES.map((s) => s.id);
    const entry = STAGES.find((s) => s.id === 'load_reporting');
    expect(entry).toBeDefined();
    expect(typeof entry.run).toBe('function');
    expect(entry).toBe(loadReportingStage);
    expect(ids.indexOf('load_reporting')).toBeGreaterThan(ids.indexOf('transform'));
  });

  it('reads only metric_* / raw_* tables and writes only report_* tables', () => {
    runAll();
    const sql = [];
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, 'prepare').mockImplementation((s) => {
      sql.push(s);
      return prepare(s);
    });
    try {
      runLoadOnly();
    } finally {
      spy.mockRestore();
    }
    expect(sql.length).toBeGreaterThan(0);
    for (const s of sql) {
      const read = [...s.matchAll(/\b(?:FROM|JOIN)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase());
      const written = [...s.matchAll(/\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE)\s+([a-z_]+)/gi)].map((m) => m[1].toLowerCase());
      for (const table of written) expect(table, s).toMatch(/^report_/);
      const isWrite = /^\s*(INSERT|DELETE|UPDATE)\b/i.test(s);
      if (!isWrite) for (const table of read) expect(table, s).toMatch(/^(raw|metric)_/);
    }
  });

  it('does not re-parse or call git', () => {
    for (const file of ['src/worker/stages/loadReporting.js', 'src/worker/report/providers.js', 'src/shared/report/healthScore.js']) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(/simple-git|child_process|\/parse\/|\/history\/(blame|gitLog)|web-tree-sitter/);
    }
  });

  it('keeps sub-score and risk providers as plain lists', () => {
    expect(Array.isArray(SUBSCORE_PROVIDERS)).toBe(true);
    expect(Array.isArray(RISK_PROVIDERS)).toBe(true);
    expect(SUBSCORE_PROVIDERS.map((p) => p.key).sort()).toEqual(['churn_concentration', 'complexity', 'dependencies', 'ownership', 'quality', 'secrets', 'structure']);
    for (const p of SUBSCORE_PROVIDERS) expect(typeof p.compute).toBe('function');
    for (const p of RISK_PROVIDERS) expect(typeof p.collect).toBe('function');
  });

  it('runs a provider added to the lists without editing the stage', () => {
    runAll();
    const extra = { key: 'extra', label: 'Extra', compute: () => ({ score: 10, detail: { why: 'test' } }) };
    const risk = {
      id: 'test_risk',
      collect: () => [{ category: 'complexity', severity: 'high', title: 'Hard file', detail: 'd', targetKind: 'file', targetRef: 'src/app.js' }],
    };
    runLoadOnly((ctx) =>
      runLoadReporting(ctx, {
        subscoreProviders: [...SUBSCORE_PROVIDERS, extra],
        riskProviders: [...RISK_PROVIDERS, risk],
        weights: { complexity: 1, churn_concentration: 1, ownership: 1, structure: 1, quality: 1, secrets: 1, extra: 1 },
      }),
    );
    expect(subscores().map((r) => r.score_key)).toContain('extra');
    const { rank, ...row } = db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND title = 'Hard file'").get(COMMIT_A);
    expect(rank).toBeGreaterThan(0);
    expect(row).toEqual({ commit_sha: COMMIT_A, category: 'complexity', severity: 'high', title: 'Hard file', detail: 'd', target_kind: 'file', target_ref: 'src/app.js' });
  });

  it('writes the six sub-scores 0..100 with equal weights (churn concentration 0, information only) and a JSON detail of their inputs', () => {
    expect(runAll().status).toBe('done');
    const rows = subscores();
    // secrets: the scan is on by default and nothing was found (SECRT-004).
    expect(rows.map((r) => r.score_key)).toEqual(['churn_concentration', 'complexity', 'ownership', 'quality', 'secrets', 'structure']);
    for (const r of rows) {
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      // SCORE-003: churn concentration is stored with weight 0; the other five share the score.
      expect(r.weight).toBeCloseTo(r.score_key === 'churn_concentration' ? 0 : 1 / 5);
      expect(typeof JSON.parse(r.detail)).toBe('object');
    }
    const complexity = JSON.parse(rows.find((r) => r.score_key === 'complexity').detail);
    expect(complexity).toMatchObject({ functions: 3, very_high: 1 });
    const health = rows.reduce((n, r) => n + r.score * r.weight, 0);
    expect(snapshot().health_score).toBeCloseTo(health, 0);
  });

  it('writes report_snapshot for the analysed commit with counts, authors, active authors (90 days before HEAD) and languages', () => {
    runAll();
    const s = snapshot();
    expect(s).toMatchObject({
      commit_sha: COMMIT_A,
      weights_version: WEIGHTS_VERSION,
      file_count: 3,
      loc: 15, // source and test files only: README.md is docs (SCORE-005)
      commit_count: 4,
      author_count: 3,
      active_author_count: 2,
    });
    expect(s.health_score).toBeGreaterThanOrEqual(0);
    expect(s.health_score).toBeLessThanOrEqual(100);
    expect(JSON.parse(s.languages)).toEqual({ javascript: 15 });
  });

  it('leaves out sub-scores whose inputs are missing (no history / blame) and renormalises the rest', () => {
    expect(runAll({ skipped: 'shallow clone' }).status).toBe('done');
    const rows = subscores();
    expect(rows.map((r) => r.score_key)).toEqual(['complexity', 'quality', 'secrets', 'structure']);
    for (const r of rows) expect(r.weight).toBeCloseTo(1 / 4);
    const s = snapshot();
    expect(s.health_score).toBeCloseTo(rows.reduce((n, r) => n + r.score, 0) / 4, 0);
    expect(s).toMatchObject({ commit_count: 0, author_count: 0, active_author_count: 0, file_count: 3 });
  });

  it('leaves out ownership alone when blame is missing', () => {
    db.prepare('DELETE FROM raw_blame_range').run();
    runAll();
    const rows = subscores();
    expect(rows.map((r) => r.score_key)).toEqual(['churn_concentration', 'complexity', 'quality', 'secrets', 'structure']);
    for (const r of rows) expect(r.weight).toBeCloseTo(r.score_key === 'churn_concentration' ? 0 : 1 / 4);
  });

  it('deletes and rewrites its rows: re-running only the stage gives identical report_* rows (NFR-010)', () => {
    runAll();
    const first = reportRows();
    expect(first.snapshot).toHaveLength(1);
    runLoadOnly();
    const second = reportRows();
    runLoadOnly();
    expect(second).toEqual(first);
    expect(reportRows()).toEqual(first);
  });

  it('a changed weight constant changes health_score when only the stage is re-run, without re-extracting', async () => {
    runAll();
    const before = snapshot();
    const rawCounts = () =>
      ['raw_blob', 'raw_tree_entry', 'raw_commit', 'raw_blame_range', 'metric_file', 'metric_function', 'metric_ownership'].map(
        (tbl) => db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get().n,
      );
    const countsBefore = rawCounts();
    const fileRowsBefore = db.prepare('SELECT * FROM metric_file ORDER BY path').all();

    vi.resetModules();
    vi.doMock('../../../src/shared/report/healthScore.js', async (importOriginal) => {
      const orig = await importOriginal();
      return { ...orig, WEIGHTS: Object.freeze({ ...orig.WEIGHTS, complexity: 5 }) };
    });
    const mocked = await import('../../../src/worker/stages/loadReporting.js');
    runLoadOnly(mocked.runLoadReporting);

    const after = snapshot();
    expect(after.health_score).not.toBe(before.health_score);
    expect(subscores().find((r) => r.score_key === 'complexity').weight).toBeCloseTo(5 / 9); // churn concentration weighs 0 (SCORE-003)
    expect(rawCounts()).toEqual(countsBefore);
    expect(db.prepare('SELECT * FROM metric_file ORDER BY path').all()).toEqual(fileRowsBefore);
  });

  it('skips (and writes nothing) when Transform has produced no metric rows for the commit', () => {
    const result = runLoadOnly();
    expect(result).toMatchObject({ skipped: expect.any(String) });
    expect(reportRows().snapshot).toEqual([]);
  });
});
