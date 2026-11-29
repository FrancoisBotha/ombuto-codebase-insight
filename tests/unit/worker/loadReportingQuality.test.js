// CQUAL-006 (FR-048): the Load reporting stage's quality signals. A quality
// sub-score from duplication, dead code, smells, doc/TODO gaps and test
// mapping feeds the health score; quality risks (category 'quality') for large
// duplication clusters and untested hotspots go to report_risk; and the
// snapshot carries the Coverage measure (test:source file ratio and untested
// files, not line coverage) that the Overview reads.
//
// DUPACC-006: duplication follows the verified query contract. The clusters
// inserted here are legacy rows (no verified analysis), which must not count;
// the verified cases are in loadReportingDuplication.test.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import {
  LARGE_DUPLICATE_TOKENS,
  RISK_PROVIDERS,
  SUBSCORE_PROVIDERS,
  duplicationSeverity,
} from '../../../src/worker/report/providers.js';
import { WEIGHTS, qualityScore } from '../../../src/shared/report/healthScore.js';
import { DUPLICATION_VERSION } from '../../../src/shared/duplication/contract.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, seedSymbol, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);

// src/b.js has a test (tests/b.test.js, by name); src/app.js has none.
const FILES = [
  { path: 'src/app.js', lines: 40 },
  { path: 'src/b.js', lines: 20 },
  { path: 'tests/b.test.js', lines: 6 },
  { path: 'README.md', lines: 4 },
];

/** A verified Code Quality coverage input for qualityScore. */
const verified = (duplicatedLines, totalLines) => ({ available: true, status: 'complete', algorithmVersion: DUPLICATION_VERSION, duplicatedLines, totalLines });

const NO_TEST_FILES = [
  { path: 'src/app.js', lines: 40 },
  { path: 'src/b.js', lines: 20 },
  { path: 'README.md', lines: 4 },
];

// One function each in src/app.js and src/b.js, so both have complexity and a
// non-zero hotspot score (report_hotspot holds score > 0 only, SCORE-006).
function seedHotspotFunctions(db) {
  for (const p of ['src/app.js', 'src/b.js']) {
    seedSymbol(db, { blobSha: fakeBlobSha(`${COMMIT_A}:${p}`), kind: 'function', name: 'f', fn: { decisionPoints: 1 } });
  }
}

describe('load_reporting · quality sub-score, risks and coverage (CQUAL-006)', () => {
  let t;
  let db;

  function seed(files = FILES, { history = true } = {}) {
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files, runStatus: null });
    if (!history) return;
    const paths = files.map((f) => f.path);
    seedHistory(db, [
      {
        sha: H1,
        committedAt: T - 50 * DAY,
        author: 'Ann',
        subject: 'add',
        files: paths.map((p) => ({ path: p, changeType: 'A', added: 5 })),
      },
      { sha: H2, parents: [H1], committedAt: T - 10 * DAY, author: 'Bob', subject: 'edit', files: [{ path: 'src/app.js', added: 3 }] },
      { sha: COMMIT_A, parents: [H2], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
    ]);
    for (const f of files) {
      if (f.path.startsWith('src/')) seedBlame(db, COMMIT_A, f.path, [{ start: 1, count: f.lines, sha: H1 }]);
    }
  }

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const runAll = () =>
    runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T },
    });
  const runLoadOnly = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();

  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const qualityRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'quality' ORDER BY rank").all(COMMIT_A);
  const reportRows = () => ({
    snapshot: db.prepare('SELECT * FROM report_snapshot ORDER BY commit_sha').all(),
    subscore: db.prepare('SELECT * FROM report_subscore ORDER BY commit_sha, score_key').all(),
    hotspot: db.prepare('SELECT * FROM report_hotspot ORDER BY commit_sha, rank').all(),
    risk: db.prepare('SELECT * FROM report_risk ORDER BY commit_sha, rank').all(),
  });

  function insertCluster(clusterId, lineCount, instances) {
    db.prepare('INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, line_count, instance_count) VALUES (?, ?, ?, ?)').run(
      COMMIT_A,
      clusterId,
      lineCount,
      instances.length,
    );
    const ins = db.prepare(
      'INSERT INTO metric_duplication_instance (commit_sha, cluster_id, path, start_line, end_line) VALUES (?, ?, ?, ?, ?)',
    );
    for (const [p, start] of instances) ins.run(COMMIT_A, clusterId, p, start, start + lineCount - 1);
  }
  const insertDeadCode = (p, reason) =>
    db.prepare('INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason) VALUES (?, ?, NULL, ?)').run(COMMIT_A, p, reason);
  const insertSmell = (p, line, severity) =>
    db
      .prepare('INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(COMMIT_A, p, line, 'javascript', 'js/x', severity, 'm');

  describe('quality sub-score', () => {
    it('is registered as a sub-score provider with a weight in the scoring module', () => {
      expect(SUBSCORE_PROVIDERS.map((p) => p.key)).toContain('quality');
      expect(WEIGHTS.quality).toBeGreaterThan(0);
    });

    it('qualityScore: null without source files, 100 with no findings and every file tested, lower with findings', () => {
      expect(qualityScore(null)).toBeNull();
      expect(qualityScore({ sourceFiles: 0, untestedFiles: 0 })).toBeNull();
      const clean = { sourceFiles: 4, testFiles: 4, untestedFiles: 0, sourceLoc: 400 };
      expect(qualityScore(clean).score).toBe(100);
      const noTests = qualityScore({ ...clean, testFiles: 0, untestedFiles: 4 });
      expect(noTests.score).toBeGreaterThan(0);
      expect(noTests.score).toBeLessThan(100);
      const messy = qualityScore({
        ...clean,
        duplication: verified(60, 400),
        deadCode: 3,
        antipatterns: { error: 1, warning: 2 },
        smells: { error: 2, warning: 4, info: 1 },
        todos: 5,
      });
      expect(messy.score).toBeLessThan(100);
      expect(messy.score).toBeGreaterThanOrEqual(0);
      expect(messy.detail).toMatchObject({ source_files: 4, test_files: 4, untested_files: 0, duplicated_lines: 60, dead_code: 3, todos: 5 });
      expect(Object.keys(messy.detail.parts).sort()).toEqual(['antipatterns', 'dead_code', 'docs_todo', 'duplication', 'tests']);
      // Worst case is still a 0..100 score.
      const worst = qualityScore({
        sourceFiles: 1,
        untestedFiles: 1,
        sourceLoc: 10,
        duplication: verified(10, 10),
        deadCode: 99,
        antipatterns: { error: 99 },
        smells: { error: 99 },
        todos: 99,
      });
      expect(worst.score).toBe(0);
    });

    it('docs_todo uses TODOs per source file only; undocumented exports cannot change it (DUPACC-008)', () => {
      const base = { sourceFiles: 4, testFiles: 4, untestedFiles: 0, sourceLoc: 400, todos: 6 };
      const plain = qualityScore(base);
      expect(plain.detail.parts.docs_todo).toBe(50); // 6 / 4 = 1.5 TODOs per file of a limit of 3
      const withUndoc = qualityScore({ ...base, undocumentedExports: 400 });
      expect(withUndoc).toEqual(plain);
      expect(plain.detail).not.toHaveProperty('undocumented_exports');
    });

    it('changing only has_doc data cannot change the quality score or the health score (DUPACC-008)', () => {
      seed();
      const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
      for (const p of ['src/app.js', 'src/b.js']) db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha = ?").run(sha(p));
      db.prepare("INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, 1, 'TODO', 'x')").run(sha('src/app.js'));
      for (const [p, name] of [['src/app.js', 'a'], ['src/app.js', 'b'], ['src/b.js', 'c']]) {
        seedSymbol(db, { blobSha: sha(p), kind: 'function', name, isExported: true, hasDoc: false });
      }
      expect(runAll().status).toBe('done');
      const scores = () => ({ quality: subscore('quality'), health: snapshot().health_score });
      const undocumented = scores();
      expect(JSON.parse(undocumented.quality.detail)).toMatchObject({ todos: 1 });
      expect(JSON.parse(undocumented.quality.detail)).not.toHaveProperty('undocumented_exports');

      db.prepare('UPDATE raw_symbol SET has_doc = 1').run();
      db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
      runLoadOnly();
      const documented = scores();
      expect(documented.quality.score).toBe(undocumented.quality.score);
      expect(documented.quality.detail).toBe(undocumented.quality.detail);
      expect(documented.health).toBe(undocumented.health);
    });

    it('scores confident dead code only: adding possible-dynamic-use or test_only_use findings cannot change the scores (DEADC-012)', () => {
      seed();
      expect(runAll().status).toBe('done');
      const scores = () => ({ quality: subscore('quality'), health: snapshot().health_score });
      const before = scores();
      const before_detail = JSON.parse(before.quality.detail);

      const ins = db.prepare('INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason, possible_dynamic_use) VALUES (?, ?, NULL, ?, ?)');
      ins.run(COMMIT_A, 'src/app.js', 'unimported_file', 1);
      ins.run(COMMIT_A, 'src/b.js', 'test_only_use', 0);
      ins.run(COMMIT_A, 'src/app.js', 'test_only_use', 1);
      runLoadOnly();
      const after = scores();
      expect(after.quality.score).toBe(before.quality.score);
      expect(after.health).toBe(before.health);
      const detail = JSON.parse(after.quality.detail);
      expect(detail.dead_code).toBe(before_detail.dead_code);
      expect(detail.parts).toEqual(before_detail.parts);
      expect(detail).toMatchObject({ dead_code_possible_dynamic_use: 2, dead_code_test_only_use: 2 });

      // A confident finding is counted (this fixture's dead_code part is already at its floor).
      ins.run(COMMIT_A, 'src/b.js', 'unimported_file', 0);
      runLoadOnly();
      expect(JSON.parse(scores().quality.detail).dead_code).toBe(before_detail.dead_code + 1);
    });

    it('is written to report_subscore from the duplication, dead code, smell, doc/TODO and test signals and feeds the health score', () => {
      seed();
      expect(runAll().status).toBe('done');
      const clean = subscore('quality');
      expect(clean).toBeDefined();
      const detail = JSON.parse(clean.detail);
      expect(detail).toMatchObject({ source_files: 2, test_files: 1, untested_files: 1 });

      // A legacy cluster is not verified evidence: it changes nothing (DUPACC-006).
      insertCluster(1, 30, [['src/app.js', 1], ['src/b.js', 1]]);
      insertDeadCode('src/app.js', 'unimported_file');
      insertSmell('src/app.js', 3, 'error');
      runLoadOnly();
      const row = subscore('quality');
      // The dead_code part is already at its floor in this fixture, and smells
      // are listed but no longer scored (XLAP-026: the antipatterns part
      // replaced them), so the score does not move.
      expect(row.score).toBe(clean.score);
      expect(JSON.parse(row.detail)).toMatchObject({ duplication: detail.duplication, dead_code: detail.dead_code + 1, smells: { error: 1 } });
      const rows = db.prepare('SELECT score, weight FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A);
      expect(row.weight).toBeGreaterThan(0);
      expect(rows.reduce((n, r) => n + r.weight, 0)).toBeCloseTo(1);
      expect(snapshot().health_score).toBeCloseTo(
        rows.reduce((n, r) => n + r.score * r.weight, 0),
        0,
      );
    });
  });

  describe('quality risks', () => {
    it('registers the duplication and untested-hotspot risk providers', () => {
      const ids = RISK_PROVIDERS.map((p) => p.id);
      expect(ids).toContain('duplication');
      expect(ids).toContain('untested_hotspot');
    });

    it('duplicationSeverity grows with the redundant verified tokens', () => {
      expect(duplicationSeverity(LARGE_DUPLICATE_TOKENS, 2)).toBe('low');
      expect(duplicationSeverity(300, 3)).toBe('medium');
      expect(duplicationSeverity(800, 3)).toBe('high');
    });

    it('legacy duplication clusters (no verified analysis) write no duplication risk (DUPACC-006)', () => {
      seed();
      runAll();
      insertCluster(1, 40, [['src/b.js', 2], ['src/app.js', 10], ['src/app.js', 1]]);
      runLoadOnly();
      expect(qualityRisks().filter((r) => /duplicat/i.test(r.title))).toEqual([]);
    });

    it('writes a quality risk for each hotspot without a test (has_test = 0) and none for tested hotspots', () => {
      seed();
      seedHotspotFunctions(db);
      runAll();
      const hotspots = db.prepare('SELECT path FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A).map((h) => h.path);
      expect(hotspots).toContain('src/app.js');
      expect(hotspots).toContain('src/b.js');
      const risks = qualityRisks();
      expect(risks).toHaveLength(1);
      const [r] = risks;
      expect(r).toMatchObject({ category: 'quality', target_kind: 'file', target_ref: 'src/app.js' });
      expect(r.title).toContain('src/app.js');
      expect(r.title).toMatch(/untested hotspot/i);
      expect(r.detail).toMatch(/#\d+ of \d+ hotspots/);
      expect(r.detail).toMatch(/no test/i);
    });
  });

  describe('Coverage measure', () => {
    it('the snapshot stores test, source and untested file counts and the Overview exposes them with the test:source ratio', () => {
      seed();
      runAll();
      expect(snapshot()).toMatchObject({ test_file_count: 1, source_file_count: 2, untested_file_count: 1 });
      expect(getReportOverview(db, COMMIT_A).summary.coverage).toEqual({
        testFiles: 1,
        sourceFiles: 2,
        untestedFiles: 1,
        testToSourceRatio: 0.5,
      });
    });
  });

  describe('repos with no tests or no findings', () => {
    it('a repo without tests gets a sane quality sub-score, coverage 0:2 and no errors', () => {
      seed(NO_TEST_FILES);
      expect(runAll().status).toBe('done');
      const row = subscore('quality');
      expect(row.score).toBeGreaterThan(0);
      expect(row.score).toBeLessThan(100);
      expect(snapshot()).toMatchObject({ test_file_count: 0, source_file_count: 2, untested_file_count: 2 });
      expect(getReportOverview(db, COMMIT_A).summary.coverage.testToSourceRatio).toBe(0);
    });

    it('a repo without source code or history writes no quality sub-score, no quality risks and a null ratio', () => {
      seed([{ path: 'README.md', lines: 4 }, { path: 'src/schema.sql', lines: 8 }], { history: false });
      const result = runAll();
      expect(result.status).toBe('done');
      expect(subscore('quality')).toBeUndefined();
      expect(qualityRisks()).toEqual([]);
      const s = snapshot();
      if (s) {
        expect(s).toMatchObject({ test_file_count: 0, source_file_count: 0, untested_file_count: 0 });
        expect(getReportOverview(db, COMMIT_A).summary.coverage.testToSourceRatio).toBeNull();
      }
    });

    it('a fully tested repo without findings scores 100 and has no quality risks', () => {
      seed([
        { path: 'src/app.js', lines: 10 },
        { path: 'tests/app.test.js', lines: 4 },
      ]);
      expect(runAll().status).toBe('done');
      // Transform flags the lone src/app.js as an unimported file; drop that to get "no findings".
      db.prepare('DELETE FROM metric_dead_code WHERE commit_sha = ?').run(COMMIT_A);
      runLoadOnly();
      expect(subscore('quality').score).toBe(100);
      expect(qualityRisks()).toEqual([]);
    });
  });

  it('re-running only Load gives identical report_* rows', () => {
    seed();
    seedHotspotFunctions(db);
    runAll();
    insertCluster(1, 40, [['src/app.js', 1], ['src/b.js', 1]]);
    insertDeadCode('src/b.js', 'unreferenced_export');
    insertSmell('src/b.js', 2, 'warning');
    runLoadOnly();
    const first = reportRows();
    // The untested hotspot; the legacy cluster is not a verified duplication risk (DUPACC-006).
    expect(first.risk.filter((r) => r.category === 'quality')).toHaveLength(1);
    expect(first.subscore.some((r) => r.score_key === 'quality')).toBe(true);
    runLoadOnly();
    expect(reportRows()).toEqual(first);
    runLoadOnly();
    expect(reportRows()).toEqual(first);
  });
});
