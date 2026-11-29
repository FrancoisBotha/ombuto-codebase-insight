// KRISK-001 (epic 45, FR-220): ownership ("Single owner") risks are raised
// only for source files: files that can have a test (metric_file.has_test not
// NULL) and are not test files (is_test = 0). Docs, config, data fixtures and
// tests produce none. Severity and score of the remaining risks are unchanged.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, ownershipSeverity } from '../../../src/worker/report/providers.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, seedSymbol, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const T = 1_700_000_000;
const H1 = '1'.repeat(40);

const ownership = RISK_PROVIDERS.find((p) => p.id === 'ownership');

/** A bus-factor-1 file as loadReporting hands it to the providers. */
const file = (path, extra = {}) => ({
  path,
  loc: 1500,
  busFactor: 1,
  topOwnerId: null,
  topOwnerShare: 1,
  churnCommits: 1,
  authorCount: 1,
  isTest: false,
  hasTest: 0,
  ...extra,
});

describe('ownershipRisks · source files only (pure)', () => {
  const db = { prepare: () => ({ get: () => undefined }) };
  // Ranked hotspots, so a large siloed file can be critical (KRISK-003).
  const hotspots = [{ path: 'src/a.js', rank: 1 }, { path: 'src/b.js', rank: 2 }];
  const collect = (files) => ownership.collect({ db, commitSha: COMMIT_A, files, hotspots, ownershipRisks: true });

  it('raises no risk for a file whose has_test is NULL', () => {
    expect(collect([file('README.md', { hasTest: null })])).toEqual([]);
    expect(collect([file('data/font.cmap', { hasTest: undefined })])).toEqual([]);
  });

  it('raises no risk for a test file (is_test = 1)', () => {
    expect(collect([file('src/app.test.js', { isTest: true, hasTest: null })])).toEqual([]);
    expect(collect([file('src/app.test.js', { isTest: true, hasTest: 0 })])).toEqual([]);
    expect(collect([file('src/app.test.js', { isTest: 1, hasTest: 1 })])).toEqual([]);
  });

  it('still raises a risk for a source file, tested or not, with the same severity and score', () => {
    const risks = collect([file('src/a.js', { hasTest: 0 }), file('src/b.js', { hasTest: 1, loc: 300, topOwnerShare: 0.6 })]);
    expect(risks.map((r) => r.targetRef)).toEqual(['src/a.js', 'src/b.js']);
    expect(risks[0]).toMatchObject({ category: 'ownership', severity: 'critical', score: 1500 });
    expect(risks[1]).toMatchObject({ severity: ownershipSeverity(0.6, 300, 2), score: 300 * 0.6 });
  });
});

describe('load_reporting · ownership risks for source files only (KRISK-001)', () => {
  let t;
  let db;

  const DATA = 'packages/pdf-lib/src/__tests__/embedders/data/font.cmap';
  const README = 'packages/pdf-lib/README.md';
  const TEST = 'packages/jsx/src/__tests__/render.test.js';
  const SOURCE = 'packages/pdf-lib/src/api/PDFDocument.js';
  const FILES = [
    { path: DATA, lines: 16_000 },
    { path: README, lines: 40 },
    { path: TEST, lines: 300 },
    { path: SOURCE, lines: 1500 },
  ];

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: H1, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
    seedHistory(db, [
      { sha: H1, committedAt: T, author: 'Ann', subject: 'add', files: FILES.map((f) => ({ path: f.path, changeType: 'A', added: f.lines })) },
    ]);
    for (const f of FILES) seedBlame(db, H1, f.path, [{ start: 1, count: f.lines, sha: H1 }]);
    // A function, so the source file has a non-zero hotspot score and a rank (SCORE-006).
    seedSymbol(db, { blobSha: fakeBlobSha(`${H1}:${SOURCE}`), kind: 'function', name: 'save', fn: { decisionPoints: 1 } });
    const fakeHistoryStage = { id: 'extract_history', label: 'Extract history', run: () => 0 };
    const startRun = { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: H1, branch: 'main', committedAt: T, ownershipRisks: true };
    expect(runPipeline({ db, stages: [fakeHistoryStage, transformStage, loadReportingStage], startRun }).status).toBe('done');
  });

  afterEach(() => t?.cleanup());

  it('every fixture file is single-owner with lines of code (so only the source rule can exclude them)', () => {
    const rows = db.prepare('SELECT path, loc, bus_factor FROM metric_file WHERE commit_sha = ? ORDER BY path').all(H1);
    expect(rows.map((r) => r.path).sort()).toEqual(FILES.map((f) => f.path).sort());
    for (const r of rows) {
      expect(r.bus_factor).toBe(1);
      expect(r.loc).toBeGreaterThan(0);
    }
  });

  it('writes exactly one ownership risk, for the source file', () => {
    const risks = db.prepare("SELECT target_ref, severity FROM report_risk WHERE commit_sha = ? AND category = 'ownership'").all(H1);
    expect(risks).toEqual([{ target_ref: SOURCE, severity: 'critical' }]);
  });
});
