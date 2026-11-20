// Route surface diagram models (STAPI-008, epic 20 FR-140, FR-142) for the
// generator golden tests and the Diagrams view tests: the shape
// src/main/diagrams/builders/routeSurface.js returns from diagrams:get,
// written out by hand.
//
//   /orders   GET /orders (listOrders, documented), POST /orders (createOrder,
//             undocumented), GET /orders/:id (inline handler, undocumented),
//             PUT /orders/{id} declared in openapi.yaml but not found
//   /users    DELETE /users/:id (UsersController.remove, documented)
//   /status   GET /status declared but not found
import { DIAGRAM_LABELS } from '../../../src/shared/diagrams/diagramModel.js';

export const ROUTES_FILE = 'src/orders/routes.ts';
export const USERS_FILE = 'src/users/users.controller.ts';
export const SPEC_FILE = 'openapi.yaml';
const SHA = 'a'.repeat(40);

function routeNode(r, name) {
  const scope = { kind: 'route', path: r.file, method: r.method, route: r.path, line: r.line };
  return {
    id: `route:${r.method} ${r.path}@${r.file}:${r.line}`,
    label: `${r.method} ${name(r.path)}`,
    kind: 'route',
    source: { path: r.file, line: r.line },
    ref: r.handlerResolved
      ? { kind: 'function', path: r.handlerFile, line: r.handlerLine, name: name(r.handler) }
      : { kind: 'function', path: r.file, line: r.line, name: name(r.handler) },
    size: 1000,
    attrs: {
      method: r.method,
      path: name(r.path),
      handler: name(r.handler),
      handlerResolved: r.handlerResolved,
      handlerFile: r.handlerResolved ? r.handlerFile : r.file,
      handlerLine: r.handlerResolved ? r.handlerLine : r.line,
      module: name(r.module),
      file: r.file,
      line: r.line,
      framework: r.framework,
      prefix: r.prefix,
      doc: r.doc,
      openapiFile: r.doc === 'documented' ? SPEC_FILE : null,
      routeScope: scope,
    },
  };
}

function declaredNode(d, name) {
  return {
    id: `declared:${d.method} ${d.path}@${SPEC_FILE}:${d.line}`,
    label: `${d.method} ${name(d.path)}`,
    kind: 'declared',
    source: { path: SPEC_FILE, line: d.line },
    ref: { kind: 'file', path: SPEC_FILE, line: d.line },
    size: 10,
    attrs: { method: d.method, path: name(d.path), prefix: d.prefix, doc: 'declared_not_found', openapiFile: SPEC_FILE, line: d.line, operationId: d.operationId ?? null },
  };
}

const prefixNode = (prefix, attrs, name) => ({
  id: `prefix:${prefix}`,
  label: name(prefix),
  kind: 'prefix',
  source: null,
  ref: null,
  size: 1_000_000,
  attrs,
});

const edge = (from, to) => ({ id: `contains:${from}->${to}`, from, to, kind: 'contains', label: null, fromRow: null, toRow: null, weight: null, source: null, attrs: {} });

/**
 * A route surface model. `name` rewrites repo text (paths, handlers, modules)
 * for the escaping tests.
 */
export function routeSurfaceModel({ name = (n) => n } = {}) {
  const nodes = [
    prefixNode('/orders', { routes: 3, documented: 1, undocumented: 2, notFound: 1 }, name),
    routeNode({ method: 'GET', path: '/orders', file: ROUTES_FILE, line: 5, handler: 'listOrders', handlerResolved: true, handlerFile: ROUTES_FILE, handlerLine: 12, module: 'src/orders', framework: 'express', prefix: '/orders', doc: 'documented' }, name),
    routeNode({ method: 'POST', path: '/orders', file: ROUTES_FILE, line: 6, handler: 'createOrder', handlerResolved: true, handlerFile: ROUTES_FILE, handlerLine: 20, module: 'src/orders', framework: 'express', prefix: '/orders', doc: 'undocumented' }, name),
    routeNode({ method: 'GET', path: '/orders/:id', file: ROUTES_FILE, line: 7, handler: '(req, res) => res.json(order)', handlerResolved: false, module: 'src/orders', framework: 'express', prefix: '/orders', doc: 'undocumented' }, name),
    declaredNode({ method: 'PUT', path: '/orders/{id}', line: 30, prefix: '/orders', operationId: 'updateOrder' }, name),
    prefixNode('/status', { routes: 0, documented: 0, undocumented: 0, notFound: 1 }, name),
    declaredNode({ method: 'GET', path: '/status', line: 40, prefix: '/status' }, name),
    prefixNode('/users', { routes: 1, documented: 1, undocumented: 0, notFound: 0 }, name),
    routeNode({ method: 'DELETE', path: '/users/:id', file: USERS_FILE, line: 14, handler: 'UsersController.remove', handlerResolved: true, handlerFile: USERS_FILE, handlerLine: 15, module: 'src/users', framework: 'nestjs', prefix: '/users', doc: 'documented' }, name),
  ];
  const edges = [];
  for (const n of nodes) if (n.kind !== 'prefix') edges.push(edge(`prefix:${n.attrs.prefix}`, n.id));
  edges.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  return {
    type: 'route_surface',
    kind: 'graph',
    commitSha: SHA,
    title: 'Route surface',
    scope: { kind: 'repo', path: null },
    source: 'express, nestjs',
    available: true,
    reason: null,
    boxes: [],
    nodes,
    edges,
    commits: [],
    completeness: {
      shown: nodes.length,
      total: nodes.length,
      limit: 300,
      truncated: false,
      edgesShown: edges.length,
      edgesTotal: edges.length,
      notes: [
        { key: 'undocumented', count: 2, label: '2 undocumented routes' },
        { key: 'not_matched', count: 2, label: '2 OpenAPI paths not matched' },
      ],
    },
  };
}

/** diagrams:list with the Epic 17 groups empty and the route surface card. */
export function routeSurfaceList() {
  return {
    commitSha: SHA,
    groups: [],
    callGroups: [],
    routes: [],
    surfaceGroups: [
      {
        type: 'route_surface',
        label: DIAGRAM_LABELS.route_surface ?? 'Route surface',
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
            counts: { routes: 4, prefixes: 3, documented: 2, undocumented: 2, notFound: 2 },
          },
        ],
      },
    ],
  };
}
