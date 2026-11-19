// Extract files → raw_sql_statement and Transform → metric_sql_table /
// metric_sql_column / metric_sql_relation (CDIAG-002, FR-106, FR-107) on a
// fixture git repo of two commits: Postgres migrations (tests/fixtures/sql/postgres),
// a vendored SQL file that must not reach the effective schema, and a second
// commit whose new migration drops a table.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/sql');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

const INIT = read('postgres/001_init.sql');
const CHANGES = read('postgres/002_changes.sql');
const FILES_1 = {
  'db/migrations/001_init.sql': INIT,
  'db/migrations/002_changes.sql': CHANGES,
  'node_modules/somelib/schema.sql': 'CREATE TABLE vendored_table (id int PRIMARY KEY);\n',
  'src/app.js': 'export const x = 1;\n',
};
const DROP_PROJECTS = '-- Drop projects again.\nDROP TABLE projects;\n';

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-sql-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  const write = (files) => {
    for (const [rel, content] of Object.entries(files)) {
      fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
  };
  write(FILES_1);
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('first');
  const first = (await git.revparse(['HEAD'])).trim();
  write({ 'db/migrations/003_drop.sql': DROP_PROJECTS });
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('second');
  const second = (await git.revparse(['HEAD'])).trim();
  const blobOf = async (sha, p) => (await git.raw(['rev-parse', `${sha}:${p}`])).trim();
  return { dir, first, second, blobOf };
}

describe('SQL DDL through Extract files and Transform', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  let run1;
  let run2;
  let blobs;
  let transformResults;

  const runAt = (headSha) =>
    runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        {
          id: 'transform',
          label: 'Transform',
          run: (ctx) => {
            const r = transformCommit(ctx);
            transformResults.push(r);
            return r;
          },
        },
      ],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha, branch: 'main' },
    });

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'sql'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    transformResults = [];
    run1 = runAt(fixture.first);
    run2 = runAt(fixture.second);
    blobs = {
      init: await fixture.blobOf(fixture.first, 'db/migrations/001_init.sql'),
      changes: await fixture.blobOf(fixture.first, 'db/migrations/002_changes.sql'),
      drop: await fixture.blobOf(fixture.second, 'db/migrations/003_drop.sql'),
    };
  });
  afterAll(() => {
    if (db?.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  const statementsOf = (blobSha) =>
    db
      .prepare('SELECT ordinal, line, operation, schema_name, table_name, detail FROM raw_sql_statement WHERE blob_sha = ? ORDER BY ordinal')
      .all(blobSha);
  const tablesAt = (sha) => db.prepare('SELECT table_name FROM metric_sql_table WHERE commit_sha = ? ORDER BY table_name').pluck().all(sha);

  it('bumps EXTRACT_VERSION so existing databases re-parse their SQL', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(2); // 2 = SQL DDL; later tickets bump it again
  });

  it('runs both stages to done for both commits', () => {
    expect(run1.status).toBe('done');
    expect(run2.status).toBe('done');
  });

  it('writes CREATE TABLE columns and foreign keys to raw_sql_statement with blob, ordinal and line', () => {
    const rows = statementsOf(blobs.init);
    expect(rows.map((r) => [r.ordinal, r.operation, r.schema_name, r.table_name])).toEqual([
      [0, 'create_table', 'public', 'organisations'],
      [1, 'create_table', null, 'users'],
      [2, 'create_table', null, 'audit_log'],
    ]);
    expect(rows[1].line).toBe(lineOf(INIT, 'CREATE TABLE IF NOT EXISTS "users"'));
    const users = JSON.parse(rows[1].detail);
    expect(users.columns.find((c) => c.name === 'email')).toMatchObject({ type: 'character varying(255)', notNull: true });
    expect(users.constraints.find((c) => c.kind === 'foreign_key')).toMatchObject({
      columns: ['org_id'],
      references: { table: 'organisations', columns: ['id'] },
    });
    const audit = JSON.parse(rows[2].detail);
    expect(audit.columns.find((c) => c.name === 'user_id').references).toMatchObject({ table: 'users' });
  });

  it('writes ALTER TABLE and DROP TABLE statements and counts the one that does not parse', () => {
    const rows = statementsOf(blobs.changes);
    expect(rows.map((r) => r.operation)).toEqual([
      'add_column',
      'drop_column',
      'alter_column',
      'alter_column',
      'drop_constraint',
      'add_constraint',
      'create_table',
      'add_constraint',
      'drop_table',
      'rename_column',
      'unparsed',
    ]);
    const drop = rows.find((r) => r.operation === 'drop_table');
    expect(drop).toMatchObject({ table_name: 'audit_log', line: lineOf(CHANGES, 'DROP TABLE audit_log') });
    const notParsed = db
      .prepare("SELECT blob_sha, count(*) AS n FROM raw_sql_statement WHERE operation = 'unparsed' GROUP BY blob_sha")
      .all();
    expect(notParsed).toEqual([{ blob_sha: blobs.changes, n: 1 }]);
  });

  it('writes the effective schema of each commit, without vendored SQL', () => {
    expect(tablesAt(fixture.first)).toEqual(['organisations', 'projects', 'users']);
    const cols = db
      .prepare(
        `SELECT column_name, position, data_type, is_primary_key, is_unique, is_not_null
         FROM metric_sql_column WHERE commit_sha = ? AND table_name = 'users' ORDER BY position`,
      )
      .all(fixture.first)
      .map((c) => [c.column_name, c.position, c.data_type, c.is_primary_key, c.is_unique, c.is_not_null]);
    expect(cols).toEqual([
      ['id', 1, 'uuid', 1, 0, 1],
      ['org_id', 2, 'integer', 0, 0, 1],
      ['email', 3, 'character varying(255)', 0, 0, 1],
      ['handle', 4, 'varchar(50)', 0, 1, 1],
      ['tags', 5, 'text[]', 0, 0, 0],
      ['updated_at', 6, 'timestamptz', 0, 0, 0],
    ]);
    const rels = db
      .prepare(
        `SELECT from_table, from_columns, to_table, to_columns, is_resolved, constraint_name
         FROM metric_sql_relation WHERE commit_sha = ? ORDER BY relation_id`,
      )
      .all(fixture.first);
    expect(rels).toEqual([
      { from_table: 'projects', from_columns: '["owner_id"]', to_table: 'users', to_columns: '["id"]', is_resolved: 1, constraint_name: 'projects_owner_fk' },
      { from_table: 'users', from_columns: '["org_id"]', to_table: 'organisations', to_columns: '["id"]', is_resolved: 1, constraint_name: 'users_org_fk' },
    ]);
  });

  it('points each table, column and relation at the statement that last defined it', () => {
    const check = (table) =>
      db
        .prepare(
          `SELECT m.path, m.line, s.line AS stmt_line, t.path AS stmt_path
           FROM ${table} m
           JOIN raw_sql_statement s ON s.id = m.statement_id
           JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = m.commit_sha
           WHERE m.commit_sha = ?`,
        )
        .all(fixture.first);
    for (const table of ['metric_sql_table', 'metric_sql_column', 'metric_sql_relation']) {
      const rows = check(table);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.stmt_path).toBe(r.path);
    }
    const handle = db
      .prepare(
        `SELECT c.path, c.line, s.operation FROM metric_sql_column c JOIN raw_sql_statement s ON s.id = c.statement_id
         WHERE c.commit_sha = ? AND c.table_name = 'users' AND c.column_name = 'handle'`,
      )
      .get(fixture.first);
    expect(handle).toEqual({ path: 'db/migrations/002_changes.sql', line: lineOf(CHANGES, 'RENAME COLUMN'), operation: 'rename_column' });
  });

  it('drops a table in a later commit without touching the earlier commit', () => {
    expect(tablesAt(fixture.second)).toEqual(['organisations', 'users']);
    expect(tablesAt(fixture.first)).toEqual(['organisations', 'projects', 'users']);
    const rels = db.prepare('SELECT from_table FROM metric_sql_relation WHERE commit_sha = ?').pluck().all(fixture.second);
    expect(rels).toEqual(['users']);
    expect(statementsOf(blobs.drop).map((r) => [r.ordinal, r.operation, r.table_name, r.line])).toEqual([[0, 'drop_table', 'projects', 2]]);
  });

  it('reports the SQL statement counts in the transform stats', () => {
    expect(transformResults[0].stats.sql).toMatchObject({ unparsed: 1, tables: 3, relations: 2, unresolvedRelations: 0 });
    expect(transformResults[1].stats.sql).toMatchObject({ unparsed: 1, tables: 2, relations: 1 });
  });

  it('is idempotent on re-run, reusing the stored statements', () => {
    const snapshot = () => ({
      statements: db.prepare('SELECT blob_sha, ordinal, line, operation, table_name, detail FROM raw_sql_statement ORDER BY blob_sha, ordinal').all(),
      columns: db.prepare('SELECT * FROM metric_sql_column WHERE commit_sha = ? ORDER BY table_name, position').all(fixture.second),
    });
    const before = snapshot();
    const extractRows = (r) => r.stages.find((s) => s.stage === 'extract_files').rowsWritten;
    const again = runAt(fixture.second);
    expect(again.status).toBe('done');
    expect(snapshot()).toEqual(before);
    expect(extractRows(again)).toBe(extractRows(run2));
    const sqlRows = db
      .prepare('SELECT count(*) FROM raw_sql_statement s JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha WHERE t.commit_sha = ?')
      .pluck()
      .get(fixture.second);
    expect(sqlRows).toBeGreaterThan(0);
  });
});
