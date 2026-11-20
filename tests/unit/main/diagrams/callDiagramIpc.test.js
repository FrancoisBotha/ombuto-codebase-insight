// diagrams:list / diagrams:get for the call graph and request flow (CALLG-007,
// epic 19 FR-131, FR-132, FR-134): the list's call groups and detected routes,
// function and route scopes, argument validation, stage unlock and the
// no-repo fallbacks, through the IPC handlers main registers.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { DIAGRAM_TYPES } from '../../../../src/shared/diagrams/diagramModel.js';
import { CALL_DIAGRAM_TYPES } from '../../../../src/shared/diagrams/callDiagramModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedCallGraph, ORDERS_ROUTE, fnScope, ROUTES_FILE, SERVICE_FILE, CHAIN_FILE, FAN_FILE } from './callGraphSeed.js';

describe('diagrams:list / diagrams:get for call graphs and request flows', () => {
  let ctx;
  afterEach(() => ctx?.cleanup());

  const handlers = () => createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
  const noRepo = () => createDiagramHandlers({ query: () => null, headSha: () => null });

  describe('with an analysed repo', () => {
    beforeEach(() => {
      ctx = makeTempDb();
      seedCallGraph(ctx.db);
    });

    it('lists call graph and request flow next to the Epic 17 groups', () => {
      const list = handlers().list();
      expect(list.groups.map((g) => g.type)).toEqual(DIAGRAM_TYPES);
      expect(CALL_DIAGRAM_TYPES).toEqual(['call_graph', 'request_flow']);
      expect(list.callGroups.map((g) => [g.type, g.kind, g.available, g.reason])).toEqual([
        ['call_graph', 'graph', true, null],
        ['request_flow', 'sequence', true, null],
      ]);
      expect(list.callGroups[0]).toMatchObject({ label: 'Call graph', stage: 'transform', scopes: ['function', 'route'] });
      expect(list.callGroups[1]).toMatchObject({ label: 'Request flow', stage: 'transform', scopes: ['route', 'function'] });
    });

    it('lists the detected routes (method, path, framework), leaving excluded files out', () => {
      const list = handlers().list();
      expect(list.routes.map((r) => [r.method, r.path, r.framework])).toEqual([
        ['GET', '/health', 'express'],
        ['POST', '/orders', 'express'],
      ]);
      const orders = list.routes.find((r) => r.path === '/orders');
      expect(orders).toMatchObject({
        file: ROUTES_FILE,
        line: 11,
        handler: 'createOrder',
        handlerResolved: true,
        source: { path: ROUTES_FILE, line: 11 },
        scope: { kind: 'route', path: ROUTES_FILE, method: 'POST', route: '/orders' },
      });
      expect(list.routes.find((r) => r.path === '/health').handlerResolved).toBe(false);
      const cards = list.callGroups.find((g) => g.type === 'request_flow').diagrams;
      expect(cards.map((c) => c.title)).toEqual(['GET /health', 'POST /orders']);
      expect(cards[1]).toMatchObject({ type: 'request_flow', scope: orders.scope, source: ROUTES_FILE, counts: { framework: 'express' } });
    });

    it('gets a request flow for a route scope and a call graph for a function scope', () => {
      const h = handlers();
      const route = h.list().routes.find((r) => r.path === '/orders');
      const flow = h.get('request_flow', route.scope, { depth: 1 });
      expect(flow.messages.filter((m) => m.kind === 'call').map((m) => m.label)).toEqual(['POST /orders', 'await svc.create()', 'svc.notify()']);
      const g = h.get('call_graph', fnScope(SERVICE_FILE, 'OrderService.create'), { depth: 1, external: true });
      expect(g.nodes.map((n) => n.label)).toContain('createOrder');
      expect(g.completeness.notes.find((n) => n.key === 'calls_unresolved').label).toBe('12 of 92 calls unresolved');
      // A route opens a call graph on its handler; a function opens a request flow from it.
      expect(h.get('call_graph', ORDERS_ROUTE).nodes.find((n) => n.attrs.isFocus).label).toBe('createOrder');
      expect(h.get('request_flow', fnScope(CHAIN_FILE, 'a'), { depth: 1 }).messages.map((m) => m.label)).toEqual(['b()']);
      // A function scope may name the line when two functions share a name.
      expect(h.get('call_graph', { kind: 'function', path: CHAIN_FILE, name: 'c', line: 3 }).nodes.some((n) => n.attrs.isFocus)).toBe(true);
    });

    it('applies the depth limit and the message cap from options', () => {
      const h = handlers();
      expect(h.get('call_graph', fnScope(CHAIN_FILE, 'c'), { depth: 2 }).nodes).toHaveLength(5);
      const capped = h.get('request_flow', fnScope(FAN_FILE, 'fan'), { cap: 5 });
      expect(capped.completeness).toMatchObject({ shown: 5, total: 50, truncated: true, limit: 5 });
    });

    it('rejects bad types, scopes and options', () => {
      const h = handlers();
      expect(() => h.get('call_graph')).toThrow(TypeError);
      expect(() => h.get('request_flow', null)).toThrow(TypeError);
      expect(() => h.get('call_graph', { kind: 'repo' })).toThrow(TypeError);
      expect(() => h.get('call_graph', { kind: 'function', path: ROUTES_FILE })).toThrow(TypeError);
      expect(() => h.get('call_graph', { kind: 'function', path: '', name: 'x' })).toThrow(TypeError);
      expect(() => h.get('call_graph', { kind: 'function', path: ROUTES_FILE, name: 'x', line: 'one' })).toThrow(TypeError);
      expect(() => h.get('request_flow', { kind: 'route', path: ROUTES_FILE, route: '/orders' })).toThrow(TypeError);
      expect(() => h.get('request_flow', { kind: 'route', path: ROUTES_FILE, method: 'POST' })).toThrow(TypeError);
      expect(() => h.get('request_flow', ORDERS_ROUTE, 'x')).toThrow(TypeError);
      // Method case and path slashes are normalised.
      const flow = h.get('request_flow', { kind: 'route', path: `./${ROUTES_FILE}`, method: 'post', route: '/orders' }, { depth: 1 });
      expect(flow.scope).toEqual(ORDERS_ROUTE);
      expect(flow.available).toBe(true);
    });
  });

  it('keeps the call types unavailable until Transform has finished, while routes are listed', () => {
    ctx = makeTempDb();
    seedCallGraph(ctx.db, { transform: 'running' });
    const list = handlers().list();
    expect(list.callGroups.every((g) => g.available === false && g.reason === 'Waiting for Transform structure & history')).toBe(true);
    expect(list.routes).toHaveLength(2);
    const flow = handlers().get('request_flow', ORDERS_ROUTE);
    expect(flow).toMatchObject({ type: 'request_flow', kind: 'sequence', available: false, messages: [], participants: [] });
  });

  it('returns the call types unavailable without a repo or database', () => {
    ctx = null;
    const h = noRepo();
    const list = h.list();
    expect(list.callGroups.map((g) => g.type)).toEqual(CALL_DIAGRAM_TYPES);
    expect(list.callGroups.every((g) => g.available === false && typeof g.reason === 'string')).toBe(true);
    expect(list.routes).toEqual([]);
    expect(h.get('request_flow', ORDERS_ROUTE)).toMatchObject({ type: 'request_flow', kind: 'sequence', available: false, messages: [] });
    expect(h.get('call_graph', fnScope(ROUTES_FILE, 'createOrder'))).toMatchObject({ type: 'call_graph', kind: 'graph', available: false, nodes: [] });
    expect(() => h.get('call_graph')).toThrow(TypeError);
  });
});
