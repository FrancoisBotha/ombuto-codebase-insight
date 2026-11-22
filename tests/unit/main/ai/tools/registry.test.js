// The Insight tool registry (TOOLS-001, epic 36 §3.2 / §3.4, FR-199): every
// tool has a name, a one-line description, a JSON schema for its arguments,
// a scope and a handler; listTools(scopes) and callTool(name, args, ctx) are
// the only entry points; arguments are checked before the handler runs and a
// bad argument returns an error result naming the field.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import * as registry from '../../../../../src/main/ai/tools/registry.js';
import { listTools, callTool, SCOPES } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { insightDbPath, repoId } from '../../../../../src/shared/db/insightDb.js';
import { buildToolsFixture, COMMIT_B } from './toolsFixture.js';

const CURATED = [
  'get_overview',
  'list_hotspots',
  'get_file_insights',
  'list_entry_points',
  'list_chokepoints',
  'list_risks',
  'list_dependencies',
  'list_quality_findings',
];
// TOOLS-003: always listed after the curated metrics tools (scope metrics; run_sql scopes per table).
const SQL = ['describe_schema', 'run_sql'];

describe('tool registry', () => {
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

  it('has the four scopes', () => {
    expect(SCOPES).toEqual(['metrics', 'raw', 'source', 'ai']);
  });

  it('exposes listTools and callTool as its only functions', () => {
    const fns = Object.entries(registry)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k)
      .sort();
    expect(fns).toEqual(['callTool', 'listTools']);
  });

  it('lists the curated metrics tools, each with a name, one-line description, argument schema and scope', () => {
    const tools = listTools(['metrics']);
    expect(tools.map((t) => t.name)).toEqual([...CURATED, ...SQL]);
    for (const t of tools) {
      expect(t.name).toMatch(/^[a-z_]+$/);
      expect(typeof t.description).toBe('string');
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.description).not.toMatch(/\n/);
      expect(t.scope).toBe('metrics');
      expect(t.inputSchema.type).toBe('object');
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.inputSchema.properties.commit).toMatchObject({ type: 'string' });
      expect(typeof t.rowCap).toBe('number');
      // Handlers are not part of the listing.
      expect(t.handler).toBeUndefined();
    }
  });

  it('filters by scope; metrics is always on', () => {
    expect(listTools([]).map((t) => t.name)).toEqual([...CURATED, ...SQL]);
    // TOOLS-002: the other scopes' tools follow the metrics tools.
    expect(listTools(['raw', 'source', 'ai']).map((t) => t.name).slice(0, CURATED.length)).toEqual(CURATED);
    expect(listTools().map((t) => t.name).slice(0, CURATED.length)).toEqual(CURATED);
    expect(listTools().length).toBeGreaterThan(CURATED.length);
  });

  it('returns a { rows, total, truncated } result for a good call', async () => {
    const res = await callTool('list_risks', {}, { db });
    expect(res.ok).toBe(true);
    expect(Array.isArray(res.result.rows)).toBe(true);
    expect(typeof res.result.total).toBe('number');
    expect(typeof res.result.truncated).toBe('boolean');
  });

  it('rejects an unknown tool', async () => {
    const res = await callTool('drop_everything', {}, { db });
    expect(res).toMatchObject({ ok: false, error: { code: 'unknown_tool' } });
    expect(res.error.message).toMatch(/drop_everything/);
  });

  it.each([
    ['a wrong type', 'list_hotspots', { limit: 'ten' }, 'limit'],
    ['a value over the maximum', 'list_hotspots', { limit: 100_000 }, 'limit'],
    ['a value under the minimum', 'list_risks', { limit: 0 }, 'limit'],
    ['a non-integer', 'list_risks', { limit: 2.5 }, 'limit'],
    ['a value outside the enum', 'list_hotspots', { metric: 'lines; DROP TABLE raw_file' }, 'metric'],
    ['an unknown argument', 'list_risks', { sql: 'DELETE FROM report_risk' }, 'sql'],
    ['a missing required argument', 'get_file_insights', {}, 'path'],
    ['a bad commit sha', 'get_overview', { commit: "x' OR 1=1 --" }, 'commit'],
    ['a non-object', 'list_risks', ['x'], '(arguments)'],
  ])('checks arguments before the handler runs: %s', async (_label, name, args, field) => {
    const res = await callTool(name, args, { db });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('invalid_argument');
    expect(res.error.field).toBe(field);
    expect(res.error.message).toContain(field);
  });

  it('a commit that was never analysed is an error naming commit', async () => {
    const res = await callTool('get_overview', { commit: 'f'.repeat(40) }, { db });
    expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'commit' } });
  });

  it('accepts an explicit analysed commit', async () => {
    const res = await callTool('get_overview', { commit: COMMIT_B }, { db });
    expect(res.ok).toBe(true);
    expect(res.result.commit).toBe(COMMIT_B);
  });

  it('runs metrics tools with every other scope off (metrics is always on)', async () => {
    const res = await callTool('list_risks', {}, { db, scopes: [] });
    expect(res.ok).toBe(true);
  });

  it('refuses a connection that did not come from openToolsDb', async () => {
    const writable = new Database(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }));
    try {
      const res = await callTool('list_risks', {}, { db: writable });
      expect(res).toMatchObject({ ok: false, error: { code: 'not_read_only' } });
      const ro = new Database(writable.name, { readonly: true });
      const res2 = await callTool('list_risks', {}, { db: ro });
      expect(res2).toMatchObject({ ok: false, error: { code: 'not_read_only' } });
      ro.close();
    } finally {
      writable.close();
    }
  });

  it('opens and closes its own read-only connection from a repo path', async () => {
    const res = await callTool('list_risks', {}, { repoPath: fx.repoPath, userDataPath: fx.userDataPath });
    expect(res.ok).toBe(true);
  });
});
