// CMAP-002 (epic 26 §3, FR-173): the computed context of the code map
// prompt, built from the FLOW-004 queries: production entry points by kind
// with label, path:line and reach size; the 30 files with the highest flow
// reach; every chokepoint file with the entry points it dominates; capped at
// 8,000 estimated tokens, lowest-reach entry points dropped first.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildComputedContext, CODEMAP_CONTEXT_MAX_TOKENS, CODEMAP_TOP_FILES } from '../../../../../src/main/ai/codemap/computedContext.js';
import { estimateTokens } from '../../../../../src/main/ai/retrieval.js';
import { makeTempDb, COMMIT_A, COMMIT_B } from '../../queries/seedInsightDb.js';
import { seedFlowFixture, HTTP, MAIN, CLI, API, TEST, ENTRIES } from './codemapFixture.js';

let t;
let db;
beforeEach(() => {
  t = makeTempDb();
  db = t.db;
});
afterEach(() => t.cleanup());

describe('computed context content and ordering (AC9, AC12)', () => {
  it('lists the production entry points by kind with label, path:line and reach size, tests left out', () => {
    seedFlowFixture(db);
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(ctx.entryPoints.map((e) => e.entryId)).toEqual([HTTP, CLI, MAIN, API]);
    expect(ctx.totalEntryPoints).toBe(4);
    expect(ctx.omittedEntryPoints).toBe(0);
    const text = ctx.text;
    expect(text).toContain(HTTP);
    expect(text).toContain('GET /users');
    expect(text).toContain('src/routes.js:4');
    expect(text).toMatch(/reach 3 files/);
    expect(text).toContain('bin/cli.py:10');
    expect(text).not.toContain(TEST);
    // kinds in FLOW_KIND_ORDER: http_route, cli_command, main, public_api
    const order = ['http_route', 'cli_command', 'main', 'public_api'].map((k) => text.indexOf(`${k}:\n`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toMatch(/left out/);
  });

  it('lists the files with the highest flow reach, with their reach and chokepoint counts, highest first', () => {
    seedFlowFixture(db);
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(ctx.topFiles.map((f) => f.path)).toEqual(['src/db.js', 'src/routes.js', 'src/users.js', 'bin/cli.py', 'lib/util.py', 'src/fmt.js', 'src/index.js']);
    expect(ctx.topFiles[1]).toMatchObject({ path: 'src/routes.js', reachProd: 2, chokepointCount: 1 });
    expect(ctx.text).toMatch(/src\/db\.js: reach 3 of 4 entry points, chokepoint for 0/);
    expect(ctx.text).toMatch(/src\/routes\.js: reach 2 of 4 entry points, chokepoint for 1/);
    expect(ctx.text).not.toContain('src/users.test.js');
  });

  it('caps the reach list at the 30 highest-reach files', () => {
    const extra = Array.from({ length: 40 }, (_, i) => `gen/f${String(i).padStart(2, '0')}.js`);
    const flowFiles = extra.map((p, i) => [p, 100 - i, 100 - i, 0, 0, '{}', 0]);
    seedFlowFixture(db, { extraFiles: extra, flowFiles });
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(CODEMAP_TOP_FILES).toBe(30);
    expect(ctx.topFiles).toHaveLength(30);
    expect(ctx.topFiles[0].path).toBe('gen/f00.js');
    expect(ctx.topFiles[29].path).toBe('gen/f29.js');
    expect(ctx.text).not.toContain('gen/f30.js');
  });

  it('lists every chokepoint file with the production entry points it dominates', () => {
    seedFlowFixture(db);
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(ctx.chokepoints).toEqual([
      { path: 'src/routes.js', entryPoints: [MAIN] },
      { path: 'src/users.js', entryPoints: [HTTP] },
    ]);
    expect(ctx.text).toContain(`src/routes.js: dominates ${MAIN}`);
    expect(ctx.text).toContain(`src/users.js: dominates ${HTTP}`);
  });

  it('labels the facts as computed and answers an empty context without flow data', () => {
    seedFlowFixture(db);
    expect(buildComputedContext(db, COMMIT_A).text).toMatch(/computed/i);
    const empty = buildComputedContext(db, COMMIT_B);
    expect(empty.entryPoints).toEqual([]);
    expect(empty.topFiles).toEqual([]);
    expect(empty.chokepoints).toEqual([]);
    expect(empty.text).toMatch(/none/i);
  });

  // QFP-009 (epic 51 FR-256): the totals give production and test entries apart.
  it('states the production and test entry point totals separately', () => {
    seedFlowFixture(db);
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(ctx.totalTestEntries).toBe(1);
    expect(ctx.text).toContain('Entry point totals: 4 entry points, 1 test entry.');
  });

  it('states the totals for a repository with tests only', () => {
    seedFlowFixture(db, { entries: [ENTRIES.find((e) => e[0] === TEST)], entryFiles: [], flowFiles: [] });
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(ctx.totalEntryPoints).toBe(0);
    expect(ctx.totalTestEntries).toBe(1);
    expect(ctx.text).toContain('Entry point totals: 0 entry points, 1 test entry.');
  });
});

describe('the 8,000-token cap (AC9, AC12)', () => {
  function seedMany(n) {
    const entries = Array.from({ length: n }, (_, i) => [
      `public_api:src/api/module${i}.js#exportedFunctionWithAVeryLongDescriptiveName${i}`,
      'public_api',
      'exported_no_caller',
      `exportedFunctionWithAVeryLongDescriptiveName${i}`,
      `src/api/module${i}.js`,
      i + 1,
      'public_api',
      (i * 7919) % 500, // reach sizes spread out, not in insertion order
    ]);
    seedFlowFixture(db, { entries: [...entries], entryFiles: [], flowFiles: [] });
    return entries;
  }

  it('stays within the cap, drops the lowest-reach entry points first and says how many were left out', () => {
    const entries = seedMany(1500);
    const ctx = buildComputedContext(db, COMMIT_A);
    expect(CODEMAP_CONTEXT_MAX_TOKENS).toBe(8000);
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(8000);
    expect(ctx.estimatedTokens).toBe(estimateTokens(ctx.text));
    expect(ctx.totalEntryPoints).toBe(1500);
    expect(ctx.omittedEntryPoints).toBeGreaterThan(0);
    expect(ctx.entryPoints.length + ctx.omittedEntryPoints).toBe(1500);
    const kept = new Set(ctx.entryPoints.map((e) => e.entryId));
    const minKept = Math.min(...ctx.entryPoints.map((e) => e.reachFiles));
    const maxDropped = Math.max(...entries.filter((e) => !kept.has(e[0])).map((e) => e[7]));
    expect(minKept).toBeGreaterThanOrEqual(maxDropped);
    expect(ctx.text).toContain(`${ctx.omittedEntryPoints} lower-reach production entry points left out`);
  });

  it('keeps as many entry points as fit a smaller cap', () => {
    seedMany(200);
    const ctx = buildComputedContext(db, COMMIT_A, { maxTokens: 1000 });
    expect(estimateTokens(ctx.text)).toBeLessThanOrEqual(1000);
    expect(ctx.omittedEntryPoints).toBeGreaterThan(0);
    const bigger = buildComputedContext(db, COMMIT_A, { maxTokens: 2000 });
    expect(bigger.entryPoints.length).toBeGreaterThan(ctx.entryPoints.length);
  });
});
