// MODST-005 (FR-041): the Load reporting stage's structure signals. A
// structure sub-score from metric_module / metric_cycle feeds the health
// score; a cycle risk per metric_cycle row and hidden-coupling risks for the
// strongest metric_cochange pairs without an import edge go to report_risk
// (category 'structure'); the Overview query carries the real cycle count.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import {
  HIDDEN_COUPLING_LIMIT,
  HIDDEN_COUPLING_MIN_CO_COMMITS,
  RISK_PROVIDERS,
  SUBSCORE_PROVIDERS,
  cycleSeverity,
  hiddenCouplingSeverity,
} from '../../../src/worker/report/providers.js';
import { WEIGHTS, structureScore } from '../../../src/shared/report/healthScore.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

// src/a → src/b → src/c → src/a is a 3-module cycle; lib/x ↔ lib/y a 2-module cycle.
const CYCLIC_FILES = [
  { path: 'README.md', content: '# readme\n' },
  { path: 'src/a/one.js', content: "import './two';\nimport '../b/x';\n" },
  { path: 'src/a/two.js', content: "import '../../lib/x/i';\n" },
  { path: 'src/b/x.js', content: "import '../c/z';\n" },
  { path: 'src/c/z.js', content: "import '../a/two';\n" },
  { path: 'lib/x/i.js', content: "import '../y/i';\n" },
  { path: 'lib/y/i.js', content: "import '../x/i';\nexport const y = 1;\n" },
];
const CYCLIC_IMPORTS = {
  'src/a/one.js': ['./two', '../b/x'],
  'src/a/two.js': ['../../lib/x/i'],
  'src/b/x.js': ['../c/z'],
  'src/c/z.js': ['../a/two'],
  'lib/x/i.js': ['../y/i'],
  'lib/y/i.js': ['../x/i'],
};

// lib/x → lib/y only: no cycle.
const ACYCLIC_FILES = [
  { path: 'README.md', content: '# readme\n' },
  { path: 'lib/x/i.js', content: "import '../y/i';\n" },
  { path: 'lib/y/i.js', content: 'export const y = 1;\n' },
];
const ACYCLIC_IMPORTS = { 'lib/x/i.js': ['../y/i'] };

describe('load_reporting · structure sub-score and risks (MODST-005)', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  function seed(files, imports) {
    seedCommit(db, { commitSha: COMMIT_A, analysedAt: 1_700_000_100, files, runStatus: null });
    const ins = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, ?)");
    for (const [p, specs] of Object.entries(imports)) specs.forEach((s, i) => ins.run(blob(p), s, i + 1));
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
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
  const runLoadOnly = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();

  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const structureRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'structure' ORDER BY rank").all(COMMIT_A);
  const reportRows = () => ({
    snapshot: db.prepare('SELECT * FROM report_snapshot ORDER BY commit_sha').all(),
    subscore: db.prepare('SELECT * FROM report_subscore ORDER BY commit_sha, score_key').all(),
    hotspot: db.prepare('SELECT * FROM report_hotspot ORDER BY commit_sha, rank').all(),
    risk: db.prepare('SELECT * FROM report_risk ORDER BY commit_sha, rank').all(),
  });
  const insertCochange = (pathA, pathB, coCommits, confidence, hasImportEdge) =>
    db
      .prepare(
        `INSERT INTO metric_cochange (commit_sha, path_a, path_b, co_commits, support, confidence, has_import_edge)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(COMMIT_A, pathA, pathB, coCommits, coCommits / 20, confidence, hasImportEdge);

  describe('structure sub-score', () => {
    it('is registered as a sub-score provider with a weight in the scoring module', () => {
      expect(SUBSCORE_PROVIDERS.map((p) => p.key)).toContain('structure');
      expect(WEIGHTS.structure).toBeGreaterThan(0);
    });

    it('structureScore: null without modules, 100 without cycles, lower as more code sits in cycles', () => {
      expect(structureScore([])).toBeNull();
      expect(structureScore(null)).toBeNull();
      expect(structureScore([{ loc: 10, cycleId: null }, { loc: 5, cycleId: null }]).score).toBe(100);
      const some = structureScore([{ loc: 10, cycleId: null }, { loc: 10, cycleId: 1 }, { loc: 10, cycleId: 1 }]);
      const more = structureScore([{ loc: 1, cycleId: null }, { loc: 10, cycleId: 1 }, { loc: 10, cycleId: 1 }]);
      expect(some.score).toBeGreaterThan(0);
      expect(some.score).toBeLessThan(100);
      expect(more.score).toBeLessThan(some.score);
      expect(structureScore([{ loc: 3, cycleId: 1 }, { loc: 3, cycleId: 1 }]).score).toBe(0);
      expect(some.detail).toMatchObject({ modules: 3, modules_in_cycles: 2, cycles: 1 });
    });

    it('is written to report_subscore and feeds the health score through combineHealthScore', () => {
      seed(CYCLIC_FILES, CYCLIC_IMPORTS);
      expect(runAll().status).toBe('done');
      const row = subscore('structure');
      expect(row).toBeDefined();
      expect(row.score).toBeGreaterThanOrEqual(0);
      expect(row.score).toBeLessThan(100);
      // README.md is docs, so the root folder is no module (STRAC-003): every module is in a cycle.
      expect(JSON.parse(row.detail)).toMatchObject({ modules: 5, modules_in_cycles: 5, cycles: 2, largest_cycle: 3 });
      // No functions and no history: structure, quality (CQUAL-006) and
      // secrets (SECRT-004: scan on by default, nothing found) are the only signals.
      const quality = subscore('quality');
      const secrets = subscore('secrets');
      expect(row.weight).toBeCloseTo(1 / 3);
      expect(quality.weight).toBeCloseTo(1 / 3);
      expect(secrets.weight).toBeCloseTo(1 / 3);
      expect(snapshot().health_score).toBeCloseTo((row.score + quality.score + secrets.score) / 3, 0);
    });
  });

  describe('cycle risks', () => {
    it('cycleSeverity scales with the number of modules in the cycle', () => {
      expect(cycleSeverity(2)).toBe('medium');
      expect(cycleSeverity(3)).toBe('high');
      expect(cycleSeverity(4)).toBe('high');
      expect(cycleSeverity(5)).toBe('critical');
      expect(cycleSeverity(12)).toBe('critical');
    });

    it('writes one structure risk per metric_cycle row, naming its modules and targeting the cycle', () => {
      seed(CYCLIC_FILES, CYCLIC_IMPORTS);
      runAll();
      const cycles = db.prepare('SELECT * FROM metric_cycle WHERE commit_sha = ? ORDER BY cycle_id').all(COMMIT_A);
      expect(cycles).toHaveLength(2);
      const risks = structureRisks();
      expect(risks).toHaveLength(2);
      const [big, small] = risks; // high before medium
      expect(big).toMatchObject({ category: 'structure', severity: 'high', target_kind: 'cycle' });
      for (const m of ['src/a', 'src/b', 'src/c']) {
        expect(big.title).toContain(m);
        expect(big.detail).toContain(m);
      }
      expect(big.detail).toMatch(/3 modules/);
      expect(small).toMatchObject({ category: 'structure', severity: 'medium', target_kind: 'cycle' });
      for (const m of ['lib/x', 'lib/y']) expect(small.title).toContain(m);
      // target_ref is the metric_cycle id of the modules named.
      const cycleOf = (m) => db.prepare('SELECT cycle_id FROM metric_module WHERE commit_sha = ? AND module_path = ?').get(COMMIT_A, m).cycle_id;
      expect(big.target_ref).toBe(String(cycleOf('src/a')));
      expect(small.target_ref).toBe(String(cycleOf('lib/x')));
    });

    it('registers the cycle and hidden-coupling providers in the risk list', () => {
      const ids = RISK_PROVIDERS.map((p) => p.id);
      expect(ids).toContain('cycle');
      expect(ids).toContain('hidden_coupling');
    });
  });

  describe('hidden-coupling risks', () => {
    it('hiddenCouplingSeverity is higher for stronger coupling', () => {
      expect(hiddenCouplingSeverity({ confidence: 0.9, coCommits: 10 })).toBe('medium');
      expect(hiddenCouplingSeverity({ confidence: 0.4, coCommits: 2 })).toBe('low');
    });

    it('writes structure risks for the strongest co-change pairs without an import edge only', () => {
      seed(ACYCLIC_FILES, ACYCLIC_IMPORTS);
      runAll();
      insertCochange('lib/w/i.js', 'lib/y/i.js', 6, 0.9, 0); // hidden, strongest
      insertCochange('lib/w/i.js', 'lib/x/i.js', 5, 0.5, 0); // hidden, weaker
      insertCochange('lib/x/i.js', 'lib/y/i.js', 9, 1, 1); // imports: not hidden
      runLoadOnly();
      const risks = structureRisks();
      expect(risks).toHaveLength(2);
      expect(risks.every((r) => r.category === 'structure' && r.target_kind === 'file')).toBe(true);
      const [first, second] = risks;
      expect(first.title).toContain('lib/w/i.js');
      expect(first.title).toContain('lib/y/i.js');
      expect(first.detail).toMatch(/90%/);
      expect(first.detail).toMatch(/6 commits/);
      expect(first.detail).toMatch(/import/i);
      expect(second.title).toContain('lib/x/i.js');
      expect(risks.some((r) => r.title.includes('lib/x/i.js') && r.title.includes('lib/y/i.js'))).toBe(false);
    });

    it('HIDDEN_COUPLING_MIN_CO_COMMITS is 5: weaker pairs count as hidden coupling but are no risk (STRAC-006)', () => {
      expect(HIDDEN_COUPLING_MIN_CO_COMMITS).toBe(5);
      seed(ACYCLIC_FILES, ACYCLIC_IMPORTS);
      runAll();
      insertCochange('lib/w/i.js', 'lib/y/i.js', 4, 1, 0); // below the risk minimum
      insertCochange('lib/w/i.js', 'lib/x/i.js', 5, 0.5, 0); // at the minimum
      runLoadOnly();
      const risks = structureRisks();
      expect(risks).toHaveLength(1);
      expect(risks[0].title).toContain('lib/x/i.js');
      expect(JSON.parse(subscore('structure').detail).hidden_coupling_pairs).toBe(2);
    });

    it('counts and reports only pairs of two source files (no test, docs or manifest end) (STRAC-006)', () => {
      seed(ACYCLIC_FILES, ACYCLIC_IMPORTS);
      runAll();
      insertCochange('lib/x/i.js', 'lib/x/i.test.js', 9, 1, 0); // source + test
      insertCochange('README.md', 'lib/y/i.js', 9, 1, 0); // docs + source
      insertCochange('lib/y/i.js', 'package.json', 9, 1, 0); // source + manifest
      insertCochange('lib/w/i.js', 'lib/y/i.js', 6, 0.9, 0); // source + source
      runLoadOnly();
      const risks = structureRisks();
      expect(risks).toHaveLength(1);
      expect(risks[0].title).toContain('lib/w/i.js');
      expect(JSON.parse(subscore('structure').detail).hidden_coupling_pairs).toBe(1);
    });

    it(`keeps at most HIDDEN_COUPLING_LIMIT pairs, strongest first`, () => {
      seed(ACYCLIC_FILES, ACYCLIC_IMPORTS);
      runAll();
      const extra = Array.from({ length: HIDDEN_COUPLING_LIMIT + 3 }, (_, i) => `z/f${String(i).padStart(2, '0')}.js`);
      extra.forEach((p, i) => insertCochange('lib/w/i.js', p, 5 + i, 0.3 + i * 0.01, 0));
      runLoadOnly();
      const risks = structureRisks();
      expect(risks).toHaveLength(HIDDEN_COUPLING_LIMIT);
      // The strongest (highest confidence) pair is kept, the weakest is not.
      expect(risks.some((r) => r.title.includes(extra[extra.length - 1]))).toBe(true);
      expect(risks.some((r) => r.title.includes(extra[0]))).toBe(false);
    });
  });

  describe('no cycles and no co-change', () => {
    it('produces no structure risks and a structure sub-score of 100, without errors', () => {
      seed(ACYCLIC_FILES, ACYCLIC_IMPORTS);
      expect(runAll().status).toBe('done');
      expect(structureRisks()).toEqual([]);
      const row = subscore('structure');
      expect(row.score).toBe(100);
      expect(JSON.parse(row.detail)).toMatchObject({ modules_in_cycles: 0, cycles: 0, hidden_coupling_pairs: 0 });
      expect(getReportOverview(db, COMMIT_A).summary.cycles).toBe(0);
    });

    it('a repo without any imports still reports', () => {
      seed(ACYCLIC_FILES, {});
      expect(runAll().status).toBe('done');
      expect(structureRisks()).toEqual([]);
      expect(subscore('structure').score).toBe(100);
    });
  });

  describe('Overview cycle count', () => {
    it('getReportOverview().summary.cycles is the number of metric_cycle rows', () => {
      seed(CYCLIC_FILES, CYCLIC_IMPORTS);
      runAll();
      const n = db.prepare('SELECT COUNT(*) AS n FROM metric_cycle WHERE commit_sha = ?').get(COMMIT_A).n;
      expect(n).toBe(2);
      expect(getReportOverview(db, COMMIT_A).summary.cycles).toBe(2);
    });
  });

  it('re-running only Load gives identical report_* rows', () => {
    seed(CYCLIC_FILES, CYCLIC_IMPORTS);
    runAll();
    insertCochange('lib/w/i.js', 'lib/y/i.js', 6, 0.9, 0);
    runLoadOnly();
    const first = reportRows();
    expect(first.risk.filter((r) => r.category === 'structure')).toHaveLength(3);
    runLoadOnly();
    expect(reportRows()).toEqual(first);
    runLoadOnly();
    expect(reportRows()).toEqual(first);
  });
});
