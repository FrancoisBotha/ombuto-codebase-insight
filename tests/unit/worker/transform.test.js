// The Transform stage (FNCPX-003, FR-012) run through the stage runner against
// a seeded insight.db: metric_function per raw_function, metric_file per
// analysed file, NULL for the columns later epics fill, pipeline_stage
// bookkeeping, and idempotent re-runs.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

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
    // Run order is extract_files → extract_history → extract_blame → transform (Architecture §3).
    const ids = STAGES.map((s) => s.id);
    expect(ids.indexOf('transform')).toBeGreaterThan(ids.indexOf('extract_files'));
    expect(ids.slice(0, 4)).toEqual(['extract_files', 'extract_history', 'extract_blame', 'transform']);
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
    // Quality columns (CQUAL-005): parsed sources get counts; tests/app.test.js maps to src/app.js by name.
    expect(byPath['src/app.js']).toMatchObject({ todo_count: 0, has_test: 1 });
    expect(byPath['lib/util.py']).toMatchObject({ todo_count: 0, has_test: 0 });
    expect(byPath['dist/bundle.min.js']).toMatchObject({ todo_count: null, has_test: null });
  });

  it('writes NULL, not zeros, for the history and ownership columns when there is no history', () => {
    run();
    for (const r of metricFiles()) {
      for (const col of ['churn_commits', 'churn_lines', 'author_count', 'bus_factor']) {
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
    // 4 functions + 5 files + 3 modules (lib, src, tests; README.md is docs and
    // dist/bundle.min.js generated, so '.' and dist are no modules, STRAC-003);
    // no import edges, so no module edges or cycles.
    // Dead code (CQUAL-003): src/app.js and lib/util.py are unimported, and their
    // private functions a, b and c are named only once in their files.
    // Entry points (FLOW-002): tests/app.test.js is one test entry point, plus
    // the public API cap row. Flow reach (FLOW-003): the test entry point
    // reaches its own file (one metric_flow_entry_file row and one
    // metric_flow_file row), plus the metric_flow_input row. Duplication
    // (DUPACC-004): one metric_duplication_analysis row even with no groups.
    expect(first.stages[0].rowsWritten).toBe(4 + 5 + 3 + 5 + 1 + 1 + 3 + 1);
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
    expect(rows).toBe(4 + 5 + 3 + 5 + 1 + 1 + 3 + 1); // functions + files + modules + dead code + test entry point + cap row + flow reach + duplication analysis (see above)
    expect(progress.at(-1)).toMatchObject({ done: 5, total: 5, unit: 'files' });
  });
});

// --- history columns (HSPOT-002, FR-019) --------------------------------------

/**
 * Seeds raw_author / raw_commit / raw_commit_file as Extract history would.
 * `commits` are oldest first; each parent is the previous commit.
 */
function seedHistory(db, commits) {
  const authorId = Number(
    db.prepare("INSERT INTO raw_author (name, email) VALUES ('Ann', 'ann@example.com')").run().lastInsertRowid,
  );
  const insertCommit = db.prepare(`
    INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject, body)
    VALUES (?, ?, ?, ?, ?, ?, 'subject', NULL)`);
  const insertFile = db.prepare(`
    INSERT INTO raw_commit_file (commit_sha, path, old_path, change_type, lines_added, lines_deleted)
    VALUES (?, ?, ?, ?, ?, ?)`);
  let parent = '';
  for (const c of commits) {
    insertCommit.run(c.sha, authorId, authorId, c.at - 10, c.at, parent);
    for (const fl of c.files) insertFile.run(c.sha, fl.path, fl.oldPath ?? null, fl.type, fl.added ?? null, fl.deleted ?? null);
    parent = c.sha;
  }
}

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);

describe('transform stage · history columns', () => {
  let t;
  let db;
  const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha = ?").run(sha(COMMIT_A, 'src/app.js'));
    addFunction(db, sha(COMMIT_A, 'src/app.js'), { name: 'a', decisionPoints: 4, cognitive: 5 });
    // H1: add src/old.js, README.md, logo.png. H2: rename old.js → app.js (+1/-1), logo binary edit.
    // COMMIT_A (HEAD): edit app.js (+2/-0) and README (+1/-1).
    seedHistory(db, [
      {
        sha: H1,
        at: 1000,
        files: [
          { path: 'src/old.js', type: 'A', added: 8, deleted: 0 },
          { path: 'README.md', type: 'A', added: 3, deleted: 0 },
          { path: 'assets/logo.png', type: 'A' },
          { path: 'lib/util.py', type: 'A', added: 6, deleted: 0 },
          { path: 'tests/app.test.js', type: 'A', added: 1, deleted: 0 },
          { path: 'dist/bundle.min.js', type: 'A', added: 1, deleted: 0 },
        ],
      },
      {
        sha: H2,
        at: 2000,
        files: [
          { path: 'src/app.js', oldPath: 'src/old.js', type: 'R', added: 1, deleted: 1 },
          { path: 'assets/logo.png', type: 'M' },
        ],
      },
      {
        sha: COMMIT_A,
        at: 3000,
        files: [
          { path: 'src/app.js', type: 'M', added: 2, deleted: 0 },
          { path: 'README.md', type: 'M', added: 1, deleted: 1 },
        ],
      },
    ]);
  });

  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  const run = (historyResult) =>
    runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage], startRun: startRun() });
  const fileRow = (p) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p);

  it('sets churn_commits, churn_lines (added + deleted), first_commit_at and last_commit_at for every file at HEAD', () => {
    expect(run(0).status).toBe('done');
    expect(fileRow('README.md')).toMatchObject({ churn_commits: 2, churn_lines: 5, first_commit_at: 1000, last_commit_at: 3000 });
    expect(fileRow('lib/util.py')).toMatchObject({ churn_commits: 1, churn_lines: 6, first_commit_at: 1000, last_commit_at: 1000 });
    for (const r of db.prepare('SELECT * FROM metric_file WHERE commit_sha = ?').all(COMMIT_A)) {
      expect(r.churn_commits, r.path).toBeGreaterThan(0);
      expect(r.churn_lines, r.path).not.toBeNull();
      expect(r.first_commit_at, r.path).not.toBeNull();
      expect(r.last_commit_at, r.path).not.toBeNull();
    }
  });

  it('follows renames: commits under the earlier path count towards the HEAD path, keeping the original first_commit_at', () => {
    run(0);
    expect(fileRow('src/app.js')).toMatchObject({ churn_commits: 3, churn_lines: 12, first_commit_at: 1000, last_commit_at: 3000 });
  });

  it('leaves the ownership columns NULL when history is filled but nothing was blamed', () => {
    run(0);
    const r = fileRow('src/app.js');
    for (const col of ['author_count', 'bus_factor', 'top_owner_id']) {
      expect(r[col], col).toBeNull();
    }
  });

  it('keeps the history columns NULL when extract_history was skipped, without touching complexity columns', () => {
    const result = run({ skipped: 'History unavailable: shallow clone' });
    expect(result.status).toBe('done');
    const rows = db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? ORDER BY path').all(COMMIT_A);
    expect(rows).toHaveLength(5);
    for (const r of rows) {
      for (const col of ['churn_commits', 'churn_lines', 'first_commit_at', 'last_commit_at']) expect(r[col], `${r.path}.${col}`).toBeNull();
    }
    expect(fileRow('src/app.js')).toMatchObject({ function_count: 1, complexity_sum: 5, complexity_max: 5, loc: 5 });
  });

  it('a skipped history re-run clears history columns left by an earlier full run', () => {
    run(0);
    expect(fileRow('src/app.js').churn_commits).toBe(3);
    run({ skipped: 'History unavailable' });
    expect(fileRow('src/app.js').churn_commits).toBeNull();
  });

  it('keeps the history columns NULL when the analysed commit is not in raw_commit', () => {
    db.prepare('DELETE FROM raw_commit WHERE sha = ?').run(COMMIT_A);
    run(0);
    expect(fileRow('src/app.js')).toMatchObject({ churn_commits: null, churn_lines: null, first_commit_at: null, last_commit_at: null });
  });

  it('runTransform outside a pipeline run uses raw_commit when HEAD history is present', () => {
    db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
    expect(fileRow('src/app.js')).toMatchObject({ churn_commits: 3, first_commit_at: 1000 });
  });

  it('re-running with history is idempotent', () => {
    run(0);
    const before = db.prepare('SELECT * FROM metric_file ORDER BY path').all();
    run(0);
    expect(db.prepare('SELECT * FROM metric_file ORDER BY path').all()).toEqual(before);
  });
});

// --- quality columns (CQUAL-005, FR-046) ---------------------------------------

describe('transform stage · todo_count, has_test', () => {
  let t;
  let db;
  const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const QFILES = [
    { path: 'src/app.js', content: 'export function a() {}\n' },
    { path: 'src/helper.js', content: 'export const h = 1;\n' },
    { path: 'src/lonely.js', content: 'export const l = 1;\n' },
    { path: 'src/broken.js', content: 'export function (\n' },
    { path: 'tests/app.test.js', content: "import { h } from '../src/helper.js';\n" },
    { path: 'vendor/lib.js', content: '// TODO vendored\n', generated: true },
    { path: 'README.md', content: '# hi\n' },
  ];
  const parsed = ['src/app.js', 'src/helper.js', 'src/lonely.js', 'tests/app.test.js', 'vendor/lib.js'];

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: QFILES, runStatus: null });
    for (const p of parsed) db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha = ?").run(sha(p));
    db.prepare("UPDATE raw_blob SET parse_status = 'error', parse_error = 'syntax' WHERE blob_sha = ?").run(sha('src/broken.js'));
    const todo = db.prepare('INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, ?, ?, ?)');
    todo.run(sha('src/app.js'), 3, 'TODO', 'a');
    todo.run(sha('src/app.js'), 7, 'FIXME', 'b');
    todo.run(sha('src/helper.js'), 1, 'HACK', 'c');
    todo.run(sha('vendor/lib.js'), 1, 'TODO', 'vendored');
    const sym = (p, name, { isExported = true, hasDoc = false } = {}) =>
      seedSymbol(db, { blobSha: sha(p), kind: 'function', name, isExported, hasDoc });
    sym('src/app.js', 'a');
    sym('src/app.js', 'b', { hasDoc: true });
    sym('src/app.js', 'c');
    sym('src/app.js', 'priv', { isExported: false });
    sym('src/helper.js', 'h', { hasDoc: true });
    sym('vendor/lib.js', 'v');
    db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, '../src/helper.js', 'static', '[\"h\"]', 1)").run(
      sha('tests/app.test.js'),
    );
  });

  afterEach(() => t.cleanup());

  const run = () => db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
  const fileRow = (p) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p);

  it('todo_count is the number of raw_todo rows of the file blob (0 for a parsed file with none)', () => {
    run();
    expect(fileRow('src/app.js').todo_count).toBe(2);
    expect(fileRow('src/helper.js').todo_count).toBe(1);
    expect(fileRow('src/lonely.js').todo_count).toBe(0);
  });

  it('does not compute undocumented exports: metric_file has no undocumented_exports column (DUPACC-008)', () => {
    run();
    expect(Object.keys(fileRow('src/app.js'))).not.toContain('undocumented_exports');
    // raw_symbol.has_doc is still extracted and stored; Transform just no longer counts it.
    const docs = db.prepare('SELECT name, has_doc FROM raw_symbol WHERE blob_sha = ? ORDER BY name').all(sha('src/app.js'));
    expect(docs).toEqual([{ name: 'a', has_doc: 0 }, { name: 'b', has_doc: 1 }, { name: 'c', has_doc: 0 }, { name: 'priv', has_doc: 0 }]);
  });

  it('has_test: 1 by naming convention or by a test import, 0 otherwise, NULL for test and non-source files', () => {
    run();
    expect(fileRow('src/app.js').has_test).toBe(1); // tests/app.test.js by name
    expect(fileRow('src/helper.js').has_test).toBe(1); // imported by tests/app.test.js
    expect(fileRow('src/lonely.js').has_test).toBe(0);
    expect(fileRow('tests/app.test.js')).toMatchObject({ is_test: 1, has_test: null });
    expect(fileRow('README.md').has_test).toBeNull();
  });

  it('has_test: 1 for a Rust file with an inline #[cfg(test)] module, read from its content (TSAFE-004)', () => {
    const rust = [
      { path: 'src/port.rs', language: 'rust', content: 'pub fn p() {}\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn t() {}\n}\n' },
      { path: 'src/real.rs', language: 'rust', content: '#[cfg(not(test))]\nmod real {\n    fn f() {}\n}\n' },
    ];
    seedCommit(db, { commitSha: COMMIT_B, files: rust, runStatus: null });
    db.transaction(() => runTransform({ db, commitSha: COMMIT_B }))();
    const row = (p) => db.prepare('SELECT has_test FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_B, p);
    expect(row('src/port.rs').has_test).toBe(1);
    expect(row('src/real.rs').has_test).toBe(0);
  });

  it('keeps the counts NULL for files that were not parsed (not analysed)', () => {
    run();
    expect(fileRow('src/broken.js')).toMatchObject({ todo_count: null });
    expect(fileRow('README.md')).toMatchObject({ todo_count: null });
  });

  it('excludes generated and vendored files from has_test and the counts', () => {
    run();
    expect(fileRow('vendor/lib.js')).toMatchObject({ todo_count: null, has_test: null });
  });

  it('is idempotent across re-runs', () => {
    run();
    const before = db.prepare('SELECT * FROM metric_file ORDER BY path').all();
    run();
    expect(db.prepare('SELECT * FROM metric_file ORDER BY path').all()).toEqual(before);
  });
});
