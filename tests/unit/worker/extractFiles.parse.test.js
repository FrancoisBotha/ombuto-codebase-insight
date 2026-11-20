// Extract files with parsing (FNCPX-001, FR-011, NFR-007): TS/JS/TSX/Python
// blobs are parsed into raw_symbol and raw_function, every raw_blob gets a
// parse_status of parsed / skipped / error, a broken file or a missing grammar
// never fails the run, and the stage reports real n / total progress.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { attachWorker } from '../../../src/worker/pipeline.js';
import { extractFilesStage, runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACTORS } from '../../../src/worker/parse/languages/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'src/sample.ts': read('sample.ts'),
  'src/sample.js': read('sample.js'),
  'src/sample.tsx': read('sample.tsx'),
  'src/sample.py': read('sample.py'),
  'src/broken.js': read('broken.js'),
  'src/Counter.java': read('sample.java'),
  'src/Counter.cs': read('sample.cs'),
  'src/sample.go': read('sample.go'),
  'src/sample.rs': read('sample.rs'),
  'db/schema.sql': read('sample.sql'),
  'src/broken.go': read('broken.go'),
  'dist/bundle.min.js': `${'function a(){if(1){}}'.repeat(200)}\n`, // generated → not parsed
  'README.md': '# Fixture\n',
};
const BINARY_FILE = 'assets/blob.bin';

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-parse-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  fs.mkdirSync(path.join(dir, path.dirname(BINARY_FILE)), { recursive: true });
  fs.writeFileSync(path.join(dir, BINARY_FILE), Buffer.from([0x00, 0x01, 0x02, 0xff]));
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  const headSha = (await git.revparse(['HEAD'])).trim();
  const lsTree = await git.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('extractFiles · parsing into raw_symbol / raw_function', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  let events;
  const post = (e) => events.push(e);

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust', 'sql'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    events = [];
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const startRun = () => ({ repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' });
  const stageWith = (deps) => ({ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, deps) });
  const run = (deps = { grammars }) => runPipeline({ db, stages: [stageWith(deps)], post, startRun: startRun() });
  const blobRow = (p) => db.prepare('SELECT * FROM raw_blob WHERE blob_sha = ?').get(fixture.blobs.get(p));
  const symbolsOf = (p) =>
    db.prepare('SELECT * FROM raw_symbol WHERE blob_sha = ? ORDER BY start_line, id').all(fixture.blobs.get(p));

  it('marks each blob parsed, skipped (unsupported / binary / generated) or error, and the run completes', () => {
    const result = run();
    expect(result.status).toBe('done');
    for (const p of ['src/sample.ts', 'src/sample.js', 'src/sample.tsx', 'src/sample.py']) {
      expect(blobRow(p), p).toMatchObject({ parse_status: 'parsed', parse_error: null });
    }
    for (const [p, language] of [['src/Counter.java', 'java'], ['src/Counter.cs', 'c_sharp'], ['src/sample.go', 'go'], ['src/sample.rs', 'rust'], ['db/schema.sql', 'sql']]) {
      expect(blobRow(p), p).toMatchObject({ language, parse_status: 'parsed', parse_error: null });
    }
    expect(blobRow('README.md')).toMatchObject({ parse_status: 'skipped' });
    expect(blobRow('dist/bundle.min.js')).toMatchObject({ is_generated: 1, parse_status: 'skipped' });
    expect(blobRow(BINARY_FILE)).toMatchObject({ is_binary: 1, parse_status: 'skipped' });
    expect(db.prepare("SELECT count(*) AS n FROM raw_symbol WHERE blob_sha = ?").get(fixture.blobs.get('dist/bundle.min.js')).n).toBe(0);
  });

  it('a deliberately broken file is marked error with the error recorded, writes no symbols, and the run still completes', () => {
    const result = run();
    expect(result.status).toBe('done');
    const broken = blobRow('src/broken.js');
    expect(broken.parse_status).toBe('error');
    expect(broken.parse_error).toMatch(/syntax error/i);
    expect(symbolsOf('src/broken.js')).toEqual([]);
    const brokenGo = blobRow('src/broken.go');
    expect(brokenGo).toMatchObject({ language: 'go', parse_status: 'error' });
    expect(brokenGo.parse_error).toMatch(/syntax error at line \d+/i);
    expect(symbolsOf('src/broken.go')).toEqual([]);
    expect(events.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
  });

  it('writes raw_symbol and raw_function rows for Java, C#, Go, Rust and SQL blobs (FNCPX-002)', () => {
    run();
    const fnRows = (p) =>
      db
        .prepare(
          `SELECT s.qualified_name, s.kind, f.param_count, f.decision_points, f.cognitive FROM raw_function f
           JOIN raw_symbol s ON s.id = f.symbol_id WHERE f.blob_sha = ? ORDER BY s.start_line`,
        )
        .all(fixture.blobs.get(p));
    expect(symbolsOf('src/Counter.java').map((s) => s.qualified_name)).toEqual(expect.arrayContaining(['Counter', 'Counter.add', 'Shape', 'Mode', 'Point']));
    expect(fnRows('src/Counter.java').find((r) => r.qualified_name === 'Counter.add')).toMatchObject({ kind: 'method', param_count: 2, decision_points: 5, cognitive: 7 });
    expect(fnRows('src/Counter.cs').find((r) => r.qualified_name === 'Demo.Counter.Loop')).toMatchObject({ kind: 'method', decision_points: 8, cognitive: 12 });
    expect(symbolsOf('src/Counter.cs').find((s) => s.qualified_name === 'Demo.Point')).toMatchObject({ kind: 'struct', is_exported: 1 });
    expect(fnRows('src/sample.go').find((r) => r.qualified_name === 'Point.Scale')).toMatchObject({ kind: 'method', cognitive: 3 });
    expect(fnRows('src/sample.rs').find((r) => r.qualified_name === 'read')).toMatchObject({ kind: 'function', decision_points: 5, cognitive: 12 });
    const sql = symbolsOf('db/schema.sql');
    expect(sql.map((s) => [s.kind, s.name])).toEqual([
      ['table', 'users'],
      ['view', 'active_users'],
      ['view', 'top_users'],
      ['function', 'classify'],
      ['function', 'cleanup'],
    ]);
    expect(fnRows('db/schema.sql').map((r) => r.qualified_name)).toEqual(['classify', 'cleanup']);
  });

  it('writes raw_symbol rows with kind, name, qualified_name, parent_id, flags and lines', () => {
    run();
    const ts = symbolsOf('src/sample.ts');
    const names = ts.map((s) => s.qualified_name);
    expect(names).toEqual(expect.arrayContaining(['greet', 'Counter', 'Counter.add', 'Counter.reset', 'Shape', 'Id', 'Mode', 'helper', 'unused']));
    const counter = ts.find((s) => s.qualified_name === 'Counter');
    const add = ts.find((s) => s.qualified_name === 'Counter.add');
    expect(counter).toMatchObject({ kind: 'class', name: 'Counter', parent_id: null, is_exported: 1, has_doc: 0, start_line: 9, end_line: 29 });
    expect(add).toMatchObject({ kind: 'method', name: 'add', parent_id: counter.id, is_exported: 0, has_doc: 1, start_line: 13, end_line: 24 });
    expect(ts.find((s) => s.qualified_name === 'greet')).toMatchObject({ kind: 'function', is_exported: 1, has_doc: 1, start_line: 2, end_line: 7 });

    const py = symbolsOf('src/sample.py');
    const node = py.find((s) => s.qualified_name === 'Node');
    expect(py.find((s) => s.qualified_name === 'Node.make')).toMatchObject({ kind: 'method', parent_id: node.id, has_doc: 0 });
    expect(py.find((s) => s.qualified_name === 'classify')).toMatchObject({ kind: 'function', is_exported: 1, has_doc: 1 });
  });

  it('writes one raw_function row per function/method with param_count, line_count, decision_points, max_nesting, nesting_weight and cognitive', () => {
    run();
    const rows = db
      .prepare(
        `SELECT s.qualified_name, s.kind, f.* FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id
         WHERE f.blob_sha = ? ORDER BY s.start_line`,
      )
      .all(fixture.blobs.get('src/sample.ts'));
    expect(rows.map((r) => r.qualified_name)).toEqual(['greet', 'Counter.add', 'Counter.reset', 'helper']);
    expect(rows.find((r) => r.qualified_name === 'Counter.add')).toMatchObject({
      kind: 'method',
      blob_sha: fixture.blobs.get('src/sample.ts'),
      param_count: 1,
      line_count: 12,
      decision_points: 5,
      max_nesting: 2,
      nesting_weight: 9,
      cognitive: 7,
    });
    expect(rows.find((r) => r.qualified_name === 'greet')).toMatchObject({ param_count: 2, decision_points: 1, cognitive: 1 });
    // every function/method symbol in the repo has exactly one raw_function row, and nothing else does,
    // except Go interface methods: signatures without a body, so no metrics (CDIAG-004)
    const mismatch = db
      .prepare(
        `SELECT count(*) AS n FROM raw_symbol s LEFT JOIN raw_function f ON f.symbol_id = s.id
         JOIN raw_blob b ON b.blob_sha = s.blob_sha LEFT JOIN raw_symbol p ON p.id = s.parent_id
         WHERE (s.kind IN ('function', 'method') AND NOT (b.language = 'go' AND p.kind IS 'interface')) <> (f.symbol_id IS NOT NULL)`,
      )
      .get().n;
    expect(mismatch).toBe(0);
    const pyFib = db
      .prepare('SELECT f.cognitive FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id WHERE s.qualified_name = ? AND f.blob_sha = ?')
      .get('fib', fixture.blobs.get('src/sample.js'));
    expect(pyFib.cognitive).toBe(3);
  });

  it('a missing or mismatched grammar marks only that language as error and the run completes (NFR-007)', async () => {
    const onlyJs = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
    const result = run({ grammars: onlyJs });
    expect(result.status).toBe('done');
    expect(blobRow('src/sample.py').parse_status).toBe('error');
    expect(blobRow('src/sample.py').parse_error).toMatch(/python/);
    expect(symbolsOf('src/sample.py')).toEqual([]);
    expect(blobRow('src/sample.ts').parse_status).toBe('parsed');
    expect(blobRow('src/sample.js').parse_status).toBe('parsed');
    expect(blobRow('src/sample.rs').parse_status).toBe('error');
    expect(blobRow('src/sample.rs').parse_error).toMatch(/rust/);
  });

  it('an extractor that throws marks that blob error and does not stop the stage', () => {
    const throwing = { ...EXTRACTORS.python, declaration: () => { throw new Error('kaboom'); } };
    const result = run({ grammars, extractors: { ...EXTRACTORS, python: throwing } });
    expect(result.status).toBe('done');
    expect(blobRow('src/sample.py')).toMatchObject({ parse_status: 'error' });
    expect(blobRow('src/sample.py').parse_error).toMatch(/kaboom/);
    expect(blobRow('src/sample.ts').parse_status).toBe('parsed');
  });

  it('counts symbol and function rows in rows_written, and re-running is idempotent', () => {
    const first = run();
    const snapshot = () => ({
      symbols: db.prepare('SELECT blob_sha, kind, name, qualified_name, is_exported, has_doc, start_line, end_line FROM raw_symbol ORDER BY blob_sha, start_line, name').all(),
      functions: db.prepare('SELECT f.blob_sha, s.qualified_name, f.param_count, f.line_count, f.decision_points, f.max_nesting, f.nesting_weight, f.cognitive FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id ORDER BY f.blob_sha, s.qualified_name').all(),
      blobs: db.prepare('SELECT * FROM raw_blob ORDER BY blob_sha').all(),
      imports: db.prepare('SELECT blob_sha, specifier, kind, imported_names, line FROM raw_import ORDER BY blob_sha, line, specifier').all(),
      fingerprints: db.prepare('SELECT blob_sha, hash, start_line, end_line FROM raw_fingerprint ORDER BY blob_sha, start_line, hash').all(),
      todos: db.prepare('SELECT blob_sha, line, tag, text FROM raw_todo ORDER BY blob_sha, line').all(),
      sqlStatements: db.prepare('SELECT blob_sha, ordinal, line, operation, table_name, detail FROM raw_sql_statement ORDER BY blob_sha, ordinal').all(),
      typeRefs: db.prepare('SELECT blob_sha, kind, target_name, line FROM raw_type_ref ORDER BY blob_sha, line, kind, target_name').all(),
      calls: db.prepare('SELECT blob_sha, kind, receiver_text, callee_name, line FROM raw_call ORDER BY blob_sha, line, callee_name, kind').all(),
    });
    const after1 = snapshot();
    expect(after1.symbols.length).toBeGreaterThan(10);
    const second = run();
    const after2 = snapshot();
    expect(after2).toEqual(after1);
    expect(first.stages[0].rowsWritten).toBe(second.stages[0].rowsWritten);
    const fileCount = fixture.blobs.size;
    const distinctBlobs = new Set(fixture.blobs.values()).size;
    const textBlobs = distinctBlobs - 1;
    expect(first.stages[0].rowsWritten).toBe(
      fileCount +
        distinctBlobs +
        textBlobs +
        after1.symbols.length +
        after1.functions.length +
        after1.imports.length +
        after1.fingerprints.length +
        after1.todos.length +
        after1.sqlStatements.length +
        after1.typeRefs.length +
        after1.calls.length,
    );
    expect(after1.sqlStatements.map((s) => [s.operation, s.table_name])).toEqual([['create_table', 'users']]);
  });

  it("reports real n / total 'Parsing files' progress in files", () => {
    run();
    const progress = events.filter((e) => e.type === WORKER_MSG.STAGE_PROGRESS && e.total !== null);
    const total = fixture.blobs.size;
    expect(progress.length).toBeGreaterThan(0);
    const parsing = progress.filter((p) => /parsing files/i.test(p.message));
    expect(parsing.length).toBeGreaterThan(0);
    for (const p of parsing) {
      expect(p.unit).toBe('files');
      expect(p.total).toBe(total);
      expect(p.done).toBeGreaterThanOrEqual(0);
      expect(p.done).toBeLessThanOrEqual(total);
    }
    expect(progress.at(-1)).toMatchObject({ done: total, total });
  });

  it('uses the default (shared) grammar registry when none is injected', async () => {
    const { ensureGrammarsLoaded } = await import('../../../src/worker/parse/grammarLoader.js');
    await ensureGrammarsLoaded();
    const result = runPipeline({ db, stages: [extractFilesStage], post, startRun: startRun() });
    expect(result.status).toBe('done');
    expect(blobRow('src/sample.ts').parse_status).toBe('parsed');
    expect(blobRow('src/sample.py').parse_status).toBe('parsed');
  });
});

describe('pipeline worker · waits for grammars before a run', () => {
  class FakePort extends EventEmitter {
    constructor() {
      super();
      this.posted = [];
    }
    postMessage(msg) {
      this.posted.push(msg);
    }
    send(msg) {
      this.emit('message', { data: msg });
    }
  }

  it('defers START_RUN until the ready promise settles, then runs', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    try {
      let release;
      const ready = new Promise((resolve) => { release = resolve; });
      const port = new FakePort();
      attachWorker(port, { stages: [{ id: 'extract_files', label: 'Extract files', run: () => 0 }], ready });
      port.send({ type: WORKER_MSG.START_RUN, repoPath, repoId: repoId(repoPath), userDataDir, headSha: 'c'.repeat(40) });
      expect(port.posted).toEqual([]);
      release();
      await ready;
      await new Promise((r) => setImmediate(r));
      expect(port.posted.map((m) => m.type).at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    } finally {
      fs.rmSync(userDataDir, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
    }
  });
});
