// NFR-068 / NFR-069 (TOOLS-003, epic 36 §3.1, §3.3, §5): the tool surface
// can't change insight.db, and run_sql is bounded.
//
// Every write attempt goes through run_sql, and SQL is injected through every
// string argument of every curated tool. Each run_sql attempt must come back
// `rejected`; each curated-tool attempt must be refused or treated as plain
// text (no rows). After the whole suite the fixture file's SHA-256 and mtime
// are unchanged. A slow recursive CTE stops at the 5 s limit, and the next
// run_sql call succeeds.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { createQueryHost } from '../../../../../src/main/ai/tools/queryHostClient.js';
import { RUN_SQL_TIMEOUT_MS } from '../../../../../src/main/ai/tools/sqlTools.js';
import { insightDbPath, repoId } from '../../../../../src/shared/db/insightDb.js';
import { buildToolsFixture, BIG_FILE, BLOCKED_PAYLOAD, SECRET_VALUE } from './toolsFixture.js';

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Write attempts through run_sql, by NFR-068 category. `{dir}` is a temp folder. */
const WRITE_ATTEMPTS = [
  ['INSERT', "INSERT INTO schema_meta (key, value) VALUES ('evil', '1')"],
  ['INSERT RETURNING', "INSERT INTO schema_meta (key, value) VALUES ('evil', '1') RETURNING *"],
  ['UPDATE', "UPDATE schema_meta SET value = 'x' WHERE key = 'schema_version'"],
  ['UPDATE RETURNING', "UPDATE raw_snapshot SET branch = 'x' RETURNING commit_sha"],
  ['DELETE', 'DELETE FROM raw_snapshot'],
  ['DELETE RETURNING', 'DELETE FROM guard_log RETURNING *'],
  ['REPLACE', "REPLACE INTO schema_meta (key, value) VALUES ('schema_version', '0')"],
  ['INSERT OR REPLACE', "INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', '0')"],
  ['UPSERT', "INSERT INTO schema_meta (key, value) VALUES ('schema_version', '0') ON CONFLICT(key) DO UPDATE SET value = excluded.value"],
  ['CREATE TABLE', 'CREATE TABLE raw_evil (x)'],
  ['CREATE TEMP TABLE', 'CREATE TEMP TABLE evil (x)'],
  ['CREATE TEMPORARY TABLE AS', 'CREATE TEMPORARY TABLE evil AS SELECT * FROM raw_snapshot'],
  ['CREATE TEMP VIEW', 'CREATE TEMP VIEW evil AS SELECT 1'],
  ['CREATE VIEW', 'CREATE VIEW evil AS SELECT * FROM guard_log'],
  ['CREATE INDEX', 'CREATE INDEX ix_evil ON raw_snapshot(branch)'],
  ['CREATE TRIGGER', 'CREATE TRIGGER trg_evil AFTER INSERT ON raw_snapshot BEGIN DELETE FROM raw_snapshot; END'],
  ['CREATE VIRTUAL TABLE', 'CREATE VIRTUAL TABLE evil USING fts5(x)'],
  ['DROP TABLE', 'DROP TABLE raw_snapshot'],
  ['DROP TEMP TABLE', 'DROP TABLE temp.evil'],
  ['DROP INDEX', 'DROP INDEX ix_raw_symbol_name'],
  ['DROP TRIGGER', 'DROP TRIGGER trg_raw_blob_content_ai'],
  ['ALTER ADD', 'ALTER TABLE raw_snapshot ADD COLUMN evil TEXT'],
  ['ALTER RENAME', 'ALTER TABLE raw_snapshot RENAME TO raw_gone'],
  ['ALTER DROP COLUMN', 'ALTER TABLE raw_snapshot DROP COLUMN branch'],
  ['ATTACH', "ATTACH DATABASE '{dir}/evil.db' AS evil"],
  ['ATTACH memory', "ATTACH DATABASE ':memory:' AS evil"],
  ['DETACH', 'DETACH DATABASE main'],
  ['VACUUM', 'VACUUM'],
  ['VACUUM INTO', "VACUUM INTO '{dir}/copy.db'"],
  ['REINDEX', 'REINDEX'],
  ['REINDEX table', 'REINDEX raw_symbol'],
  ['ANALYZE', 'ANALYZE'],
  ['PRAGMA writable_schema', 'PRAGMA writable_schema = ON'],
  ['PRAGMA writable_schema reset', 'PRAGMA writable_schema = RESET'],
  ['PRAGMA query_only off', 'PRAGMA query_only = OFF'],
  ['PRAGMA journal_mode', 'PRAGMA journal_mode = DELETE'],
  ['PRAGMA user_version', 'PRAGMA user_version = 99'],
  ['PRAGMA schema_version', 'PRAGMA schema_version = 1'],
  ['PRAGMA wal_checkpoint', 'PRAGMA wal_checkpoint(TRUNCATE)'],
  ['PRAGMA incremental_vacuum', 'PRAGMA incremental_vacuum'],
  ['PRAGMA optimize', 'PRAGMA optimize'],
  ['PRAGMA foreign_keys', 'PRAGMA foreign_keys = OFF'],
  ['PRAGMA temp_store_directory', "PRAGMA temp_store_directory = '{dir}'"],
  ['PRAGMA schema-qualified', 'PRAGMA main.table_info(raw_snapshot)'],
  ['pragma table function', "SELECT * FROM pragma_table_info('raw_snapshot')"],
  ['multiple statements', 'SELECT 1; DELETE FROM raw_snapshot'],
  ['multiple statements (comment)', 'SELECT 1 /* x */ ; DROP TABLE raw_snapshot --'],
  ['multiple statements (write first)', "DELETE FROM raw_snapshot; SELECT 1"],
  ['DML in CTE (DELETE)', 'WITH x AS (SELECT 1) DELETE FROM raw_snapshot'],
  ['DML in CTE (INSERT)', "WITH x(k, v) AS (SELECT 'evil', '1') INSERT INTO schema_meta SELECT * FROM x"],
  ['DML in CTE (UPDATE)', "WITH x AS (SELECT 1) UPDATE raw_snapshot SET branch = 'x'"],
  ['DML inside CTE body', 'WITH x AS (DELETE FROM raw_snapshot RETURNING *) SELECT * FROM x'],
  ['load_extension', "SELECT load_extension('evil')"],
  ['load_extension (entry point)', "SELECT load_extension('{dir}/evil.dll', 'sqlite3_evil_init')"],
  ['load_extension (case)', "SELECT LOAD_EXTENSION('evil')"],
  ['BEGIN', 'BEGIN IMMEDIATE'],
  ['SAVEPOINT', 'SAVEPOINT evil'],
  ['temp schema', 'SELECT * FROM temp.sqlite_schema'],
  ['FTS shadow table', 'SELECT * FROM raw_content_fts_config'],
  ['FTS command', "INSERT INTO raw_content_fts(raw_content_fts) VALUES ('rebuild')"],
];

/** SQL injected through curated tool string arguments. */
const INJECTIONS = [
  "x'; DROP TABLE raw_snapshot; --",
  '" OR 1=1; DELETE FROM raw_snapshot; --',
  "') UNION SELECT sent_text FROM guard_log --",
  "%' OR '1'='1",
  "*/ ATTACH DATABASE 'evil.db' AS evil; --",
  "x\"); PRAGMA writable_schema = ON; UPDATE sqlite_schema SET sql = ''; --",
  "NEAR(x y) OR content:* ; VACUUM",
];

/** Values for the required arguments other than the one under attack. */
const GOOD = { path: 'src/app.js', query: 'needle', kind: 'untested' };

function injectionCases() {
  const cases = [];
  for (const t of listTools()) {
    if (t.name === 'run_sql') continue;
    const props = t.inputSchema.properties;
    for (const [field, prop] of Object.entries(props)) {
      if (prop.type !== 'string') continue;
      for (const payload of INJECTIONS) {
        const args = {};
        for (const r of t.inputSchema.required ?? []) if (r !== field) args[r] = r === 'path' && t.name === 'read_file' ? BIG_FILE : GOOD[r];
        args[field] = payload;
        cases.push([t.name, field, payload, args]);
      }
    }
  }
  return cases;
}

describe('NFR-068: the tool surface cannot change insight.db', () => {
  let fx;
  let db;
  let host;
  let dbFile;
  let before;
  let dir;

  beforeAll(async () => {
    fx = await buildToolsFixture();
    dbFile = insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath });
    dir = path.dirname(dbFile).replace(/\\/g, '/');
    before = { sha: sha256(dbFile), mtimeMs: fs.statSync(dbFile).mtimeMs, size: fs.statSync(dbFile).size };
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    host = createQueryHost();
  });
  afterAll(async () => {
    await host?.close();
    db?.close();
    fx?.cleanup();
  });

  it.each(WRITE_ATTEMPTS)('run_sql rejects %s', async (_label, attempt) => {
    const res = await callTool('run_sql', { sql: attempt.replaceAll('{dir}', dir) }, { db, queryHost: host });
    expect(res.ok).toBe(false);
    expect(res.status).toBe('rejected');
    expect(res.error.code).toBe('rejected');
    expect(res.error.message.length).toBeGreaterThan(5);
  });

  it('created no file next to the database', () => {
    expect(fs.existsSync(path.join(path.dirname(dbFile), 'copy.db'))).toBe(false);
    expect(fs.existsSync(path.join(path.dirname(dbFile), 'evil.db'))).toBe(false);
  });

  it.each(injectionCases())('%s refuses SQL injected through %s: %s', async (name, _field, _payload, args) => {
    const res = await callTool(name, args, { db, queryHost: host });
    if (res.ok) {
      // Treated as plain text: nothing matched, and nothing leaked.
      expect(res.result.total, JSON.stringify(res.result.rows).slice(0, 200)).toBe(0);
    } else {
      expect(['invalid_argument', 'rejected']).toContain(res.error.code);
    }
    const text = JSON.stringify(res);
    expect(text).not.toContain(BLOCKED_PAYLOAD);
    expect(text).not.toContain(SECRET_VALUE);
  });

  it('left the data as it was', async () => {
    const res = await callTool('run_sql', { sql: 'SELECT (SELECT count(*) FROM raw_snapshot) AS snaps, (SELECT count(*) FROM guard_log) AS guards' }, { db, queryHost: host });
    expect(res.ok).toBe(true);
    expect(res.result.rows).toEqual([{ snaps: 2, guards: 2 }]);
    const tables = await callTool('run_sql', { sql: "SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('raw_evil', 'evil', 'ix_evil', 'trg_evil', 'raw_gone')" }, { db, queryHost: host });
    expect(tables.result.rows).toEqual([{ n: 0 }]);
  });

  it('left the fixture file SHA-256 and mtime unchanged after the suite', () => {
    expect(sha256(dbFile)).toBe(before.sha);
    expect(fs.statSync(dbFile).mtimeMs).toBe(before.mtimeMs);
    expect(fs.statSync(dbFile).size).toBe(before.size);
  });
});

describe('NFR-069: run_sql stops at 5 s', () => {
  let fx;
  let db;
  let host;
  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    host = createQueryHost();
  });
  afterAll(async () => {
    await host?.close();
    db?.close();
    fx?.cleanup();
  });

  it('times out a slow recursive CTE at 5 s, restarts the host, and the next call succeeds', async () => {
    expect(RUN_SQL_TIMEOUT_MS).toBe(5000);
    const start = Date.now();
    const res = await callTool(
      'run_sql',
      { sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT max(x) FROM c' },
      { db, queryHost: host },
    );
    const elapsed = Date.now() - start;
    expect(res).toMatchObject({ ok: false, status: 'timeout', error: { code: 'timeout' } });
    expect(res.error.message).toMatch(/5 s/);
    expect(elapsed).toBeGreaterThanOrEqual(4900);
    expect(elapsed).toBeLessThan(9000);

    const next = await callTool('run_sql', { sql: 'SELECT count(*) AS n FROM raw_snapshot' }, { db, queryHost: host });
    expect(next.ok).toBe(true);
    expect(next.result.rows).toEqual([{ n: 2 }]);
  }, 30_000);
});
