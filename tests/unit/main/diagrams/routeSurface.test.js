// Route surface builder and diagrams:list / diagrams:get (STAPI-008, epic 20
// FR-140, FR-142): Epic 19 routes grouped by path prefix with method, path,
// handler and module, each tagged from metric_route_doc (documented,
// undocumented), the OpenAPI operations no route matches (declared but not
// found), and the route tree as an Epic 17 graph model. Seeded with
// routeSurfaceSeed.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildRouteSurface, routeSurfaceBuilder } from '../../../../src/main/diagrams/builders/routeSurface.js';
import { createDiagramContext } from '../../../../src/main/diagrams/diagramContext.js';
import { listDiagrams, getDiagram, emptyDiagramList, unavailableDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { SURFACE_DIAGRAM_TYPES, routePrefix } from '../../../../src/shared/diagrams/routeSurfaceModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedRouteSurface, REPO_SCOPE, ORDERS_FILE, USERS_FILE, HEALTH_FILE, SPEC_FILE } from './routeSurfaceSeed.js';

const routeKey = (r) => `${r.method} ${r.path}`;

describe('routePrefix', () => {
  it('groups by the first resource segment, keeping api and version segments in front of it', () => {
    expect(routePrefix('/orders/:id')).toBe('/orders');
    expect(routePrefix('/orders')).toBe('/orders');
    expect(routePrefix('/api/v1/orders/{id}/items')).toBe('/api/v1/orders');
    expect(routePrefix('/api/v2.1/users')).toBe('/api/v2.1/users');
    expect(routePrefix('/api')).toBe('/api');
    expect(routePrefix('/api/v1')).toBe('/api/v1');
  });

  it('stops at a parameter and puts the root and parameter-only paths under /', () => {
    expect(routePrefix('/')).toBe('/');
    expect(routePrefix('')).toBe('/');
    expect(routePrefix('/:id')).toBe('/');
    expect(routePrefix('/api/{version}/orders')).toBe('/api');
    expect(routePrefix('/<int:id>')).toBe('/');
    expect(routePrefix('//Orders//')).toBe('/Orders');
  });
});

describe('route surface builder', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedRouteSurface(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const surface = (db = ctx.db) => buildRouteSurface(createDiagramContext(db, COMMIT_A));

  it('groups the Epic 19 routes and the unmatched OpenAPI operations by path prefix, in prefix order', () => {
    const s = surface();
    expect(s.prefixes.map((p) => p.prefix)).toEqual(['/api/v1/invoices', '/api/v1/orders', '/health', '/status', '/users']);
    const orders = s.prefixes.find((p) => p.prefix === '/api/v1/orders');
    expect(orders.routes.map(routeKey)).toEqual(['GET /api/v1/orders', 'POST /api/v1/orders', 'GET /api/v1/orders/:id']);
    expect(orders.declared.map(routeKey)).toEqual(['PUT /api/v1/orders/{id}']);
    expect(s.prefixes.find((p) => p.prefix === '/users').routes.map(routeKey)).toEqual(['DELETE /users/:id', 'GET /users/:id']);
    expect(s.prefixes.find((p) => p.prefix === '/status')).toMatchObject({ routes: [], declared: [{ method: 'DELETE', path: '/status' }] });
  });

  it('returns method, path, handler and module per route, the handler resolved to its definition', () => {
    const all = surface().prefixes.flatMap((p) => p.routes);
    const by = (k) => all.find((r) => routeKey(r) === k);
    expect(by('GET /api/v1/orders')).toMatchObject({
      method: 'GET',
      path: '/api/v1/orders',
      handler: 'listOrders',
      module: 'src/orders',
      framework: 'express',
      file: ORDERS_FILE,
      line: 5,
      handlerResolved: true,
      handlerFile: ORDERS_FILE,
      handlerLine: 10,
      scope: { kind: 'route', path: ORDERS_FILE, method: 'GET', route: '/api/v1/orders', line: 5 },
    });
    expect(by('GET /users/:id')).toMatchObject({ handler: 'UsersController.findOne', module: 'src/users', handlerResolved: true, handlerFile: USERS_FILE, handlerLine: 8 });
    // No symbol on the route: resolved by its qualified name.
    expect(by('DELETE /users/:id')).toMatchObject({ handlerResolved: true, handlerFile: USERS_FILE, handlerLine: 15 });
    // An inline handler is not a function: it opens at the registration line.
    expect(by('GET /api/v1/orders/:id')).toMatchObject({ handlerResolved: false, handlerFile: ORDERS_FILE, handlerLine: 7 });
    expect(by('GET /health')).toMatchObject({ module: 'src', handlerFile: HEALTH_FILE, handlerLine: 3 });
  });

  it('tags each route documented or undocumented from metric_route_doc, with the spec file of a documented one', () => {
    const s = surface();
    expect(s.documentation).toBe(true);
    const tags = Object.fromEntries(s.prefixes.flatMap((p) => p.routes).map((r) => [routeKey(r), r.doc]));
    expect(tags).toEqual({
      'GET /api/v1/orders': 'documented',
      'POST /api/v1/orders': 'documented',
      'GET /api/v1/orders/:id': 'undocumented',
      'GET /users/:id': 'documented',
      'DELETE /users/:id': 'undocumented',
      'GET /health': 'undocumented',
    });
    const listOrders = s.prefixes[1].routes[0];
    expect(listOrders.openapiFile).toBe(SPEC_FILE);
  });

  it('returns the declared-but-not-found operations with their spec file, line and operation id', () => {
    const declared = surface().prefixes.flatMap((p) => p.declared);
    expect(declared).toEqual([
      expect.objectContaining({ method: 'GET', path: '/api/v1/invoices', doc: 'declared_not_found', openapiFile: SPEC_FILE, line: 40, operationId: null, prefix: '/api/v1/invoices' }),
      expect.objectContaining({ method: 'PUT', path: '/api/v1/orders/{id}', doc: 'declared_not_found', openapiFile: SPEC_FILE, line: 30, operationId: 'updateOrder' }),
      expect.objectContaining({ method: 'DELETE', path: '/status', line: 50, operationId: 'deleteStatus' }),
    ]);
  });

  it('counts routes, prefixes, undocumented routes and unmatched operations', () => {
    expect(surface().counts).toEqual({ routes: 6, prefixes: 5, documented: 3, undocumented: 3, notFound: 3 });
  });

  it('leaves routes untagged when the repo has no OpenAPI file', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { spec: false });
      const s = surface(other.db);
      expect(s.documentation).toBe(false);
      expect(s.prefixes.flatMap((p) => p.routes).every((r) => r.doc === null)).toBe(true);
      expect(s.prefixes.flatMap((p) => p.declared)).toEqual([]);
      expect(s.counts).toEqual({ routes: 6, prefixes: 3, documented: 0, undocumented: 0, notFound: 0 });
    } finally {
      other.cleanup();
    }
  });

  it('is identical whatever the row ids', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { shuffle: true });
      expect(surface(other.db)).toEqual(surface());
      expect(getDiagram(other.db, COMMIT_A, 'route_surface')).toEqual(getDiagram(ctx.db, COMMIT_A, 'route_surface'));
    } finally {
      other.cleanup();
    }
  });
});

describe('route surface diagram model (diagrams:get)', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedRouteSurface(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const model = () => getDiagram(ctx.db, COMMIT_A, 'route_surface', REPO_SCOPE);

  it('is an Epic 17 graph model: a prefix node per group, linked to its route and declared nodes', () => {
    const m = model();
    expect(m).toMatchObject({ type: 'route_surface', kind: 'graph', title: 'Route surface', scope: { kind: 'repo', path: null }, available: true, source: 'express, nestjs' });
    expect(m.nodes.map((n) => n.id)).toEqual([
      'prefix:/api/v1/invoices',
      `declared:GET /api/v1/invoices@${SPEC_FILE}:40`,
      'prefix:/api/v1/orders',
      `route:GET /api/v1/orders@${ORDERS_FILE}:5`,
      `route:POST /api/v1/orders@${ORDERS_FILE}:6`,
      `route:GET /api/v1/orders/:id@${ORDERS_FILE}:7`,
      `declared:PUT /api/v1/orders/{id}@${SPEC_FILE}:30`,
      'prefix:/health',
      `route:GET /health@${HEALTH_FILE}:2`,
      'prefix:/status',
      `declared:DELETE /status@${SPEC_FILE}:50`,
      'prefix:/users',
      `route:DELETE /users/:id@${USERS_FILE}:14`,
      `route:GET /users/:id@${USERS_FILE}:7`,
    ]);
    expect(m.edges).toHaveLength(9);
    expect(m.edges.every((e) => e.kind === 'contains')).toBe(true);
    expect(m.edges.find((e) => e.to === `route:GET /health@${HEALTH_FILE}:2`).from).toBe('prefix:/health');
  });

  it('puts method, path, handler, module and the documentation tag on each route node, the handler as its click target', () => {
    const m = model();
    const n = m.nodes.find((x) => x.id === `route:GET /api/v1/orders/:id@${ORDERS_FILE}:7`);
    expect(n).toMatchObject({
      kind: 'route',
      label: 'GET /api/v1/orders/:id',
      source: { path: ORDERS_FILE, line: 7 },
      ref: { kind: 'function', path: ORDERS_FILE, line: 7 },
      attrs: { method: 'GET', path: '/api/v1/orders/:id', module: 'src/orders', doc: 'undocumented', handlerResolved: false, prefix: '/api/v1/orders' },
    });
    expect(n.attrs.routeScope).toEqual({ kind: 'route', path: ORDERS_FILE, method: 'GET', route: '/api/v1/orders/:id', line: 7 });
    const list = m.nodes.find((x) => x.id === `route:GET /api/v1/orders@${ORDERS_FILE}:5`);
    expect(list.ref).toEqual({ kind: 'function', path: ORDERS_FILE, line: 10, name: 'listOrders' });
    expect(list.attrs).toMatchObject({ handler: 'listOrders', doc: 'documented', openapiFile: SPEC_FILE });
    const prefix = m.nodes.find((x) => x.id === 'prefix:/api/v1/orders');
    expect(prefix).toMatchObject({ kind: 'prefix', label: '/api/v1/orders', ref: null, attrs: { routes: 3, documented: 2, undocumented: 1, notFound: 1 } });
  });

  it('puts the spec file and line on a declared-but-not-found node', () => {
    const n = model().nodes.find((x) => x.kind === 'declared' && x.attrs.path === '/status');
    expect(n).toMatchObject({
      label: 'DELETE /status',
      source: { path: SPEC_FILE, line: 50 },
      ref: { kind: 'file', path: SPEC_FILE, line: 50 },
      attrs: { method: 'DELETE', doc: 'declared_not_found', openapiFile: SPEC_FILE, operationId: 'deleteStatus' },
    });
  });

  it('states undocumented routes and unmatched OpenAPI paths in the footer notes', () => {
    const labels = model().completeness.notes.map((n) => n.label);
    expect(labels).toContain('3 undocumented routes');
    expect(labels).toContain('3 OpenAPI paths not matched');
  });

  it('says routes are not tagged when there is no OpenAPI file', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { spec: false });
      const m = getDiagram(other.db, COMMIT_A, 'route_surface');
      expect(m.nodes.filter((n) => n.kind === 'declared')).toEqual([]);
      expect(m.nodes.filter((n) => n.kind === 'route').every((n) => n.attrs.doc === null)).toBe(true);
      expect(m.completeness.notes.map((n) => n.label)).toEqual(['No OpenAPI file in the repository: routes are not tagged']);
    } finally {
      other.cleanup();
    }
  });

  it('takes the repo scope by default and no other', () => {
    expect(getDiagram(ctx.db, COMMIT_A, 'route_surface').scope).toEqual({ kind: 'repo', path: null });
    expect(() => getDiagram(ctx.db, COMMIT_A, 'route_surface', { kind: 'module', path: 'src' })).toThrow(TypeError);
  });

  it('keeps prefix nodes when the node limit is lower than the routes', () => {
    const m = getDiagram(ctx.db, COMMIT_A, 'route_surface', REPO_SCOPE, { limit: 6 });
    expect(m.nodes.filter((n) => n.kind === 'prefix')).toHaveLength(5);
    expect(m.completeness).toMatchObject({ truncated: true, shown: 6, total: 14 });
  });

  it('is unavailable with the reason until Transform has finished', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { transform: 'running' });
      expect(getDiagram(other.db, COMMIT_A, 'route_surface')).toMatchObject({ type: 'route_surface', available: false, reason: 'Waiting for Transform structure & history' });
    } finally {
      other.cleanup();
    }
  });
});

describe('route surface in diagrams:list', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedRouteSurface(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  it('documents its type', () => {
    expect(SURFACE_DIAGRAM_TYPES).toEqual(['route_surface']);
  });

  it('lists the route surface card for the repo', () => {
    const list = listDiagrams(ctx.db, COMMIT_A);
    expect(list.surfaceGroups).toEqual([
      {
        type: 'route_surface',
        label: 'Route surface',
        kind: 'graph',
        stage: 'transform',
        scopes: ['repo'],
        available: true,
        reason: null,
        diagrams: [
          {
            type: 'route_surface',
            scope: { kind: 'repo', path: null },
            title: 'Route surface',
            source: 'express, nestjs',
            counts: { routes: 6, prefixes: 5, documented: 3, undocumented: 3, notFound: 3 },
          },
        ],
      },
    ]);
    expect(list.groups.map((g) => g.type)).not.toContain('route_surface');
  });

  it('has no card when there are no routes and no OpenAPI operations', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { spec: false });
      other.db.exec('DELETE FROM raw_route');
      expect(listDiagrams(other.db, COMMIT_A).surfaceGroups[0]).toMatchObject({ available: true, diagrams: [] });
      expect(routeSurfaceBuilder.cards(createDiagramContext(other.db, COMMIT_A))).toEqual([]);
    } finally {
      other.cleanup();
    }
  });

  it('is unavailable with a reason until Transform has finished, and without a database', () => {
    const other = makeTempDb();
    try {
      seedRouteSurface(other.db, { transform: 'running' });
      expect(listDiagrams(other.db, COMMIT_A).surfaceGroups[0]).toMatchObject({ available: false, reason: 'Waiting for Transform structure & history', diagrams: [] });
    } finally {
      other.cleanup();
    }
    expect(emptyDiagramList(null).surfaceGroups).toEqual([
      { type: 'route_surface', label: 'Route surface', kind: 'graph', stage: 'transform', scopes: ['repo'], available: false, reason: 'No analysed repository is open', diagrams: [] },
    ]);
    expect(unavailableDiagram(null, 'route_surface', REPO_SCOPE)).toMatchObject({ type: 'route_surface', kind: 'graph', available: false });
  });

  it('is served by the diagrams:list and diagrams:get IPC handlers', () => {
    const h = createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
    expect(h.list().surfaceGroups[0].diagrams).toHaveLength(1);
    expect(h.get('route_surface', REPO_SCOPE).nodes[0].id).toBe('prefix:/api/v1/invoices');
    expect(() => h.get('route_surface', { kind: 'file', path: 'a.ts' })).toThrow(TypeError);
    const none = createDiagramHandlers({ query: () => null, headSha: () => null });
    expect(none.list().surfaceGroups[0].available).toBe(false);
    expect(none.get('route_surface', REPO_SCOPE).available).toBe(false);
  });
});
