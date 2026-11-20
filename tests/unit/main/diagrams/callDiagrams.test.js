// Call graph and request flow builders (CALLG-007, epic 19 FR-131, FR-132):
// depth limits, the message cap, recursion and repeated-call collapse,
// conditional calls, external nodes, unresolved counts, call-site sources and
// byte-identical request flows. Seeded with the rows Extract files and
// Transform leave (callGraphSeed.js).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { mermaidLines } from '../../../../src/shared/diagrams/mermaid.js';
import { plantUmlLines } from '../../../../src/shared/diagrams/plantuml.js';
import { DEFAULT_SEQUENCE_MESSAGE_CAP } from '../../../../src/shared/diagrams/sequenceModel.js';
import {
  DEFAULT_CALL_GRAPH_DEPTH,
  MAX_CALL_GRAPH_DEPTH,
  DEFAULT_REQUEST_FLOW_DEPTH,
  MAX_REQUEST_FLOW_DEPTH,
  MAX_REQUEST_FLOW_MESSAGES,
} from '../../../../src/shared/diagrams/callDiagramModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import {
  seedCallGraph,
  ORDERS_ROUTE,
  fnScope,
  ROUTES_FILE,
  SERVICE_FILE,
  REPO_FILE,
  CHAIN_FILE,
  FAN_FILE,
  FAN_CALLS,
} from './callGraphSeed.js';

const fnId = (path, name, line) => `fn:${path}#${name}@${line}`;
const callLabels = (d) => d.messages.filter((m) => m.kind === 'call').map((m) => m.label);
const noteOf = (d, key) => d.completeness.notes.find((n) => n.key === key);

describe('call graph builder', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedCallGraph(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const graph = (scope, options) => getDiagram(ctx.db, COMMIT_A, 'call_graph', scope, options);

  it('documents its depth range', () => {
    expect(DEFAULT_CALL_GRAPH_DEPTH).toBeGreaterThanOrEqual(1);
    expect(MAX_CALL_GRAPH_DEPTH).toBe(3);
  });

  it('returns callers and callees of a function as an Epic 17 graph model with resolution kinds', () => {
    const d = graph(fnScope(SERVICE_FILE, 'OrderService.create'), { depth: 1 });
    expect(d).toMatchObject({ type: 'call_graph', kind: 'graph', available: true, boxes: [], commits: [] });
    expect(d.nodes.map((n) => n.id)).toEqual(
      [fnId(ROUTES_FILE, 'createOrder', 3), fnId(REPO_FILE, 'OrderRepo.insert', 3), fnId(SERVICE_FILE, 'OrderService.create', 3), fnId(SERVICE_FILE, 'OrderService.validate', 9)].sort(),
    );
    const focus = d.nodes.find((n) => n.attrs.isFocus);
    expect(focus.id).toBe(fnId(SERVICE_FILE, 'OrderService.create', 3));
    expect(focus.source).toEqual({ path: SERVICE_FILE, line: 3 });
    expect(focus.ref).toMatchObject({ kind: 'function', path: SERVICE_FILE, name: 'OrderService.create', line: 3 });
    expect(d.nodes.find((n) => n.label === 'createOrder').attrs.direction).toBe('caller');
    expect(d.nodes.find((n) => n.label === 'OrderRepo.insert').attrs.direction).toBe('callee');

    const res = Object.fromEntries(d.edges.map((e) => [`${e.from}->${e.to}`, e.attrs.resolution]));
    expect(res).toEqual({
      [`${fnId(ROUTES_FILE, 'createOrder', 3)}->${fnId(SERVICE_FILE, 'OrderService.create', 3)}`]: 'typed_receiver',
      [`${fnId(SERVICE_FILE, 'OrderService.create', 3)}->${fnId(REPO_FILE, 'OrderRepo.insert', 3)}`]: 'typed_receiver',
      [`${fnId(SERVICE_FILE, 'OrderService.create', 3)}->${fnId(SERVICE_FILE, 'OrderService.validate', 9)}`]: 'exact',
    });
    const validate = d.edges.find((e) => e.to === fnId(SERVICE_FILE, 'OrderService.validate', 9));
    expect(validate.weight).toBe(2);
    expect(validate.attrs.callCount).toBe(2);
  });

  it('puts the call site (path, line) on every edge', () => {
    const d = graph(fnScope(CHAIN_FILE, 'c'), { depth: 3, external: true });
    expect(d.edges.length).toBeGreaterThan(0);
    for (const e of d.edges) {
      expect(e.source.path).toBe(CHAIN_FILE);
      expect(Number.isInteger(e.source.line)).toBe(true);
    }
    expect(d.edges.find((e) => e.from === fnId(CHAIN_FILE, 'c', 3)).source).toEqual({ path: CHAIN_FILE, line: 3 });
  });

  it('limits callers and callees to the chosen depth, clamped to 1-3', () => {
    const names = (opts) => graph(fnScope(CHAIN_FILE, 'c'), opts).nodes.map((n) => n.label);
    expect(names({ depth: 1 })).toEqual(['b', 'c', 'd']);
    expect(names({ depth: 2 })).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(names({ depth: 0 })).toEqual(['b', 'c', 'd']);
    const deep = graph(fnScope(CHAIN_FILE, 'a'), { depth: 9 });
    expect(deep.nodes.map((n) => n.label)).toEqual(['a', 'b', 'c', 'd']);
    expect(noteOf(deep, 'depth')).toMatchObject({ count: 3 });
    expect(graph(fnScope(CHAIN_FILE, 'a')).nodes).toHaveLength(1 + DEFAULT_CALL_GRAPH_DEPTH);
    const hops = Object.fromEntries(graph(fnScope(CHAIN_FILE, 'c'), { depth: 2 }).nodes.map((n) => [n.label, n.attrs.hop]));
    expect(hops).toEqual({ a: 2, b: 1, c: 0, d: 1, e: 2 });
  });

  it('styles the name-only edge as name only', () => {
    const d = graph(fnScope(CHAIN_FILE, 'c'), { depth: 1 });
    const e = d.edges.find((x) => x.from === fnId(CHAIN_FILE, 'c', 3));
    expect(e.attrs.resolution).toBe('name_only');
    expect(e.attrs.style).toBe('dotted');
  });

  it('adds external packages as grey leaf nodes only when asked', () => {
    expect(graph(fnScope(REPO_FILE, 'OrderRepo.insert')).nodes.some((n) => n.kind === 'external')).toBe(false);
    const d = graph(fnScope(REPO_FILE, 'OrderRepo.insert'), { external: true });
    const ext = d.nodes.find((n) => n.kind === 'external');
    expect(ext).toMatchObject({ id: 'ext:pg', label: 'pg', ref: null });
    expect(ext.attrs.external).toBe(true);
    const e = d.edges.find((x) => x.to === 'ext:pg');
    expect(e).toMatchObject({ from: fnId(REPO_FILE, 'OrderRepo.insert', 3), kind: 'external', source: { path: REPO_FILE, line: 4 } });
    expect(e.attrs.resolution).toBe('external');
    // Externals hang off functions whose callees are shown, not the depth frontier.
    const shallow = graph(fnScope(SERVICE_FILE, 'OrderService.create'), { depth: 1, external: true });
    expect(shallow.nodes.some((n) => n.id === 'ext:pg')).toBe(false);
  });

  it('shows the unresolved share in the footer', () => {
    const d = graph(fnScope(ROUTES_FILE, 'createOrder'), { depth: 1 });
    // createOrder 12 of 87, create 0 of 3, notify 3 of 4.
    expect(noteOf(d, 'calls_unresolved')).toEqual({ key: 'calls_unresolved', count: 15, label: '15 of 94 calls unresolved' });
    const one = graph(fnScope(SERVICE_FILE, 'OrderService.create'), { depth: 1 });
    expect(noteOf(one, 'calls_unresolved').label).toBe('12 of 92 calls unresolved');
  });

  it('opens on a route handler and reports a function it cannot find as unavailable', () => {
    const d = graph(ORDERS_ROUTE, { depth: 1 });
    expect(d.nodes.find((n) => n.attrs.isFocus).label).toBe('createOrder');
    const missing = graph(fnScope(ROUTES_FILE, 'nope'));
    expect(missing.available).toBe(false);
    expect(missing.reason).toMatch(/not found/i);
  });
});

describe('request flow builder', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedCallGraph(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const flow = (scope, options) => getDiagram(ctx.db, COMMIT_A, 'request_flow', scope, options);

  it('documents its depth and message cap', () => {
    expect(DEFAULT_REQUEST_FLOW_DEPTH).toBe(3);
    expect(MAX_REQUEST_FLOW_DEPTH).toBeGreaterThanOrEqual(DEFAULT_REQUEST_FLOW_DEPTH);
    expect(MAX_REQUEST_FLOW_MESSAGES).toBeGreaterThanOrEqual(DEFAULT_SEQUENCE_MESSAGE_CAP);
  });

  it('walks resolved calls from the route handler in source order with files or classes as participants', () => {
    const d = flow(ORDERS_ROUTE);
    expect(d).toMatchObject({ type: 'request_flow', kind: 'sequence', available: true, title: 'Request flow: POST /orders' });
    expect(d.participants.map((p) => [p.id, p.kind])).toEqual([
      ['client', 'external'],
      [`file:${ROUTES_FILE}`, 'file'],
      [`class:${SERVICE_FILE}#OrderService`, 'class'],
      [`class:${REPO_FILE}#OrderRepo`, 'class'],
    ]);
    expect(d.participants.find((p) => p.kind === 'class').label).toBe('OrderService');
    expect(callLabels(d)).toEqual([
      'POST /orders',
      'await svc.create()',
      'this.validate() ×2',
      'this.validate() (recursive)',
      'this.repo.insert()',
      'svc.notify()',
      'this.send()',
    ]);
    expect(d.messages.filter((m) => m.kind === 'call').map((m) => m.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const files = flow(ORDERS_ROUTE, { participants: 'file' });
    expect(files.participants.map((p) => p.id)).toEqual(['client', `file:${ROUTES_FILE}`, `file:${SERVICE_FILE}`, `file:${REPO_FILE}`]);
  });

  it('carries the declared return type on returns when known', () => {
    const d = flow(ORDERS_ROUTE);
    const returns = d.messages.filter((m) => m.kind === 'return').map((m) => [m.from, m.to, m.label]);
    expect(returns).toEqual([
      [`class:${REPO_FILE}#OrderRepo`, `class:${SERVICE_FILE}#OrderService`, 'Promise<Order>'],
      [`class:${SERVICE_FILE}#OrderService`, `file:${ROUTES_FILE}`, 'Order'],
      [`class:${SERVICE_FILE}#OrderService`, `file:${ROUTES_FILE}`, ''],
      [`file:${ROUTES_FILE}`, 'client', 'Promise<void>'],
    ]);
  });

  it('puts the call site (path, line) on every call', () => {
    const d = flow(ORDERS_ROUTE);
    const sites = d.messages.filter((m) => m.kind === 'call').map((m) => m.source);
    expect(sites).toEqual([
      { path: ROUTES_FILE, line: 11 },
      { path: ROUTES_FILE, line: 4 },
      { path: SERVICE_FILE, line: 4 },
      { path: SERVICE_FILE, line: 11 },
      { path: SERVICE_FILE, line: 6 },
      { path: ROUTES_FILE, line: 6 },
      { path: SERVICE_FILE, line: 17 },
    ]);
  });

  it('collapses recursion and repeated calls', () => {
    const d = flow(ORDERS_ROUTE);
    expect(callLabels(d).filter((l) => l.startsWith('this.validate'))).toHaveLength(2);
    expect(noteOf(d, 'recursion')).toMatchObject({ count: 1 });
    expect(noteOf(d, 'repeated')).toMatchObject({ count: 1 });
  });

  it('marks conditional calls without evaluating them', () => {
    const d = flow(ORDERS_ROUTE);
    const by = (label) => d.messages.find((m) => m.label === label);
    expect(by('await svc.create()').condition).toBeNull();
    expect(by('svc.notify()').condition).toMatchObject({ kind: 'opt', label: 'if (order.notify)' });
    expect(by('this.send()').condition).toMatchObject({ kind: 'loop', label: 'for (const l of order.lines)' });
    expect(by('this.validate() (recursive)').condition).toMatchObject({ kind: 'opt', label: 'if (input.child)' });
  });

  it('stops at the depth limit, clamped to the documented maximum', () => {
    expect(callLabels(flow(ORDERS_ROUTE, { depth: 1 }))).toEqual(['POST /orders', 'await svc.create()', 'svc.notify()']);
    const two = flow(ORDERS_ROUTE, { depth: 2 });
    expect(callLabels(two)).toEqual(['POST /orders', 'await svc.create()', 'this.validate() ×2', 'this.repo.insert()', 'svc.notify()', 'this.send()']);
    expect(noteOf(two, 'depth')).toMatchObject({ count: 1 });
    expect(noteOf(two, 'depth').label).toMatch(/depth 2/);
    const chain = (depth) => callLabels(flow(fnScope(CHAIN_FILE, 'a'), { depth }));
    expect(chain(99)).toEqual(['b()', 'c()', 'd()', 'e()']);
    expect(chain(2)).toEqual(['b()', 'c()']);
    expect(chain(undefined)).toEqual(['b()', 'c()', 'd()']);
    expect(MAX_REQUEST_FLOW_DEPTH).toBeLessThanOrEqual(99);
  });

  it('applies the message cap', () => {
    const fan = (cap) => flow(fnScope(FAN_FILE, 'fan'), cap === undefined ? {} : { cap });
    const def = fan();
    expect(callLabels(def)).toHaveLength(DEFAULT_SEQUENCE_MESSAGE_CAP);
    expect(def.completeness).toMatchObject({ shown: DEFAULT_SEQUENCE_MESSAGE_CAP, total: FAN_CALLS, truncated: true, limit: DEFAULT_SEQUENCE_MESSAGE_CAP });
    expect(noteOf(def, 'cap').label).toBe(`showing ${DEFAULT_SEQUENCE_MESSAGE_CAP} of ${FAN_CALLS} messages (cap)`);
    const ten = fan(10);
    expect(callLabels(ten)).toEqual(Array.from({ length: 10 }, (_, i) => `f${i + 1}()`));
    expect(ten.completeness.limit).toBe(10);
    expect(fan(100000).completeness.limit).toBe(MAX_REQUEST_FLOW_MESSAGES);
    expect(fan(100000).completeness.truncated).toBe(false);
  });

  it('adds external calls only when asked', () => {
    expect(flow(ORDERS_ROUTE).participants.some((p) => p.kind === 'external' && p.id !== 'client')).toBe(false);
    const d = flow(ORDERS_ROUTE, { external: true });
    expect(d.participants.map((p) => p.id)).toContain('ext:pg');
    expect(d.participants.map((p) => p.id)).toContain('ext:mailer');
    const pg = d.messages.find((m) => m.to === 'ext:pg');
    expect(pg).toMatchObject({ kind: 'call', label: 'pg.query()', source: { path: REPO_FILE, line: 4 } });
  });

  it('shows how many calls along the flow are unresolved', () => {
    const d = flow(ORDERS_ROUTE);
    // createOrder 12/87, create 0/3, validate 0/1, insert 0/1, notify 3/4, send 0/1.
    expect(noteOf(d, 'calls_unresolved')).toEqual({ key: 'calls_unresolved', count: 15, label: '15 of 97 calls unresolved' });
  });

  it('handles a route without a resolvable handler', () => {
    const d = flow({ kind: 'route', path: ROUTES_FILE, method: 'GET', route: '/health' });
    expect(d.available).toBe(true);
    expect(callLabels(d)).toEqual(['GET /health']);
    expect(noteOf(d, 'handler_unresolved')).toMatchObject({ count: 1 });
    const missing = flow({ kind: 'route', path: ROUTES_FILE, method: 'DELETE', route: '/orders' });
    expect(missing.available).toBe(false);
    expect(missing.reason).toMatch(/not found/i);
  });

  it('is byte-identical for the same commit and options, whatever the row ids', () => {
    const a = flow(ORDERS_ROUTE, { external: true });
    expect(JSON.stringify(flow(ORDERS_ROUTE, { external: true }))).toBe(JSON.stringify(a));
    const other = makeTempDb();
    try {
      seedCallGraph(other.db, { shuffle: true });
      const b = getDiagram(other.db, COMMIT_A, 'request_flow', ORDERS_ROUTE, { external: true });
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(mermaidLines(b, {})).toBe(mermaidLines(a, {}));
      expect(plantUmlLines(b, {})).toBe(plantUmlLines(a, {}));
      const g = (db) => JSON.stringify(getDiagram(db, COMMIT_A, 'call_graph', fnScope(SERVICE_FILE, 'OrderService.create'), { depth: 3, external: true }));
      expect(g(other.db)).toBe(g(ctx.db));
    } finally {
      other.cleanup();
    }
  });
});
