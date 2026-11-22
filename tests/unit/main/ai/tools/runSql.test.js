// The guarded SQL tool and the schema description (TOOLS-003, epic 36 §3.3,
// FR-200): run_sql accepts one read-only statement (or an allowlisted read
// pragma), checks every table it names against Schema.ddl and the enabled
// scopes, masks secret-bearing columns, runs in a query host child process
// that starts on the first run_sql call, and caps rows, cells and tokens.
// describe_schema returns the Schema.ddl tables, columns and layer rules in
// the enabled scopes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { createQueryHost } from '../../../../../src/main/ai/tools/queryHostClient.js';
import {
  RUN_SQL_DEFAULT_LIMIT,
  RUN_SQL_MAX_LIMIT,
  RUN_SQL_CELL_MAX_CHARS,
  RUN_SQL_MAX_TOKENS,
  RUN_SQL_TIMEOUT_MS,
  READ_PRAGMAS,
} from '../../../../../src/main/ai/tools/sqlTools.js';
import { estimatePromptTokens } from '../../../../../src/main/ai/snippetBudget.js';
import { buildToolsFixture, COMMIT_A, SECRET_VALUE, BLOCKED_PAYLOAD } from './toolsFixture.js';

/** Rows of `n` numbers from a recursive CTE (no table named). */
const series = (n, select = 'i') =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n}) SELECT ${select} FROM n`;

describe('run_sql and describe_schema', () => {
  let fx;
  let db;
  let host;
  const sql = (query, extra = {}, ctx = {}) => callTool('run_sql', { sql: query, ...extra }, { db, queryHost: host, ...ctx });
  const ok = async (query, extra, ctx) => {
    const res = await sql(query, extra, ctx);
    if (!res.ok) throw new Error(`run_sql ${query}: ${res.error.message}`);
    return res.result;
  };
  const rejected = async (query, ctx) => {
    const res = await sql(query, {}, ctx);
    expect(res.ok, query).toBe(false);
    expect(res.status, query).toBe('rejected');
    expect(res.error.code, query).toBe('rejected');
    expect(typeof res.error.message).toBe('string');
    expect(res.error.message.length).toBeGreaterThan(5);
    return res.error.message;
  };

  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    host = createQueryHost();
  });
  afterAll(async () => {
    await host.close();
    db.close();
    fx.cleanup();
  });

  it('lists describe_schema and run_sql as always-available tools', () => {
    const names = listTools([]).map((t) => t.name);
    expect(names).toContain('describe_schema');
    expect(names).toContain('run_sql');
    const run = listTools().find((t) => t.name === 'run_sql');
    expect(run.inputSchema.required).toEqual(['sql']);
    expect(run.inputSchema.properties.limit).toMatchObject({ type: 'integer', minimum: 1, maximum: RUN_SQL_MAX_LIMIT });
    expect(run.rowCap).toBe(RUN_SQL_MAX_LIMIT);
  });

  describe('the query host (starts on the first run_sql call)', () => {
    it('has no child process until run_sql runs, then runs it in a child', async () => {
      const lazy = createQueryHost();
      try {
        expect(lazy.pid).toBeNull();
        await callTool('list_risks', {}, { db, queryHost: lazy });
        await callTool('describe_schema', {}, { db, queryHost: lazy });
        expect(lazy.pid).toBeNull();
        const res = await callTool('run_sql', { sql: 'SELECT 1 AS one' }, { db, queryHost: lazy });
        expect(res.ok).toBe(true);
        expect(res.result.rows).toEqual([{ one: 1 }]);
        expect(typeof lazy.pid).toBe('number');
        expect(lazy.pid).not.toBe(process.pid);
      } finally {
        await lazy.close();
      }
      expect(lazy.pid).toBeNull();
    });

    it('has a 5 s limit', () => {
      expect(RUN_SQL_TIMEOUT_MS).toBe(5000);
    });

    it('kills and restarts the child on timeout and returns timeout', async () => {
      const quick = createQueryHost({ timeoutMs: 300 });
      try {
        expect((await callTool('run_sql', { sql: 'SELECT 1 AS x' }, { db, queryHost: quick })).ok).toBe(true);
        const first = quick.pid;
        const res = await callTool(
          'run_sql',
          { sql: 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c' },
          { db, queryHost: quick },
        );
        expect(res).toMatchObject({ ok: false, status: 'timeout', error: { code: 'timeout' } });
        expect(quick.pid).not.toBe(first);
        const again = await callTool('run_sql', { sql: 'SELECT 2 AS x' }, { db, queryHost: quick });
        expect(again.ok).toBe(true);
        expect(again.result.rows).toEqual([{ x: 2 }]);
      } finally {
        await quick.close();
      }
    });
  });

  describe('statement checks', () => {
    it('runs a SELECT over Schema.ddl tables and returns { commit, rows, total, truncated, columns }', async () => {
      const r = await ok('SELECT commit_sha, analysed_at FROM raw_snapshot ORDER BY analysed_at DESC');
      expect(r.commit).toBe(COMMIT_A);
      expect(r.rows[0].commit_sha).toBe(COMMIT_A);
      expect(r.total).toBe(2);
      expect(r.truncated).toBe(false);
      expect(r.columns).toEqual(['commit_sha', 'analysed_at']);
    });

    it('binds @commit to the analysed commit', async () => {
      const r = await ok('SELECT commit_sha FROM raw_snapshot WHERE commit_sha = @commit');
      expect(r.rows).toEqual([{ commit_sha: COMMIT_A }]);
    });

    it('reads sqlite_schema', async () => {
      const r = await ok("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'raw_snapshot'");
      expect(r.rows).toEqual([{ name: 'raw_snapshot' }]);
    });

    it('accepts exactly one statement', async () => {
      expect(await rejected('SELECT 1; SELECT 2')).toMatch(/one statement/i);
    });

    it('requires a read-only statement', async () => {
      expect(await rejected('DELETE FROM raw_snapshot')).toMatch(/read-only|SELECT/i);
      expect(await rejected("INSERT INTO schema_meta (key, value) VALUES ('a', 'b') RETURNING *")).toMatch(/read-only|SELECT/i);
    });

    it('allows only the read pragmas', async () => {
      expect(READ_PRAGMAS).toEqual(['table_info', 'table_xinfo', 'index_list', 'index_info', 'foreign_key_list']);
      const r = await ok('PRAGMA table_info(raw_snapshot)');
      expect(r.rows.map((c) => c.name)).toContain('commit_sha');
      expect((await ok("PRAGMA index_list('raw_symbol')")).rows.length).toBeGreaterThan(0);
      expect((await ok('PRAGMA index_info(ix_raw_symbol_name)')).rows.map((c) => c.name)).toEqual(['name']);
      expect((await ok('PRAGMA foreign_key_list(raw_tree_entry)')).rows.length).toBeGreaterThan(0);
      expect((await ok('PRAGMA table_xinfo(raw_snapshot)')).rows.length).toBeGreaterThan(0);
      expect(await rejected('PRAGMA journal_mode')).toMatch(/PRAGMA/);
      expect(await rejected('PRAGMA user_version')).toMatch(/PRAGMA/);
      expect(await rejected("SELECT * FROM pragma_table_info('raw_snapshot')")).toMatch(/pragma/i);
    });

    it('rejects load_extension', async () => {
      expect(await rejected("SELECT load_extension('evil')")).toMatch(/load_extension/);
    });

    it('rejects a table outside Schema.ddl and sqlite_schema', async () => {
      expect(await rejected('SELECT * FROM raw_content_fts_data')).toMatch(/raw_content_fts_data/);
      expect(await rejected('SELECT * FROM no_such_table')).toMatch(/no_such_table/);
      expect(await rejected('PRAGMA table_info(raw_content_fts_idx)')).toMatch(/raw_content_fts_idx/);
    });

    it('rejects a syntax error with the reason', async () => {
      expect(await rejected('SELEKT 1')).toMatch(/syntax/i);
    });
  });

  describe('per-table scopes', () => {
    it.each([
      ['raw_blob_content', 'SELECT blob_sha FROM raw_blob_content', 'source'],
      ['raw_content_fts', "SELECT rowid FROM raw_content_fts WHERE raw_content_fts MATCH 'needle'", 'source'],
      ['ai_answer', 'SELECT question FROM ai_answer', 'ai'],
      ['guard_log', 'SELECT id FROM guard_log', 'ai'],
      ['raw_symbol', 'SELECT name FROM raw_symbol', 'raw'],
    ])('rejects a query naming %s when the %s scope is off, naming the table', async (table, query, scope) => {
      const on = ['metrics', 'raw', 'source', 'ai'].filter((s) => s !== scope);
      const msg = await rejected(query, { scopes: on });
      expect(msg).toContain(table);
      expect(msg).toContain(scope);
      // With the scope on it runs.
      expect((await sql(query)).ok, query).toBe(true);
    });

    it('checks the pragma argument too', async () => {
      expect(await rejected('PRAGMA table_info(ai_answer)', { scopes: ['metrics', 'raw', 'source'] })).toContain('ai_answer');
    });

    it('metric_* and report_* are always on', async () => {
      expect((await sql('SELECT count(*) AS n FROM metric_file', {}, { scopes: [] })).ok).toBe(true);
      expect((await sql('SELECT count(*) AS n FROM report_snapshot', {}, { scopes: [] })).ok).toBe(true);
    });
  });

  describe('secret masking', () => {
    it("masks the secret in file content, whatever the query's shape", async () => {
      for (const q of [
        'SELECT content FROM raw_blob_content',
        'SELECT upper(content) AS c, content || content AS d FROM raw_blob_content',
        `SELECT '${SECRET_VALUE}' AS literal`,
      ]) {
        const r = await ok(q);
        expect(JSON.stringify(r.rows).toUpperCase(), q).not.toContain(SECRET_VALUE);
      }
    });

    it('masks guard_log.sent_text in SELECT * and refuses to name it', async () => {
      const r = await ok('SELECT * FROM guard_log');
      expect(r.rows.length).toBe(2);
      expect(JSON.stringify(r.rows)).not.toContain(BLOCKED_PAYLOAD);
      expect(r.rows.every((row) => row.sent_text === null || row.sent_text === '[masked]')).toBe(true);
      expect(await rejected('SELECT sent_text FROM guard_log')).toMatch(/sent_text/);
      expect(await rejected("SELECT id FROM guard_log WHERE sent_text LIKE 'BLOCKED%'")).toMatch(/sent_text/);
      expect(JSON.stringify((await sql('SELECT g.* FROM (SELECT * FROM guard_log) AS g')).result?.rows ?? [])).not.toContain(BLOCKED_PAYLOAD);
    });

    it('refuses compound selects and computed columns over a masked table', async () => {
      await rejected('SELECT 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 UNION ALL SELECT * FROM guard_log');
      await rejected('SELECT * FROM raw_snapshot UNION ALL SELECT * FROM guard_log');
    });
  });

  describe('caps', () => {
    it('returns 100 rows by default and at most 500', async () => {
      expect(RUN_SQL_DEFAULT_LIMIT).toBe(100);
      const d = await ok(series(700));
      expect(d.rows.length).toBe(100);
      expect(d.total).toBe(700);
      expect(d.truncated).toBe(true);
      const m = await ok(series(700), { limit: 500 });
      expect(m.rows.length).toBe(500);
      expect(m.truncated).toBe(true);
      const small = await ok(series(5), { limit: 500 });
      expect(small.rows.length).toBe(5);
      expect(small.truncated).toBe(false);
      const over = await sql(series(5), { limit: 501 });
      expect(over).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'limit' } });
    });

    it('cuts cells at 2,000 characters and reports truncated', async () => {
      expect(RUN_SQL_CELL_MAX_CHARS).toBe(2000);
      const r = await ok("SELECT hex(zeroblob(3000)) AS pad, 'short' AS s");
      expect(r.rows[0].pad.length).toBeLessThanOrEqual(2000);
      expect(r.rows[0].s).toBe('short');
      expect(r.truncated).toBe(true);
    });

    it('caps the result at 6,000 estimated tokens', async () => {
      expect(RUN_SQL_MAX_TOKENS).toBe(6000);
      const r = await ok(series(400, 'i, hex(zeroblob(900)) AS pad'), { limit: 400 });
      expect(r.rows.length).toBeGreaterThan(0);
      expect(r.rows.length).toBeLessThan(400);
      expect(r.total).toBe(400);
      expect(r.truncated).toBe(true);
      expect(estimatePromptTokens([{ role: 'tool', content: JSON.stringify(r.rows) }])).toBeLessThanOrEqual(6000);
    });
  });

  describe('describe_schema', () => {
    const describeSchema = async (scopes) => {
      const res = await callTool('describe_schema', {}, { db, scopes });
      if (!res.ok) throw new Error(res.error.message);
      return res.result;
    };

    it('returns the Schema.ddl tables with their columns, layer and scope, and the layer rules', async () => {
      const r = await describeSchema();
      const byName = new Map(r.rows.map((t) => [t.table, t]));
      expect(r.total).toBe(r.rows.length);
      expect(r.truncated).toBe(false);
      const snap = byName.get('raw_snapshot');
      expect(snap).toMatchObject({ layer: 'raw', scope: 'raw' });
      expect(snap.columns.map((c) => c.name)).toEqual(['commit_sha', 'branch', 'committed_at', 'analysed_at', 'history_since']);
      expect(snap.columns[0]).toMatchObject({ name: 'commit_sha', type: 'TEXT' });
      expect(byName.get('metric_file')).toMatchObject({ layer: 'metric', scope: 'metrics' });
      expect(byName.get('report_snapshot')).toMatchObject({ layer: 'report', scope: 'metrics' });
      expect(byName.get('raw_blob_content')).toMatchObject({ layer: 'raw', scope: 'source' });
      expect(byName.get('raw_content_fts')).toMatchObject({ layer: 'raw', scope: 'source' });
      expect(byName.get('raw_content_fts').columns.map((c) => c.name)).toEqual(['content']);
      expect(byName.get('ai_answer')).toMatchObject({ layer: 'ai', scope: 'ai' });
      expect(byName.get('guard_log')).toMatchObject({ layer: 'guard', scope: 'ai' });
      expect(byName.has('raw_content_fts_data')).toBe(false);
      expect(r.layerRules).toMatch(/raw_\*/);
      expect(r.layerRules).toMatch(/QUARANTINED/);
      expect(byName.get('guard_log').columns.find((c) => c.name === 'sent_text').masked).toBe(true);
    });

    it('leaves out the tables whose scope is off', async () => {
      const r = await describeSchema(['metrics']);
      const names = r.rows.map((t) => t.table);
      expect(names).toContain('metric_file');
      expect(names.some((n) => n.startsWith('raw_'))).toBe(false);
      expect(names.some((n) => n.startsWith('ai_'))).toBe(false);
      expect(names).not.toContain('guard_log');
      const noSource = (await describeSchema(['metrics', 'raw', 'ai'])).rows.map((t) => t.table);
      expect(noSource).toContain('raw_snapshot');
      expect(noSource).not.toContain('raw_blob_content');
      expect(noSource).not.toContain('raw_content_fts');
    });
  });
});
