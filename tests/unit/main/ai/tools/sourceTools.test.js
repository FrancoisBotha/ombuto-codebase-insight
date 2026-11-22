// The source-scope tools (TOOLS-002, epic 36 §3.2, FR-199) on the fixture
// insight.db: search_code (FTS5 over file content: path:line and a snippet)
// and read_file (a line range of a file at the analysed commit, capped at 400
// lines). Neither ever returns a secret's value: lines with a secret show the
// masked preview, as the Dependencies > Secrets screen does.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { READ_FILE_MAX_LINES } from '../../../../../src/main/ai/tools/sourceTools.js';
import {
  buildToolsFixture,
  COMMIT_A,
  COMMIT_B,
  BIG_FILE,
  BIG_FILE_LINES,
  NEEDLE_LINE,
  SECRET_VALUE,
  SECRET_MASKED,
} from './toolsFixture.js';

describe('source-scope tools', () => {
  let fx;
  let db;
  const call = async (name, args = {}) => {
    const res = await callTool(name, args, { db });
    if (!res.ok) throw new Error(`${name}: ${res.error.message}`);
    return res.result;
  };

  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
  });
  afterAll(() => {
    db.close();
    fx.cleanup();
  });

  it('are search_code and read_file', () => {
    expect(listTools().filter((t) => t.scope === 'source').map((t) => t.name)).toEqual(['search_code', 'read_file']);
  });

  describe('search_code', () => {
    it('finds content through FTS5 and returns path, line, path:line and a snippet', async () => {
      const r = await call('search_code', { query: 'needle' });
      expect(r.commit).toBe(COMMIT_A);
      expect(r.rows).toEqual([
        { path: BIG_FILE, line: NEEDLE_LINE, location: `${BIG_FILE}:${NEEDLE_LINE}`, snippet: 'the needle sits here' },
      ]);
      expect(r.total).toBe(1);
      expect(r.truncated).toBe(false);
    });

    it('searches only the files of the commit', async () => {
      expect((await call('search_code', { query: 'needle', commit: COMMIT_B })).rows).toEqual([]);
    });

    it('filters by path prefix and caps rows', async () => {
      expect((await call('search_code', { query: 'line', path_prefix: 'src/' })).rows).toEqual([]);
      const r = await call('search_code', { query: 'line', limit: 5 });
      expect(r.rows).toHaveLength(5);
      expect(r.truncated).toBe(true);
      expect(r.total).toBeGreaterThan(5);
    });

    it('treats FTS5 syntax in the query as plain words', async () => {
      const r = await call('search_code', { query: 'needle" OR content:* NEAR(' });
      expect(r.rows.map((x) => x.location)).toContain(`${BIG_FILE}:${NEEDLE_LINE}`);
      const none = await callTool('search_code', { query: '"*:(' }, { db });
      expect(none.ok).toBe(true);
      expect(none.result.rows).toEqual([]);
    });

    it('never returns a secret value: the snippet shows the masked preview', async () => {
      const r = await call('search_code', { query: SECRET_VALUE });
      expect(r.rows.map((x) => x.location)).toEqual(['src/config.js:1']);
      expect(r.rows[0].snippet).toContain(SECRET_MASKED);
      expect(JSON.stringify(r)).not.toContain(SECRET_VALUE);
      const byWord = await call('search_code', { query: 'key' });
      expect(JSON.stringify(byWord)).not.toContain(SECRET_VALUE);
    });

    it('needs a query', async () => {
      const res = await callTool('search_code', {}, { db });
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'query' } });
    });
  });

  describe('read_file', () => {
    it('returns a line range at the analysed commit as { path, line, text } rows', async () => {
      const r = await call('read_file', { path: BIG_FILE, start_line: 10, end_line: 12 });
      expect(r.rows).toEqual([
        { path: BIG_FILE, line: 10, text: 'line 10' },
        { path: BIG_FILE, line: 11, text: 'line 11' },
        { path: BIG_FILE, line: 12, text: 'line 12' },
      ]);
      expect(r.total).toBe(3);
      expect(r.truncated).toBe(false);
    });

    it('is capped at 400 lines', async () => {
      expect(READ_FILE_MAX_LINES).toBe(400);
      const whole = await call('read_file', { path: BIG_FILE });
      expect(whole.rows).toHaveLength(400);
      expect(whole.rows[0].line).toBe(1);
      expect(whole.rows.at(-1).line).toBe(400);
      expect(whole.total).toBe(BIG_FILE_LINES);
      expect(whole.truncated).toBe(true);

      const asked = await call('read_file', { path: BIG_FILE, start_line: 20, end_line: 449 });
      expect(asked.rows).toHaveLength(400);
      expect(asked.rows[0].line).toBe(20);
      expect(asked.rows.at(-1).line).toBe(419);
      expect(asked.total).toBe(430);
      expect(asked.truncated).toBe(true);

      const tail = await call('read_file', { path: BIG_FILE, start_line: 401 });
      expect(tail.rows.map((x) => x.line)).toEqual(Array.from({ length: 50 }, (_, i) => 401 + i));
      expect(tail.truncated).toBe(false);
    });

    it('reads the file as it was at an older commit', async () => {
      const r = await call('read_file', { path: 'README.md', commit: COMMIT_B });
      expect(r.rows).toHaveLength(2);
      const res = await callTool('read_file', { path: BIG_FILE, commit: COMMIT_B }, { db });
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'path' } });
    });

    it('rejects a bad range, naming the field', async () => {
      const past = await callTool('read_file', { path: 'src/b.js', start_line: 99 }, { db });
      expect(past).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'start_line' } });
      const back = await callTool('read_file', { path: 'src/b.js', start_line: 3, end_line: 2 }, { db });
      expect(back).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'end_line' } });
      const zero = await callTool('read_file', { path: 'src/b.js', start_line: 0 }, { db });
      expect(zero).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'start_line' } });
    });

    it('never returns a secret value', async () => {
      const r = await call('read_file', { path: 'src/config.js' });
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0].text).toContain(SECRET_MASKED);
      expect(JSON.stringify(r)).not.toContain(SECRET_VALUE);
    });
  });
});
