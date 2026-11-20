// Module API builder and diagrams:list / diagrams:get (STAPI-006, epic 20
// FR-141): a module's exported symbols with kind and signature (parameter
// text read from the definition, return type text from raw_symbol), the other
// modules that import each one (metric_import_edge, narrowed by raw_import
// names), consumer boxes, long signatures truncated with the full text kept,
// and the module API as an Epic 17 box model. Seeded with moduleApiSeed.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildModuleApi, moduleApiBuilder } from '../../../../src/main/diagrams/builders/moduleApi.js';
import { createDiagramContext } from '../../../../src/main/diagrams/diagramContext.js';
import { listDiagrams, getDiagram, emptyDiagramList, unavailableDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { SIGNATURE_MAX, API_DIAGRAM_TYPES } from '../../../../src/shared/diagrams/moduleApiModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import {
  seedModuleApi,
  ORDERS_SCOPE,
  SERVICE_FILE,
  TYPES_FILE,
  INTERNAL_FILE,
  WEB_FILE,
  JOBS_FILE,
  JOBS_FILE_2,
  LONG_PARAMS,
} from './moduleApiSeed.js';

const symId = (path, name, line) => `sym:${path}#${name}@${line}`;
const byName = (api, name) => api.symbols.find((s) => s.name === name);

describe('module API builder', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedModuleApi(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const api = (module = 'src/orders') => buildModuleApi(createDiagramContext(ctx.db, COMMIT_A), module);

  it('lists every exported top-level symbol of the module in path and line order, leaving out generated files and private symbols', () => {
    const a = api();
    expect(a.module).toBe('src/orders');
    expect(a.symbols.map((s) => s.name)).toEqual(['go', 'MAX_ITEMS', 'createOrder', 'cancelOrder', 'OrderService', 'Order']);
    expect(a.symbols.map((s) => s.name)).not.toContain('helper');
    expect(a.symbols.map((s) => s.name)).not.toContain('create');
    expect(a.symbols.map((s) => s.name)).not.toContain('SCHEMA');
  });

  it('gives each symbol its kind, file, definition line and id', () => {
    const a = api();
    expect(a.symbols.map((s) => [s.name, s.kind])).toEqual([
      ['go', 'function'],
      ['MAX_ITEMS', 'variable'],
      ['createOrder', 'function'],
      ['cancelOrder', 'function'],
      ['OrderService', 'class'],
      ['Order', 'interface'],
    ]);
    expect(byName(a, 'createOrder')).toMatchObject({ file: SERVICE_FILE, line: 6, id: symId(SERVICE_FILE, 'createOrder', 6) });
    expect(byName(a, 'Order')).toMatchObject({ file: TYPES_FILE, line: 1 });
    expect(byName(a, 'go')).toMatchObject({ file: INTERNAL_FILE, line: 2 });
  });

  it('reads the parameter text from the definition and the return type text from the symbol', () => {
    const a = api();
    const create = byName(a, 'createOrder');
    expect(create.params).toBe('input: OrderInput, opts?: CreateOptions');
    expect(create.returnType).toBe('Promise<Order>');
    expect(create.signature).toBe('createOrder(input: OrderInput, opts?: CreateOptions): Promise<Order>');
    // An arrow function with no parameters and no annotation.
    expect(byName(a, 'go')).toMatchObject({ params: '', returnType: null, signature: 'go()' });
  });

  it('reads parameters written over several lines as one line of text', () => {
    const cancel = byName(api(), 'cancelOrder');
    expect(cancel.params).toBe(LONG_PARAMS);
    expect(cancel.signature).toBe(`cancelOrder(${LONG_PARAMS}): Promise<CancellationResult>`);
  });

  it('gives constants their type and classes and interfaces their name as the signature', () => {
    const a = api();
    expect(byName(a, 'MAX_ITEMS')).toMatchObject({ params: null, returnType: 'number', signature: 'MAX_ITEMS: number' });
    expect(byName(a, 'OrderService')).toMatchObject({ params: null, returnType: null, signature: 'OrderService' });
    expect(byName(a, 'Order').signature).toBe('Order');
  });

  it('marks long signatures truncated while keeping the full text', () => {
    const cancel = byName(api(), 'cancelOrder');
    expect(cancel.truncated).toBe(true);
    expect(cancel.shortSignature.length).toBeLessThanOrEqual(SIGNATURE_MAX);
    expect(cancel.shortSignature).toContain('…');
    expect(cancel.signature.length).toBeGreaterThan(SIGNATURE_MAX);
    expect(byName(api(), 'createOrder').truncated).toBe(false);
    expect(byName(api(), 'createOrder').shortSignature).toBe(byName(api(), 'createOrder').signature);
  });

  it('lists the other modules that import each symbol: one used by two modules, one by none', () => {
    const a = api();
    expect(byName(a, 'createOrder').consumers).toEqual(['src/jobs', 'src/web']);
    expect(byName(a, 'OrderService').consumers).toEqual(['src/web']);
    expect(byName(a, 'MAX_ITEMS').consumers).toEqual([]);
    expect(byName(a, 'cancelOrder').consumers).toEqual([]);
    expect(byName(a, 'go').consumers).toEqual([]);
  });

  it('does not count imports from inside the module as consumers', () => {
    const a = api();
    expect(a.consumers.map((c) => c.module)).not.toContain('src/orders');
  });

  it('counts a whole-module import as using every exported symbol of the imported file', () => {
    const a = api();
    expect(byName(a, 'Order').consumers).toEqual(['src/jobs']);
    expect(a.consumers.find((c) => c.module === 'src/jobs').wholeModule).toBe(true);
    expect(a.consumers.find((c) => c.module === 'src/web').wholeModule).toBe(false);
  });

  it('lists consuming modules with their files, import count and the symbols they use, in module order', () => {
    expect(api().consumers).toEqual([
      { module: 'src/jobs', files: [JOBS_FILE_2, JOBS_FILE], importCount: 3, symbols: ['createOrder', 'Order'], wholeModule: true },
      { module: 'src/web', files: [WEB_FILE], importCount: 1, symbols: ['createOrder', 'OrderService'], wholeModule: false },
    ]);
  });

  it('returns an empty API for a module with no exported symbols', () => {
    const a = api('src/web');
    expect(a.symbols).toEqual([]);
    expect(a.consumers).toEqual([]);
  });

  it('is identical whatever the row ids', () => {
    const other = makeTempDb();
    try {
      seedModuleApi(other.db, { shuffle: true });
      const b = buildModuleApi(createDiagramContext(other.db, COMMIT_A), 'src/orders');
      expect(JSON.stringify(b)).toBe(JSON.stringify(api()));
    } finally {
      other.cleanup();
    }
  });
});

describe('module API diagram model (diagrams:get)', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedModuleApi(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const get = (scope = ORDERS_SCOPE, options) => getDiagram(ctx.db, COMMIT_A, 'module_api', scope, options);

  it('is an Epic 17 box model: one box listing the public API, one box per consuming module', () => {
    const d = get();
    expect(d).toMatchObject({ type: 'module_api', kind: 'box', available: true, reason: null, nodes: [], commits: [] });
    expect(d.title).toBe('Public API of src/orders');
    expect(d.source).toBe('src/orders');
    expect(d.scope).toEqual({ kind: 'module', path: 'src/orders' });
    expect(d.boxes.map((b) => b.id)).toEqual(['api:src/orders', 'consumer:src/jobs', 'consumer:src/web']);
    const box = d.boxes[0];
    expect(box).toMatchObject({ label: 'src/orders', kind: 'module', stereotype: 'module API' });
    expect(box.rows.map((r) => r.label)).toEqual(['go', 'MAX_ITEMS', 'createOrder', 'cancelOrder', 'OrderService', 'Order']);
  });

  it('puts kind, signature and consumers on each API row, and the definition line as its source', () => {
    const row = get().boxes[0].rows.find((r) => r.label === 'createOrder');
    expect(row).toMatchObject({
      id: symId(SERVICE_FILE, 'createOrder', 6),
      kind: 'function',
      visibility: 'public',
      flags: [],
      source: { path: SERVICE_FILE, line: 6 },
      signature: 'createOrder(input: OrderInput, opts?: CreateOptions): Promise<Order>',
      params: 'input: OrderInput, opts?: CreateOptions',
      returnType: 'Promise<Order>',
      consumers: ['src/jobs', 'src/web'],
      truncated: false,
    });
    expect(row.type).toBe('(input: OrderInput, opts?: CreateOptions): Promise<Order>');
  });

  it('keeps the full signature of a long one in the model and a truncated one for display', () => {
    const row = get().boxes[0].rows.find((r) => r.label === 'cancelOrder');
    expect(row.signature).toBe(`cancelOrder(${LONG_PARAMS}): Promise<CancellationResult>`);
    expect(row.params).toBe(LONG_PARAMS);
    expect(row.truncated).toBe(true);
    expect(row.shortSignature.length).toBeLessThanOrEqual(SIGNATURE_MAX);
    expect(row.type.length).toBeLessThan(row.signature.length);
  });

  it('lists the used symbols in each consumer box, opening the consumer file, and links it to the API box', () => {
    const d = get();
    const web = d.boxes.find((b) => b.id === 'consumer:src/web');
    expect(web).toMatchObject({ label: 'src/web', kind: 'module', stereotype: 'consumer' });
    expect(web.rows.map((r) => [r.label, r.kind])).toEqual([
      ['createOrder', 'uses'],
      ['OrderService', 'uses'],
    ]);
    expect(web.rows[0].source).toEqual({ path: WEB_FILE, line: null });
    expect(d.edges.map((e) => [e.from, e.to, e.kind, e.weight])).toEqual([
      ['consumer:src/jobs', 'api:src/orders', 'imports', 3],
      ['consumer:src/web', 'api:src/orders', 'imports', 1],
    ]);
  });

  it('notes symbols with no consumers and whole-module imports in the footer', () => {
    const notes = get().completeness.notes;
    expect(notes.find((n) => n.key === 'unused_exports')).toMatchObject({ count: 3, label: '3 exported symbols not imported by another module' });
    expect(notes.find((n) => n.key === 'whole_module_imports')).toMatchObject({ count: 1 });
  });

  it('keeps the API box when the box limit is lower than the consumers', () => {
    const d = get(ORDERS_SCOPE, { limit: 2 });
    expect(d.boxes[0].id).toBe('api:src/orders');
    expect(d.boxes).toHaveLength(2);
    expect(d.completeness.truncated).toBe(true);
  });

  it('needs a module scope', () => {
    expect(() => getDiagram(ctx.db, COMMIT_A, 'module_api')).toThrow(TypeError);
    expect(() => getDiagram(ctx.db, COMMIT_A, 'module_api', { kind: 'file', path: SERVICE_FILE })).toThrow(TypeError);
  });

  it('is unavailable with the reason until Transform has finished', () => {
    const other = makeTempDb();
    try {
      seedModuleApi(other.db, { transform: 'running' });
      const d = getDiagram(other.db, COMMIT_A, 'module_api', ORDERS_SCOPE);
      expect(d).toMatchObject({ type: 'module_api', kind: 'box', available: false, reason: 'Waiting for Transform structure & history', boxes: [] });
    } finally {
      other.cleanup();
    }
  });
});

describe('module API in diagrams:list', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedModuleApi(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  it('documents its type', () => {
    expect(API_DIAGRAM_TYPES).toEqual(['module_api']);
  });

  it('lists one module API card per module with exported symbols', () => {
    const list = listDiagrams(ctx.db, COMMIT_A);
    expect(list.apiGroups).toHaveLength(1);
    const g = list.apiGroups[0];
    expect(g).toMatchObject({ type: 'module_api', label: 'Module API', kind: 'box', stage: 'transform', scopes: ['module'], available: true, reason: null });
    expect(g.diagrams).toEqual([
      { type: 'module_api', scope: { kind: 'module', path: 'src/orders' }, title: 'Public API of src/orders', source: 'src/orders', counts: { symbols: 6, consumers: 2 } },
    ]);
    // The Epic 17 groups are unchanged.
    expect(list.groups.map((x) => x.type)).not.toContain('module_api');
  });

  it('is unavailable with a reason until Transform has finished', () => {
    const other = makeTempDb();
    try {
      seedModuleApi(other.db, { transform: 'running' });
      const g = listDiagrams(other.db, COMMIT_A).apiGroups[0];
      expect(g).toMatchObject({ type: 'module_api', available: false, reason: 'Waiting for Transform structure & history', diagrams: [] });
    } finally {
      other.cleanup();
    }
  });

  it('has an unavailable module API group and model without a database', () => {
    expect(emptyDiagramList(null).apiGroups).toEqual([
      { type: 'module_api', label: 'Module API', kind: 'box', stage: 'transform', scopes: ['module'], available: false, reason: 'No analysed repository is open', diagrams: [] },
    ]);
    expect(unavailableDiagram(null, 'module_api', ORDERS_SCOPE)).toMatchObject({ type: 'module_api', kind: 'box', available: false });
  });

  it('cards() skips modules that export nothing', () => {
    const c = createDiagramContext(ctx.db, COMMIT_A);
    expect(moduleApiBuilder.cards(c).map((x) => x.scope.path)).toEqual(['src/orders']);
  });

  it('is served by the diagrams:list and diagrams:get IPC handlers', () => {
    const h = createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
    expect(h.list().apiGroups[0].diagrams).toHaveLength(1);
    expect(h.get('module_api', ORDERS_SCOPE).boxes[0].id).toBe('api:src/orders');
    expect(() => h.get('module_api', { kind: 'repo' })).toThrow(TypeError);
    const none = createDiagramHandlers({ query: () => null, headSha: () => null });
    expect(none.list().apiGroups[0].available).toBe(false);
    expect(none.get('module_api', ORDERS_SCOPE).available).toBe(false);
  });
});
