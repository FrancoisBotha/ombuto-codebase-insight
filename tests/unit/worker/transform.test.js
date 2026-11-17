// The Transform stage (FNCPX-003, FR-012) run through the stage runner against
// a seeded insight.db: metric_function per raw_function, metric_file per
// analysed file, NULL for the columns later epics fill, pipeline_stage
// bookkeeping, and idempotent re-runs.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const JS_SRC = [
  '// header',
  'export function a(x) {',
  '  if (x) return 1;',
  '  return 2;',
  '}',
  '',
  '/* block */',
  'function b() {}',
  '',
].join('\n');

const PY_SRC = ['# comment', 'def c(a, b):', '    return a', '', '', 'x = 1', ''].join('\n');

const FILES = [
  { path: 'src/app.js', content: JS_SRC },
  { path: 'lib/util.py', content: PY_SRC },
  { path: 'tests/app.test.js', content: 'test("x", () => {});\n' },
  { path: 'README.md', content: '# Title\n\ntext\n' },
  { path: 'assets/logo.png', binary: true, bytes: 100 },
  { path: 'dist/bundle.min.js', content: 'x\n', generated: true },
];

/** Adds one function/method symbol plus its raw_function row to a blob. */
function addFunction(db, blobSha, { name, decisionPoints, cognitive, kind = 'function' }) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO raw_symbol (blob_sha, kind, name, qualified_name, start_line, end_line) VALUES (?, ?, ?, ?, 1, 2)`,
      )
      .run(blobSha, kind, name, name).lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
     VALUES (?, ?, 1, 2, ?, 0, 0, ?)`,
  ).run(id, blobSha, decisionPoints, cognitive);
  return id;
}

describe('transform stage', () => {
  let t;
  let db;
  let events;
  const post = (e) => events.push(e);
  const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    events = [];
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    // Mark the parsed blobs as parsed and add their functions.
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha IN (?, ?)").run(sha(COMMIT_A, 'src/app.js'), sha(COMMIT_A, 'lib/util.py'));
    addFunction(db, sha(COMMIT_A, 'src/app.js'), { name: 'a', decisionPoints: 1, cognitive: 1 });
    addFunction(db, sha(COMMIT_A, 'src/app.js'), { name: 'b', decisionPoints: 0, cognitive: 0 });
    addFunction(db, sha(COMMIT_A, 'src/app.js'), { name: 'Big.run', decisionPoints: 24, cognitive: 31, kind: 'method' });
    addFunction(db, sha(COMMIT_A, 'lib/util.py'), { name: 'c', decisionPoints: 7, cognitive: 9 });
  });

  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' });
  const run = () => runPipeline({ db, stages: [transformStage], post, startRun: startRun() });
  const metricFunctions = () =>
    db
      .prepare(
        `SELECT s.qualified_name AS name, m.cyclomatic, m.cognitive, m.band
         FROM metric_function m JOIN raw_symbol s ON s.id = m.symbol_id ORDER BY s.qualified_name`,
      )
      .all();
  const metricFiles = (commit = COMMIT_A) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? ORDER BY path').all(commit);

  it('is registered after extract_files under the id transform and records its pipeline_stage status', () => {
    // Run order is extract_files → extract_history → transform (Architecture §3).
    const ids = STAGES.map((s) => s.id);
    expect(ids.indexOf('transform')).toBeGreaterThan(ids.indexOf('extract_files'));
    expect(ids.slice(0, 3)).toEqual(['extract_files', 'extract_history', 'transform']);
    expect(STAGES.find((s) => s.id === 'transform')).toBe(transformStage);
    expect(typeof transformStage.run).toBe('function');

    const result = run();
    expect(result.status).toBe('done');
    const row = db.prepare('SELECT * FROM pipeline_stage WHERE run_id = ? AND stage = ?').get(result.runId, 'transform');
    expect(row.status).toBe('done');
    expect(row.started_at).not.toBeNull();
    expect(row.finished_at).not.toBeNull();
    expect(row.rows_written).toBe(result.stages[0].rowsWritten);
    expect(events.map((e) => e.type)).toEqual([
      WORKER_MSG.RUN_STARTED,
      WORKER_MSG.STAGE_STARTED,
      ...events.filter((e) => e.type === WORKER_MSG.STAGE_PROGRESS).map((e) => e.type),
      WORKER_MSG.STAGE_COMPLETED,
      WORKER_MSG.RUN_COMPLETED,
    ]);
    expect(events.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED)).toMatchObject({ stage: 'transform' });
  });

  it('writes metric_function per raw_function: cyclomatic = decision_points + 1, cognitive copied, band from cut-offs', () => {
    run();
    expect(metricFunctions()).toEqual([
      { name: 'Big.run', cyclomatic: 25, cognitive: 31, band: 'very_high' },
      { name: 'a', cyclomatic: 2, cognitive: 1, band: 'low' },
      { name: 'b', cyclomatic: 1, cognitive: 0, band: 'low' },
      { name: 'c', cyclomatic: 8, cognitive: 9, band: 'moderate' },
    ]);
  });

  it('writes metric_file per analysed (non-binary) file with module_path, language, loc, counts and is_test', () => {
    run();
    const rows = metricFiles();
    expect(rows.map((r) => r.path)).toEqual(['README.md', 'dist/bundle.min.js', 'lib/util.py', 'src/app.js', 'tests/app.test.js']);
    const byPath = Object.fromEntries(rows.map((r) => [r.path, r]));
    expect(byPath['src/app.js']).toMatchObject({
      module_path: 'src',
      language: 'javascript',
      loc: 5,
      function_count: 3,
      complexity_sum: 28,
      complexity_max: 25,
      is_test: 0,
    });
    expect(byPath['lib/util.py']).toMatchObject({ module_path: 'lib', language: 'python', loc: 3, function_count: 1, complexity_sum: 8, complexity_max: 8, is_test: 0 });
    expect(byPath['tests/app.test.js']).toMatchObject({ module_path: 'tests', language: 'javascript', loc: 1, function_count: 0, complexity_sum: 0, complexity_max: 0, is_test: 1 });
    expect(byPath['README.md']).toMatchObject({ module_path: '.', language: 'markdown', loc: 2, function_count: 0, is_test: 0 });
  });

  it('writes NULL, not zeros, for the columns later epics fill', () => {
    run();
    for (const r of metricFiles()) {
      for (const col of ['churn_commits', 'churn_lines', 'author_count', 'bus_factor', 'todo_count', 'undocumented_exports', 'has_test']) {
        expect(r[col], `${r.path}.${col}`).toBeNull();
      }
      expect(r.first_commit_at).toBeNull();
      expect(r.top_owner_id).toBeNull();
    }
  });

  it('only writes metrics for the analysed commit, not for other commits sharing blobs', () => {
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'other.js', content: 'x\n' }], runStatus: null });
    addFunction(db, sha(COMMIT_B, 'other.js'), { name: 'other', decisionPoints: 0, cognitive: 0 });
    run();
    expect(metricFiles(COMMIT_B)).toEqual([]);
    expect(metricFunctions().map((m) => m.name)).not.toContain('other');
  });

  it('re-running for the same commit replaces rather than duplicates metric rows', () => {
    const first = run();
    const snapshot = () => ({ fn: metricFunctions(), file: metricFiles() });
    const before = snapshot();
    const second = run();
    expect(snapshot()).toEqual(before);
    expect(db.prepare('SELECT count(*) AS n FROM metric_function').get().n).toBe(4);
    expect(db.prepare('SELECT count(*) AS n FROM metric_file').get().n).toBe(5);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
    expect(first.stages[0].rowsWritten).toBe(4 + 5);
  });

  it('picks up changed inputs on a re-run (a function re-extracted with a different complexity)', () => {
    run();
    db.prepare('UPDATE raw_function SET decision_points = 12 WHERE symbol_id = (SELECT id FROM raw_symbol WHERE name = ?)').run('b');
    run();
    expect(metricFunctions().find((m) => m.name === 'b')).toEqual({ name: 'b', cyclomatic: 13, cognitive: 0, band: 'high' });
    expect(metricFiles().find((r) => r.path === 'src/app.js')).toMatchObject({ complexity_sum: 40, complexity_max: 25 });
  });

  it('runTransform reports progress in files and returns the row count', () => {
    const progress = [];
    const rows = db.transaction(() => runTransform({ db, commitSha: COMMIT_A, progress: (p) => progress.push(p) }))();
    expect(rows).toBe(9);
    expect(progress.at(-1)).toMatchObject({ done: 5, total: 5, unit: 'files' });
  });
});
