// The raw-scope tools (TOOLS-002, epic 36 §3.2, FR-199) on the fixture
// insight.db: list_modules, list_symbols, get_callers / get_callees (with the
// call edge's strength: exact, import, typed_receiver or name_only) and
// get_history. Each returns { commit, rows, total, truncated }.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { getModuleGraph } from '../../../../../src/main/queries/moduleQueries.js';
import { buildToolsFixture, COMMIT_A, COMMIT_B, CALL_EDGES } from './toolsFixture.js';

const RAW = ['list_modules', 'list_symbols', 'get_callers', 'get_callees', 'get_history'];

describe('raw-scope tools', () => {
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

  it('are the raw-scope tools, each with a schema, a one-line description and a row cap', () => {
    const raw = listTools().filter((t) => t.scope === 'raw');
    expect(raw.map((t) => t.name)).toEqual(RAW);
    for (const t of raw) {
      expect(t.description).not.toMatch(/\n/);
      expect(t.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
      expect(t.inputSchema.properties.commit).toMatchObject({ type: 'string' });
      expect(t.rowCap).toBeGreaterThan(0);
    }
  });

  describe('list_modules', () => {
    it("returns the Module Graph's modules with size, complexity and imports in / out", async () => {
      const r = await call('list_modules');
      expect(r.commit).toBe(COMMIT_A);
      const screen = getModuleGraph(db, COMMIT_A).modules;
      expect(screen.length).toBeGreaterThan(0);
      expect(r.rows.map((m) => m.path)).toEqual(screen.map((m) => m.path));
      for (const m of r.rows) {
        expect(m).toMatchObject(screen.find((s) => s.path === m.path));
        expect(typeof m.complexitySum).toBe('number');
        expect(typeof m.complexityMax).toBe('number');
        expect(typeof m.functionCount).toBe('number');
      }
      const src = r.rows.find((m) => m.path === 'src');
      const lib = r.rows.find((m) => m.path === 'lib');
      expect(src).toMatchObject({ importsOut: 2, importsIn: 0 });
      expect(lib).toMatchObject({ importsOut: 0, importsIn: 2 });
      // hard (25 decision points) is in src/app.js: cyclomatic 26.
      expect(src.complexityMax).toBe(26);
      expect(r.total).toBe(screen.length);
      expect(r.truncated).toBe(false);
    });

    it('filters by path prefix and caps rows', async () => {
      const r = await call('list_modules', { path_prefix: 'sr' });
      expect(r.rows.map((m) => m.path)).toEqual(['src']);
      const one = await call('list_modules', { limit: 1 });
      expect(one.rows).toHaveLength(1);
      expect(one.truncated).toBe(true);
      expect(one.total).toBeGreaterThan(1);
    });
  });

  describe('list_symbols', () => {
    it("lists a file's symbols in line order", async () => {
      const r = await call('list_symbols', { path: 'src/app.js' });
      expect(r.rows.map((s) => s.name)).toEqual(['easy', 'hard']);
      expect(r.rows[1]).toMatchObject({ path: 'src/app.js', kind: 'function', startLine: 3, cyclomatic: 26 });
      expect(typeof r.rows[0].symbolId).toBe('number');
    });

    it('finds symbols by name (case-insensitive, contains) across files', async () => {
      const r = await call('list_symbols', { name: 'RU' });
      expect(r.rows).toEqual([expect.objectContaining({ name: 'run', path: 'lib/util.js', isExported: true })]);
    });

    it('answers at an older commit', async () => {
      const r = await call('list_symbols', { name: 'old', commit: COMMIT_B });
      expect(r.rows.map((s) => s.name)).toEqual(['old']);
      expect((await call('list_symbols', { name: 'old' })).rows).toEqual([]);
    });

    it('needs a path or a name', async () => {
      const res = await callTool('list_symbols', {}, { db });
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    });
  });

  describe('get_callers / get_callees', () => {
    it("returns a symbol's callers with the edge strength", async () => {
      const r = await call('get_callers', { symbol: 'tiny' });
      const got = r.rows.map((e) => [e.caller.name, e.callee.name, e.strength]);
      expect(got).toEqual([
        ['hard', 'tiny', 'import'],
        ['easy', 'tiny', 'typed_receiver'],
        ['run', 'tiny', 'name_only'],
      ]);
      expect(r.rows[0]).toMatchObject({ caller: { path: 'src/app.js' }, callee: { path: 'src/b.js' }, line: 5, callCount: 2 });
      expect(r.total).toBe(3);
    });

    it("returns a symbol's callees, strongest first", async () => {
      const r = await call('get_callees', { symbol: 'hard' });
      expect(r.rows.map((e) => [e.callee.name, e.strength])).toEqual([
        ['easy', 'exact'],
        ['tiny', 'import'],
      ]);
    });

    it('covers every edge strength', async () => {
      const all = new Set();
      for (const name of ['easy', 'hard', 'tiny', 'run']) {
        for (const e of (await call('get_callees', { symbol: name })).rows) all.add(e.strength);
      }
      expect([...all].sort()).toEqual([...new Set(CALL_EDGES.map((e) => e[2]))].sort());
      expect([...all].sort()).toEqual(['exact', 'import', 'name_only', 'typed_receiver']);
    });

    it('works on a file and filters by strength', async () => {
      const callers = await call('get_callers', { path: 'src/b.js' });
      expect(callers.rows).toHaveLength(3);
      const callees = await call('get_callees', { path: 'src/app.js', strength: 'exact' });
      expect(callees.rows.map((e) => [e.caller.name, e.callee.name])).toEqual([['hard', 'easy']]);
    });

    it('rejects an unknown symbol, naming the field', async () => {
      const res = await callTool('get_callers', { symbol: 'nope' }, { db });
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'symbol' } });
      const res2 = await callTool('get_callees', {}, { db });
      expect(res2).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
      const res3 = await callTool('get_callers', { symbol: 'tiny', strength: 'guess' }, { db });
      expect(res3).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'strength' } });
    });
  });

  describe('get_history', () => {
    it('lists the commits touching a path, newest first, with author and date', async () => {
      const r = await call('get_history', { path: 'src/app.js' });
      expect(r.rows.map((c) => c.subject)).toEqual(['edit', 'fix: edit', 'add']);
      expect(r.rows.map((c) => c.author)).toEqual(['Ann', 'Bob', 'Ann']);
      expect(r.rows[0]).toMatchObject({ sha: COMMIT_A, committedAt: 1_700_000_000 });
      expect(r.rows[0].files).toEqual([expect.objectContaining({ path: 'src/app.js', linesAdded: 1 })]);
      expect(r.total).toBe(3);
    });

    it('treats a folder as a prefix and lists every commit without a path', async () => {
      const folder = await call('get_history', { path: 'src' });
      expect(folder.rows.map((c) => c.subject)).toEqual(['edit', 'fix: edit', 'add']);
      const all = await call('get_history');
      expect(all.total).toBe(4);
      const capped = await call('get_history', { limit: 2 });
      expect(capped.rows).toHaveLength(2);
      expect(capped.truncated).toBe(true);
    });
  });
});
