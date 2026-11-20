// Extract files writes call sites (CALLG-001, epic 19 FR-128): raw_call rows
// (blob, caller symbol, callee name, receiver text, kind, line) for every call
// inside a function or method in TS, TSX, JS and Python, and (CALLG-002) in
// Java, C#, Go and Rust. Module-level calls
// are skipped. Re-running is idempotent and the rows count towards
// rows_written, also when a later run reuses the blob. EXTRACT_VERSION is
// bumped so existing databases are re-parsed once.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/calls');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'src/calls.ts': read('calls.ts'),
  'src/calls.tsx': read('calls.tsx'),
  'src/calls.js': read('calls.js'),
  'src/calls.py': read('calls.py'),
  // CALLG-002: Java, C#, Go and Rust
  'src/Calls.java': read('Calls.java'),
  'src/Calls.cs': read('Calls.cs'),
  'src/calls.go': read('calls.go'),
  'src/calls.rs': read('calls.rs'),
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-calls-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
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

describe('extractFiles · raw_call (FR-128)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust'] });
  });
  afterAll(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  const callsOf = (p, qualifiedName) =>
    db
      .prepare(
        `SELECT c.kind, c.receiver_text AS receiver, c.callee_name AS callee, c.line FROM raw_call c
         JOIN raw_symbol s ON s.id = c.caller_symbol_id
         WHERE c.blob_sha = ? AND s.qualified_name = ? ORDER BY c.id`,
      )
      .all(repo.blobs.get(p), qualifiedName);

  it('bumps EXTRACT_VERSION past the infrastructure version so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(6); // 6 = call sites; later tickets bump it again
  });

  it('creates raw_call with blob, caller symbol, callee name, receiver text, kind and line', () => {
    const cols = db.prepare("SELECT name FROM pragma_table_info('raw_call')").all().map((r) => r.name);
    expect(cols).toEqual(expect.arrayContaining(['blob_sha', 'caller_symbol_id', 'callee_name', 'receiver_text', 'kind', 'line']));
  });

  it('writes each call site against its caller symbol, for every language', () => {
    expect(run().status).toBe('done');
    for (const [p, cls] of [['src/calls.ts', 'Service'], ['src/calls.js', 'Service'], ['src/calls.tsx', 'Panel'], ['src/calls.py', 'Service']]) {
      const self = p.endsWith('.py') ? 'self' : 'this';
      const load = callsOf(p, `${cls}.load`);
      expect(load).toContainEqual(expect.objectContaining({ kind: 'method', receiver: self, callee: 'validate' }));
      expect(load).toContainEqual(expect.objectContaining({ kind: 'call', receiver: null, callee: 'helper' }));
      expect(load.find((c) => c.callee === 'find')).toMatchObject({ kind: 'await', receiver: `${self}.${cls === 'Panel' ? 'store' : 'repo'}` });
      expect(callsOf(p, 'factorial')).toEqual([expect.objectContaining({ kind: 'call', callee: 'factorial', receiver: null })]);
      expect(callsOf(p, 'outer.inner').map((c) => c.callee)).toEqual(['compute']);
    }
    expect(callsOf('src/calls.ts', 'Service.load')).toContainEqual(expect.objectContaining({ kind: 'new', callee: 'Item' }));
    // module-level calls have no caller and are skipped
    expect(db.prepare("SELECT count(*) AS n FROM raw_call WHERE callee_name IN ('setup', 'require')").get().n).toBe(0);
  });

  it('writes call sites for Java, C#, Go and Rust with the same fields and kinds (CALLG-002)', () => {
    expect(run().status).toBe('done');
    const java = callsOf('src/Calls.java', 'Service.load');
    expect(java).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 'this.repo', callee: 'find' }));
    expect(java).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 'Objects', callee: 'hash' }));
    expect(java).toContainEqual(expect.objectContaining({ kind: 'new', receiver: null, callee: 'Item' }));
    const cs = callsOf('src/Calls.cs', 'App.Service.Load');
    expect(cs).toContainEqual(expect.objectContaining({ kind: 'await', receiver: '_repo', callee: 'FindAsync' }));
    expect(cs).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 'Helper', callee: 'Hash' }));
    expect(cs).toContainEqual(expect.objectContaining({ kind: 'new', receiver: null, callee: 'Item' }));
    const go = callsOf('src/calls.go', 'Service.Load');
    expect(go).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 's.repo', callee: 'Find' }));
    expect(go).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 'strings', callee: 'ToUpper' }));
    expect(go).toContainEqual(expect.objectContaining({ kind: 'new', receiver: null, callee: 'Item' }));
    const rs = callsOf('src/calls.rs', 'Service.load');
    expect(rs).toContainEqual(expect.objectContaining({ kind: 'await', receiver: 'self.repo', callee: 'find' }));
    expect(rs).toContainEqual(expect.objectContaining({ kind: 'method', receiver: 'Item', callee: 'key_for' }));
    expect(rs).toContainEqual(expect.objectContaining({ kind: 'new', receiver: null, callee: 'Item' }));
    for (const [p, name] of [['src/Calls.java', 'Service.factorial'], ['src/Calls.cs', 'App.Service.Factorial'], ['src/calls.go', 'factorial'], ['src/calls.rs', 'factorial']]) {
      expect(callsOf(p, name)).toEqual([expect.objectContaining({ kind: 'call', receiver: null, callee: name.split('.').pop() })]);
    }
  });

  it('is idempotent and counts raw_call rows in rows_written, also when the blobs are reused', () => {
    const first = run();
    const snapshot = () =>
      db
        .prepare(
          `SELECT c.blob_sha, s.qualified_name, c.kind, c.receiver_text, c.callee_name, c.line FROM raw_call c
           JOIN raw_symbol s ON s.id = c.caller_symbol_id ORDER BY c.blob_sha, c.line, c.callee_name`,
        )
        .all();
    const before = snapshot();
    expect(before.length).toBeGreaterThan(30);
    const callCount = db.prepare('SELECT count(*) AS n FROM raw_call').get().n;
    const others = db
      .prepare(
        `SELECT (SELECT count(*) FROM raw_tree_entry) + (SELECT count(*) FROM raw_blob) + (SELECT count(*) FROM raw_blob_content)
          + (SELECT count(*) FROM raw_symbol) + (SELECT count(*) FROM raw_function) + (SELECT count(*) FROM raw_type_ref)
          + (SELECT count(*) FROM raw_import) + (SELECT count(*) FROM raw_fingerprint) + (SELECT count(*) FROM raw_todo)
          + (SELECT count(*) FROM raw_sql_statement) AS n`,
      )
      .get().n;
    expect(first.stages[0].rowsWritten).toBe(others + callCount);
    const second = run();
    expect(snapshot()).toEqual(before);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
