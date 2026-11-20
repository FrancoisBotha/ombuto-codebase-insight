// Call graph and request flow models and a diagrams:list answer with the
// Epic 19 call groups and routes (CALLG-008), for the renderer tests.
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, TYPE_SCOPES } from '../../../src/shared/diagrams/diagramModel.js';

const fn = (path, name, line) => ({ kind: 'function', path, name, line });
const fnId = (path, name, line) => `fn:${path}#${name}@${line}`;

/** A call graph of OrderService.create: one caller, three callees (exact, typed receiver, name only), an external package. */
export function callGraphModel({ depth = 1, external = false } = {}) {
  const focus = fnId('src/orders/service.ts', 'OrderService.create', 10);
  const caller = fnId('src/orders/routes.ts', 'createOrder', 4);
  const repo = fnId('src/orders/repo.ts', 'OrderRepo.insert', 7);
  const validate = fnId('src/orders/validate.ts', 'validateOrder', 2);
  const log = fnId('src/util/log.ts', 'log', 1);
  const node = (id, label, path, line, attrs) => ({
    id, label, kind: 'function', source: { path, line }, ref: fn(path, label, line), size: 1,
    attrs: { isFocus: false, hop: 1, direction: 'callee', callCount: 2, unresolvedCount: 1, external: false, ...attrs },
  });
  const edge = (from, to, resolution, style, path, line) => ({
    id: `calls:${from}->${to}`, from, to, kind: 'calls', weight: 1, source: { path, line },
    attrs: { resolution, style, callCount: 1 },
  });
  const nodes = [
    node(focus, 'OrderService.create', 'src/orders/service.ts', 10, { isFocus: true, hop: 0, direction: 'focus', callCount: 5, unresolvedCount: 2 }),
    node(caller, 'createOrder', 'src/orders/routes.ts', 4, { direction: 'caller' }),
    node(repo, 'OrderRepo.insert', 'src/orders/repo.ts', 7, {}),
    node(validate, 'validateOrder', 'src/orders/validate.ts', 2, {}),
    node(log, 'log', 'src/util/log.ts', 1, {}),
  ];
  const edges = [
    edge(caller, focus, 'import', 'solid', 'src/orders/routes.ts', 5),
    edge(focus, validate, 'exact', 'solid', 'src/orders/service.ts', 11),
    edge(focus, repo, 'typed_receiver', 'dashed', 'src/orders/service.ts', 12),
    edge(focus, log, 'name_only', 'dotted', 'src/orders/service.ts', 13),
  ];
  if (external) {
    nodes.push({
      id: 'ext:express', label: 'express', kind: 'external', source: null, ref: null, size: 1,
      attrs: { isFocus: false, hop: null, direction: 'callee', callCount: 0, unresolvedCount: 0, external: true },
    });
    edges.push({
      id: `calls:${focus}->ext:express`, from: focus, to: 'ext:express', kind: 'external', weight: 1, source: { path: 'src/orders/service.ts', line: 14 },
      attrs: { resolution: 'external', style: 'dotted', callCount: 1 },
    });
  }
  return {
    type: 'call_graph',
    kind: 'graph',
    commitSha: 'c0ffee1234567890',
    title: 'Call graph of OrderService.create',
    scope: fn('src/orders/service.ts', 'OrderService.create'),
    source: 'src/orders/service.ts',
    available: true,
    reason: null,
    boxes: [],
    nodes,
    edges,
    commits: [],
    completeness: {
      shown: nodes.length, total: nodes.length, limit: 300, truncated: false, edgesShown: edges.length, edgesTotal: edges.length,
      notes: [{ key: 'calls_unresolved', count: 12, label: '12 of 87 calls unresolved' }, { key: 'depth', count: depth, label: `depth ${depth}` }],
    },
  };
}

export const ROUTES = [
  { method: 'DELETE', path: '/orders/:id', framework: 'express', file: 'src/orders/routes.ts', line: 30, handler: 'deleteOrder', handlerResolved: true },
  { method: 'GET', path: '/orders', framework: 'express', file: 'src/orders/routes.ts', line: 10, handler: 'listOrders', handlerResolved: true },
  { method: 'POST', path: '/orders', framework: 'express', file: 'src/orders/routes.ts', line: 20, handler: 'createOrder', handlerResolved: true },
  { method: 'PUT', path: '/users/{id}', framework: 'fastapi', file: 'app/users.py', line: 8, handler: 'update_user', handlerResolved: false },
].map((r) => ({ ...r, source: { path: r.file, line: r.line }, scope: { kind: 'route', path: r.file, method: r.method, route: r.path } }));

/** The request flow of POST /orders, with a cap note when `capped`. */
export function requestFlowModel({ capped = false } = {}) {
  const notes = [{ key: 'calls_unresolved', count: 3, label: '3 of 20 calls unresolved' }];
  if (capped) notes.push({ key: 'cap', count: 40, label: 'showing 40 of 52 messages (cap)' });
  return {
    type: 'request_flow',
    kind: 'sequence',
    commitSha: 'c0ffee1234567890',
    title: 'Request flow of POST /orders',
    scope: { ...ROUTES[2].scope },
    source: 'src/orders/routes.ts',
    available: true,
    reason: null,
    participants: [
      { id: 'client', label: 'Client', kind: 'external', source: null },
      { id: 'file:src/orders/routes.ts', label: 'routes.ts', kind: 'file', source: { path: 'src/orders/routes.ts', line: 20 } },
      { id: 'class:src/orders/service.ts#OrderService', label: 'OrderService', kind: 'class', source: { path: 'src/orders/service.ts', line: 3 } },
    ],
    messages: [
      { id: 'm1', from: 'client', to: 'file:src/orders/routes.ts', kind: 'call', label: 'POST /orders', number: 1, condition: null, source: { path: 'src/orders/routes.ts', line: 20 } },
      { id: 'm2', from: 'file:src/orders/routes.ts', to: 'class:src/orders/service.ts#OrderService', kind: 'call', label: 'service.create(req.body)', number: 2, condition: null, source: { path: 'src/orders/routes.ts', line: 22 } },
      { id: 'm3', from: 'class:src/orders/service.ts#OrderService', to: 'file:src/orders/routes.ts', kind: 'return', label: 'Order', number: null, condition: null, source: null },
    ],
    boxes: [],
    nodes: [],
    edges: [],
    commits: [],
    completeness: { shown: capped ? 40 : 2, total: capped ? 52 : 2, limit: 40, truncated: capped, edgesShown: 3, edgesTotal: 3, notes },
  };
}

const group = (type, diagrams = []) => ({
  type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: [...TYPE_SCOPES[type]], available: true, reason: null, diagrams,
});

/** diagrams:list with no Epic 17 cards, the call groups and the routes; `over` replaces fields. */
export function callList({ callAvailable = true, reason = 'Waiting for "Transform" to finish', routes = ROUTES } = {}) {
  const cards = routes.map((r) => ({ type: 'request_flow', scope: { ...r.scope }, title: `${r.method} ${r.path}`, source: r.file, counts: { framework: r.framework } }));
  return {
    commitSha: 'c0ffee12',
    groups: DIAGRAM_TYPES.map((t) => group(t)),
    callGroups: [
      { type: 'call_graph', label: 'Call graph', kind: 'graph', stage: 'transform', scopes: ['function', 'route'], available: callAvailable, reason: callAvailable ? null : reason, diagrams: [] },
      { type: 'request_flow', label: 'Request flow', kind: 'sequence', stage: 'transform', scopes: ['route', 'function'], available: callAvailable, reason: callAvailable ? null : reason, diagrams: callAvailable ? cards : [] },
    ],
    routes,
  };
}
