// The four tool scopes (TOOLS-002, epic 36 §3.4, FR-199): metrics is always
// on; raw, source and ai come from Settings (default on). listTools hides the
// tools of a scope that is off, and callTool rejects them with "the <scope>
// scope is turned off in Settings". createScopedTools is what main uses: it
// reads the current scopes from the setting on every call.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { createScopedTools } from '../../../../../src/main/ai/tools/scopedTools.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { buildToolsFixture, BIG_FILE } from './toolsFixture.js';

const BY_SCOPE = {
  raw: ['list_modules', 'list_symbols', 'get_callers', 'get_callees', 'get_history'],
  source: ['search_code', 'read_file'],
  ai: ['list_ai_outputs', 'list_guard_log'],
};

/** Arguments that make each tool's call valid, so a rejection can only be the scope. */
const GOOD_ARGS = {
  list_modules: {},
  list_symbols: { path: 'src/app.js' },
  get_callers: { symbol: 'tiny' },
  get_callees: { symbol: 'hard' },
  get_history: { path: 'src/app.js' },
  search_code: { query: 'needle' },
  read_file: { path: BIG_FILE, end_line: 3 },
  list_ai_outputs: {},
  list_guard_log: {},
};

describe('tool scopes', () => {
  let fx;
  let db;
  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
  });
  afterAll(() => {
    db.close();
    fx.cleanup();
  });

  it('lists every scope by default', () => {
    const names = listTools().map((t) => t.name);
    for (const list of Object.values(BY_SCOPE)) for (const n of list) expect(names).toContain(n);
  });

  it.each(Object.keys(BY_SCOPE))('hides the %s tools when that scope is off', (scope) => {
    const on = ['metrics', 'raw', 'source', 'ai'].filter((s) => s !== scope);
    const names = listTools(on).map((t) => t.name);
    for (const n of BY_SCOPE[scope]) expect(names).not.toContain(n);
    for (const [other, list] of Object.entries(BY_SCOPE)) if (other !== scope) for (const n of list) expect(names).toContain(n);
    expect(names).toContain('get_overview');
  });

  it('every tool runs with its scope on', async () => {
    for (const [name, args] of Object.entries(GOOD_ARGS)) {
      const res = await callTool(name, args, { db });
      expect(res.ok, `${name}: ${res.error?.message}`).toBe(true);
    }
  });

  it.each(Object.entries(BY_SCOPE).flatMap(([scope, list]) => list.map((n) => [n, scope])))(
    'callTool rejects %s when the %s scope is off',
    async (name, scope) => {
      const res = await callTool(name, GOOD_ARGS[name], { db, scopes: ['metrics'] });
      expect(res).toEqual({ ok: false, error: { code: 'scope_off', message: `the ${scope} scope is turned off in Settings` } });
    },
  );

  it('metrics stays on even when the scopes leave it out', async () => {
    expect(listTools([]).every((t) => t.scope === 'metrics')).toBe(true);
    expect((await callTool('list_risks', {}, { db, scopes: [] })).ok).toBe(true);
  });

  describe('createScopedTools (main passes the current scopes into every call)', () => {
    it('reads the scopes again on every listTools and callTool', async () => {
      let scopes = ['metrics', 'raw', 'source', 'ai'];
      const tools = createScopedTools({ scopes: () => scopes });
      expect(tools.listTools().map((t) => t.name)).toContain('read_file');
      expect((await tools.callTool('read_file', GOOD_ARGS.read_file, { db })).ok).toBe(true);

      scopes = ['metrics', 'raw', 'ai'];
      expect(tools.listTools().map((t) => t.name)).not.toContain('read_file');
      const res = await tools.callTool('read_file', GOOD_ARGS.read_file, { db });
      expect(res.error).toEqual({ code: 'scope_off', message: 'the source scope is turned off in Settings' });
    });

    it("ignores a caller's own scopes", async () => {
      const tools = createScopedTools({ scopes: () => ['metrics'] });
      const res = await tools.callTool('list_guard_log', {}, { db, scopes: ['metrics', 'ai'] });
      expect(res.error.code).toBe('scope_off');
    });

    it('needs a scopes function', () => {
      expect(() => createScopedTools({})).toThrow(TypeError);
    });
  });
});
