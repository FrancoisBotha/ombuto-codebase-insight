// Extract files writes class members and type references (CDIAG-003, epic 17
// FR-108): raw_symbol rows of kind field / property with visibility and
// type_text, and raw_type_ref rows (blob, owning symbol, kind, target name as
// written, line). Re-running is idempotent and the rows count towards
// rows_written, also when a later run reuses the blob.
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

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/classes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'src/members.ts': read('members.ts'),
  'src/members.tsx': read('members.tsx'),
  'src/members.js': read('members.js'),
  'src/members.py': read('members.py'),
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-typeref-'));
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

describe('extractFiles · class members and raw_type_ref (FR-108)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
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
  const symbol = (p, qualifiedName, kind) =>
    db
      .prepare('SELECT * FROM raw_symbol WHERE blob_sha = ? AND qualified_name = ? AND (? IS NULL OR kind = ?) ORDER BY start_line LIMIT 1')
      .get(repo.blobs.get(p), qualifiedName, kind ?? null, kind ?? null);
  const refsOf = (symbolId) =>
    db.prepare('SELECT kind, target_name, line FROM raw_type_ref WHERE symbol_id = ? ORDER BY id').all(symbolId);

  it('bumps EXTRACT_VERSION past the SQL DDL version so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(3); // 3 = TS/JS/Python members; later tickets bump it again
  });

  it('writes field / property symbols with visibility and type_text', () => {
    expect(run().status).toBe('done');
    const car = symbol('src/members.ts', 'Car');
    expect(symbol('src/members.ts', 'Car.engine')).toMatchObject({ kind: 'field', parent_id: car.id, visibility: 'private', type_text: 'Engine' });
    expect(symbol('src/members.ts', 'Car.#secret')).toMatchObject({ kind: 'field', visibility: 'private', type_text: null });
    expect(symbol('src/members.ts', 'Car.speed')).toMatchObject({ kind: 'property', visibility: 'public', type_text: 'Speed' });
    expect(symbol('src/members.ts', 'Car.start')).toMatchObject({ kind: 'method', visibility: 'private', type_text: 'Promise<Status>' });
    expect(symbol('src/members.ts', 'build')).toMatchObject({ kind: 'function', visibility: null, type_text: 'Car<Spec>' });
    expect(symbol('src/members.js', 'Widget.size')).toMatchObject({ kind: 'field', visibility: 'public', type_text: null });
    expect(symbol('src/members.py', 'Account.history')).toMatchObject({ kind: 'field', visibility: 'public', type_text: 'list[Entry]' });
    expect(symbol('src/members.py', 'Account._audit')).toMatchObject({ kind: 'method', visibility: 'protected', type_text: null });
  });

  it('writes raw_type_ref rows with blob, owning symbol, kind, target name as written and line', () => {
    run();
    const car = symbol('src/members.ts', 'Car');
    expect(refsOf(car.id)).toEqual([
      { kind: 'extends', target_name: 'Vehicle', line: car.start_line },
      { kind: 'implements', target_name: 'Named', line: car.start_line },
      { kind: 'implements', target_name: 'Comparable', line: car.start_line },
    ]);
    const engine = symbol('src/members.ts', 'Car.engine');
    expect(refsOf(engine.id)).toEqual([{ kind: 'field_type', target_name: 'Engine', line: engine.start_line }]);
    const start = symbol('src/members.ts', 'Car.start');
    expect(refsOf(start.id)).toEqual([{ kind: 'return_type', target_name: 'Status', line: start.start_line }]);
    const header = symbol('src/members.tsx', 'Header');
    expect(refsOf(header.id).map((r) => [r.kind, r.target_name])).toEqual([
      ['extends', 'React.Component'],
      ['implements', 'Focusable'],
    ]);
    expect(refsOf(symbol('src/members.js', 'Panel').id).map((r) => r.target_name)).toEqual(['mixins.Layout']);
    expect(refsOf(symbol('src/members.py', 'Account').id).map((r) => [r.kind, r.target_name])).toEqual([
      ['extends', 'Base'],
      ['extends', 'models.Auditable'],
    ]);
    const row = db.prepare('SELECT blob_sha FROM raw_type_ref WHERE symbol_id = ?').get(engine.id);
    expect(row.blob_sha).toBe(repo.blobs.get('src/members.ts'));
    // JS has no annotations: its only references are extends
    const jsKinds = db.prepare('SELECT DISTINCT kind FROM raw_type_ref WHERE blob_sha = ?').all(repo.blobs.get('src/members.js'));
    expect(jsKinds).toEqual([{ kind: 'extends' }]);
  });

  it('is idempotent and counts raw_type_ref rows in rows_written, also when the blobs are reused', () => {
    const first = run();
    const snapshot = () => ({
      symbols: db.prepare('SELECT blob_sha, kind, qualified_name, visibility, type_text, start_line FROM raw_symbol ORDER BY blob_sha, start_line, qualified_name, kind').all(),
      refs: db
        .prepare(
          `SELECT r.blob_sha, s.qualified_name, r.kind, r.target_name, r.line FROM raw_type_ref r
           JOIN raw_symbol s ON s.id = r.symbol_id ORDER BY r.blob_sha, r.line, s.qualified_name, r.kind, r.target_name`,
        )
        .all(),
    });
    const before = snapshot();
    expect(before.refs.length).toBeGreaterThan(20);
    const typeRefCount = db.prepare('SELECT count(*) AS n FROM raw_type_ref').get().n;
    const others = db
      .prepare(
        `SELECT (SELECT count(*) FROM raw_tree_entry) + (SELECT count(*) FROM raw_blob) + (SELECT count(*) FROM raw_blob_content)
          + (SELECT count(*) FROM raw_symbol) + (SELECT count(*) FROM raw_function) + (SELECT count(*) FROM raw_import)
          + (SELECT count(*) FROM raw_fingerprint) + (SELECT count(*) FROM raw_todo) + (SELECT count(*) FROM raw_sql_statement)
          + (SELECT count(*) FROM raw_call) AS n`,
      )
      .get().n;
    expect(first.stages[0].rowsWritten).toBe(others + typeRefCount);
    // the second run reuses every blob (incremental extraction) and must report the same figure
    const second = run();
    expect(snapshot()).toEqual(before);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
