// Test map diagram (STAPI-005, epic 20 FR-139): the module / folder builder
// (source files tested, untested or not analysed, test files and their links
// by import or by name), the repo-level tested share per module, diagrams:list
// and diagrams:get through the IPC handlers, and the Mermaid / PlantUML golden
// files. Golden files live in tests/fixtures/diagrams/golden/; regenerate with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/main/diagrams/testMap.test.js
// and review the diff by hand.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { diagramSource } from '../../../../src/shared/diagrams/diagramSource.js';
import { TEST_MAP_TYPE, TEST_STATUSES, NOT_COVERAGE_NOTE, testStatusOf } from '../../../../src/shared/diagrams/testMapModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedTestMap, ORDERS, EXCLUDED_FILE } from './testMapSeed.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) fs.writeFileSync(file, text);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

const nodeOf = (d, p) => d.nodes.find((n) => n.id === `file:${p}`);
const noteOf = (d, key) => d.completeness.notes.find((n) => n.key === key);

describe('test map model', () => {
  it('maps has_test to a status: 1 tested, 0 untested, NULL not analysed', () => {
    expect(TEST_MAP_TYPE).toBe('test_map');
    expect(TEST_STATUSES).toEqual(['tested', 'untested', 'not_analysed']);
    expect(testStatusOf(1)).toBe('tested');
    expect(testStatusOf(0)).toBe('untested');
    expect(testStatusOf(null)).toBe('not_analysed');
    expect(testStatusOf(undefined)).toBe('not_analysed');
    expect(NOT_COVERAGE_NOTE).toMatch(/not line coverage/);
  });
});

describe('test map builder', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedTestMap(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const get = (scope, options) => getDiagram(ctx.db, COMMIT_A, 'test_map', scope, options);

  it('returns a module scope as a graph of its source files with tested / untested / not analysed status', () => {
    const d = get({ kind: 'module', path: ORDERS });
    expect(d).toMatchObject({ type: 'test_map', kind: 'graph', available: true, reason: null, boxes: [], commits: [] });
    expect(d.title).toBe('Test map of src/orders');
    const sources = d.nodes.filter((n) => n.kind === 'source');
    expect(sources.map((n) => [n.label, n.attrs.status])).toEqual([
      ['src/orders/bundle.min.js', 'not_analysed'],
      ['src/orders/legacy.js', 'untested'],
      ['src/orders/repo.js', 'tested'],
      ['src/orders/service.js', 'tested'],
    ]);
    expect(nodeOf(d, 'src/orders/service.js').attrs.hasTest).toBe(1);
    expect(nodeOf(d, 'src/orders/legacy.js').attrs.hasTest).toBe(0);
    expect(nodeOf(d, 'src/orders/bundle.min.js').attrs.hasTest).toBeNull();
    // Non-code files and excluded paths are not drawn.
    expect(nodeOf(d, 'src/orders/README.md')).toBeUndefined();
    expect(nodeOf(d, EXCLUDED_FILE)).toBeUndefined();
    expect(noteOf(d, 'other_files')).toMatchObject({ count: 1 });
  });

  it('adds the test files that map to the scope (inside or outside it) and the tests in it, with edges by import and by name', () => {
    const d = get({ kind: 'module', path: ORDERS });
    const tests = d.nodes.filter((n) => n.kind === 'test');
    expect(tests.map((n) => n.label)).toEqual(['src/orders/orders.test.js', 'tests/orders/service.test.js']);
    expect(tests.every((n) => n.attrs.status === 'test')).toBe(true);
    const links = d.edges.map((e) => [e.from, e.to, e.kind, e.attrs.byName, e.attrs.byImport]);
    expect(links).toEqual([
      ['file:tests/orders/service.test.js', 'file:src/orders/repo.js', 'tests', false, true],
      ['file:tests/orders/service.test.js', 'file:src/orders/service.js', 'tests', true, true],
    ]);
    expect(d.edges.map((e) => e.label)).toEqual(['imports', 'by name, imports']);
    // A source-to-source import is not a test link.
    expect(d.edges.some((e) => e.from === 'file:src/orders/service.js')).toBe(false);
  });

  it('makes every file clickable through to Files', () => {
    const d = get({ kind: 'module', path: ORDERS });
    for (const n of d.nodes) {
      const p = n.id.slice('file:'.length);
      expect(n.ref).toEqual({ kind: 'file', path: p });
      expect(n.source).toEqual({ path: p, line: null });
    }
  });

  it('summarises the tested share and says it is not line coverage', () => {
    const d = get({ kind: 'module', path: ORDERS });
    expect(noteOf(d, 'tested_share')).toEqual({ key: 'tested_share', count: 3, label: '2 of 3 source files have a test (67%)' });
    expect(noteOf(d, 'not_analysed')).toMatchObject({ count: 1 });
    expect(noteOf(d, 'not_coverage').label).toBe(NOT_COVERAGE_NOTE);
  });

  it('takes a folder scope (every file under it)', () => {
    const d = get({ kind: 'folder', path: 'src' });
    expect(d.title).toBe('Test map of src');
    const sources = d.nodes.filter((n) => n.kind === 'source').map((n) => n.label);
    expect(sources).toEqual([
      'src/auth/login.js',
      'src/billing/invoice.py',
      'src/billing/tax.py',
      'src/orders/bundle.min.js',
      'src/orders/legacy.js',
      'src/orders/repo.js',
      'src/orders/service.js',
      'src/util/fmt.js',
    ]);
    expect(d.nodes.filter((n) => n.kind === 'test').map((n) => n.label)).toEqual([
      'src/orders/orders.test.js',
      'tests/auth/login.test.js',
      'tests/orders/service.test.js',
      'tests/test_invoice.py',
    ]);
    expect(d.edges.find((e) => e.from === 'file:tests/test_invoice.py')).toMatchObject({ to: 'file:src/billing/invoice.py', label: 'by name' });
  });

  it('keeps source files before tests over the node limit', () => {
    const d = get({ kind: 'module', path: ORDERS }, { limit: 4 });
    expect(d.nodes.every((n) => n.kind === 'source')).toBe(true);
    expect(d.completeness).toMatchObject({ truncated: true, shown: 4, total: 6 });
  });

  it('returns the repo view: the tested share per module (tested / analysable source files)', () => {
    const d = get({ kind: 'repo', path: null });
    expect(d.title).toBe('Test map');
    expect(d.edges).toEqual([]);
    expect(d.nodes.map((n) => [n.id, n.kind, n.attrs.status, n.attrs.tested, n.attrs.analysable, n.attrs.share])).toEqual([
      ['module:lib/vendor', 'module', 'not_analysed', 0, 0, null],
      ['module:src/auth', 'module', 'tested', 1, 1, 1],
      ['module:src/billing', 'module', 'partial', 1, 2, 0.5],
      ['module:src/orders', 'module', 'partial', 2, 3, 2 / 3],
      ['module:src/util', 'module', 'untested', 0, 1, 0],
    ]);
    const orders = d.nodes.find((n) => n.id === 'module:src/orders');
    expect(orders).toMatchObject({ label: 'src/orders', ref: { kind: 'module', path: 'src/orders' }, source: null });
    expect(orders.attrs).toMatchObject({ untested: 1, notAnalysed: 1, testFiles: 1 });
    expect(noteOf(d, 'tested_share').label).toBe('4 of 7 source files have a test (57%)');
    expect(noteOf(d, 'test_only_modules')).toMatchObject({ count: 3 });
    expect(noteOf(d, 'not_coverage').label).toBe(NOT_COVERAGE_NOTE);
  });

  it('defaults to the repo view and is byte-identical for the same commit', () => {
    const a = get(null);
    expect(a.scope).toEqual({ kind: 'repo', path: null });
    expect(JSON.stringify(get({ kind: 'repo' }))).toBe(JSON.stringify(a));
  });

  it('rejects a scope it does not take', () => {
    expect(() => get({ kind: 'file', path: 'src/orders/service.js' })).toThrow(TypeError);
  });
});

describe('test map stage unlock', () => {
  let ctx;
  afterEach(() => ctx.cleanup());

  it('is unavailable with a reason until Transform has finished', () => {
    ctx = makeTempDb();
    seedTestMap(ctx.db, { transform: 'running' });
    const d = getDiagram(ctx.db, COMMIT_A, 'test_map', { kind: 'module', path: ORDERS });
    expect(d.available).toBe(false);
    expect(d.reason).toMatch(/Transform/);
    const h = createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
    const g = h.list().testGroups[0];
    expect(g).toMatchObject({ type: 'test_map', available: false, diagrams: [] });
    expect(g.reason).toMatch(/Transform/);
  });
});

describe('diagrams:list / diagrams:get for the test map', () => {
  let ctx;
  afterEach(() => ctx?.cleanup());
  const handlers = () => createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
  const noRepo = () => createDiagramHandlers({ query: () => null, headSha: () => null });

  it('lists the repo test map and one per module with source files', () => {
    ctx = makeTempDb();
    seedTestMap(ctx.db);
    const list = handlers().list();
    expect(list.testGroups).toHaveLength(1);
    const g = list.testGroups[0];
    expect(g).toMatchObject({ type: 'test_map', label: 'Test map', kind: 'graph', stage: 'transform', scopes: ['repo', 'module', 'folder'], available: true, reason: null });
    expect(g.diagrams.map((c) => [c.scope.kind, c.scope.path, c.title])).toEqual([
      ['repo', null, 'Test map'],
      ['module', 'lib/vendor', 'Test map of lib/vendor'],
      ['module', 'src/auth', 'Test map of src/auth'],
      ['module', 'src/billing', 'Test map of src/billing'],
      ['module', 'src/orders', 'Test map of src/orders'],
      ['module', 'src/util', 'Test map of src/util'],
    ]);
    expect(g.diagrams[0].counts).toEqual({ modules: 5, tested: 4, analysable: 7 });
    expect(g.diagrams.find((c) => c.scope.path === ORDERS).counts).toEqual({ tested: 2, analysable: 3 });
  });

  it('gets the repo view and a module / folder scope', () => {
    ctx = makeTempDb();
    seedTestMap(ctx.db);
    const h = handlers();
    expect(h.get('test_map').nodes.every((n) => n.kind === 'module')).toBe(true);
    expect(h.get('test_map', { kind: 'module', path: ORDERS }).nodes.some((n) => n.kind === 'test')).toBe(true);
    expect(h.get('test_map', { kind: 'folder', path: 'src/orders/' }).scope).toEqual({ kind: 'folder', path: 'src/orders' });
    expect(() => h.get('test_map', { kind: 'lockfile', path: 'x' })).toThrow(TypeError);
  });

  it('falls back to an unavailable test map without a repo', () => {
    const h = noRepo();
    expect(h.list().testGroups.map((g) => [g.type, g.available])).toEqual([['test_map', false]]);
    const d = h.get('test_map', { kind: 'module', path: ORDERS });
    expect(d).toMatchObject({ type: 'test_map', available: false, scope: { kind: 'module', path: ORDERS } });
  });
});

describe('test map Mermaid and PlantUML (golden files)', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedTestMap(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  it.each([
    ['module', { kind: 'module', path: ORDERS }],
    ['repo', { kind: 'repo', path: null }],
  ])('matches the %s scope golden files', (name, scope) => {
    const d = getDiagram(ctx.db, COMMIT_A, 'test_map', scope);
    const mmd = diagramSource(d, 'mermaid');
    expect(mmd.supported).toBe(true);
    expect(mmd.text.split('\n')[3]).toBe('flowchart LR');
    expect(mmd.text).toBe(golden(`test_map-${name}.mmd`, mmd.text));
    const puml = diagramSource(d, 'plantuml');
    expect(puml.supported).toBe(true);
    expect(puml.text).toBe(golden(`test_map-${name}.puml`, puml.text));
  });

  it('colours nodes by status in both formats', () => {
    const d = getDiagram(ctx.db, COMMIT_A, 'test_map', { kind: 'module', path: ORDERS });
    const mmd = diagramSource(d, 'mermaid').text;
    for (const cls of ['tested', 'untested', 'notanalysed', 'test']) expect(mmd).toMatch(new RegExp(`classDef ${cls} `));
    const puml = diagramSource(d, 'plantuml').text;
    expect(puml).toContain('<<untested>>');
    expect(puml).toContain('<<not analysed>>');
  });
});
