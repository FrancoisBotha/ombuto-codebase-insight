// SCORE-005 (epic 50, FR-247): "Lines of code" counts source and test files
// only (fileRole, epic 48). report_snapshot.loc is the sum of metric_file.loc
// over files with role source or test, languages covers those files only, and
// file_count stays the count of every analysed file. The Overview and the
// report model split the figure into sourceLoc and testLoc. A 9,000-line
// package-lock.json, a 16,000-line data fixture and a generated bundle add
// nothing. Trend queries keep working across the one-off drop.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runTransform } from '../../../src/worker/stages/transform.js';
import { runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
import { getHealthTrend } from '../../../src/main/queries/trendQueries.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const SOURCE = { path: 'src/app.js', content: 'export function a(x) {\n  return x + 1;\n}\nexport const b = 2;\n' };
const TEST = { path: 'tests/app.test.js', content: 'import { a } from "../src/app.js";\na(1);\n' };
const LOCKFILE = { path: 'package-lock.json', content: '"x": 1,\n'.repeat(9000), language: 'json' };
const FIXTURE = { path: 'packages/fonts/glyph-data.json', content: '[1, 2],\n'.repeat(16000), language: 'json' };
const GENERATED = { path: 'dist/bundle.js', content: 'var x = 1;\n'.repeat(500), generated: true };
const FILES = [SOURCE, TEST, LOCKFILE, FIXTURE, GENERATED];

const provider = { key: 'complexity', label: 'Complexity', compute: () => ({ score: 80, detail: {} }) };

describe('load reporting: lines of code over source and test files (SCORE-005)', () => {
  let t;
  let db;

  const run = (commitSha) =>
    db.transaction(() => {
      runTransform({ db, commitSha });
      return runLoadReporting({ db, commitSha }, { subscoreProviders: [provider], riskProviders: [], hotspotProvider: null });
    })();
  const fileLoc = (sha, p) => db.prepare('SELECT loc FROM metric_file WHERE commit_sha = ? AND path = ?').pluck().get(sha, p);
  const snapshot = (sha) => db.prepare('SELECT file_count, loc, languages FROM report_snapshot WHERE commit_sha = ?').get(sha);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null, analysedAt: 1_700_000_500 });
    run(COMMIT_A);
  });

  afterEach(() => t.cleanup());

  it('the lockfile, fixture and generated file are analysed and have lines of their own', () => {
    expect(fileLoc(COMMIT_A, LOCKFILE.path)).toBe(9000);
    expect(fileLoc(COMMIT_A, FIXTURE.path)).toBe(16000);
    expect(fileLoc(COMMIT_A, GENERATED.path)).toBeGreaterThan(0);
  });

  it('loc is the sum over source and test files; file_count counts every analysed file', () => {
    const s = snapshot(COMMIT_A);
    const expected = fileLoc(COMMIT_A, SOURCE.path) + fileLoc(COMMIT_A, TEST.path);
    expect(expected).toBeGreaterThan(0);
    expect(s.loc).toBe(expected);
    expect(s.file_count).toBe(FILES.length);
  });

  it('languages covers source and test files only: no json from the lockfile or fixture', () => {
    const langs = JSON.parse(snapshot(COMMIT_A).languages);
    expect(Object.keys(langs)).toEqual(['javascript']);
    expect(langs.javascript).toBe(fileLoc(COMMIT_A, SOURCE.path) + fileLoc(COMMIT_A, TEST.path));
  });

  it('the Overview exposes sourceLoc and testLoc beside loc', () => {
    const s = getReportOverview(db, COMMIT_A).summary;
    expect(s.sourceLoc).toBe(fileLoc(COMMIT_A, SOURCE.path));
    expect(s.testLoc).toBe(fileLoc(COMMIT_A, TEST.path));
    expect(s.loc).toBe(s.sourceLoc + s.testLoc);
    expect(s.files).toBe(FILES.length);
  });

  it('the report model summary exposes sourceLoc and testLoc', () => {
    const model = buildReportModel(db, COMMIT_A, { sections: ['summary'] });
    const s = model.sections.summary;
    expect(s.sourceLoc).toBe(fileLoc(COMMIT_A, SOURCE.path));
    expect(s.testLoc).toBe(fileLoc(COMMIT_A, TEST.path));
    expect(s.loc).toBe(s.sourceLoc + s.testLoc);
  });

  it('the health trend keeps working across the drop in lines of code', () => {
    seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: null, analysedAt: 1_700_000_000 });
    run(COMMIT_B);
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.hasTrend).toBe(true);
    expect(trend.health).toMatchObject({ current: 80, previous: 80, delta: 0 });
  });
});
