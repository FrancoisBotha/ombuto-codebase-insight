// Route surface builder (STAPI-008, epic 20 FR-140, FR-142): the HTTP surface
// of the service. Reads raw_route (Epic 19 detected routes) through the
// analysed tree, the handler definitions (raw_symbol, resolved like the
// request flow: the route's handler symbol, else the one function of that
// name; ./callData.js), and metric_route_doc (STAPI-007) for the OpenAPI
// match: each route documented or undocumented, plus the operations no route
// matches (declared_not_found, with their line from raw_openapi_operation).
// No schema change. The model shape is documented in
// src/shared/diagrams/routeSurfaceModel.js.
//
// Grouping: by routePrefix(path) (routeSurfaceModel.js): the leading
// segments up to the first resource name, after 'api' / version segments,
// stopping at a parameter. Prefixes in string order; within a prefix, routes
// by path, method, file, line, then declared operations by path, method,
// spec file, line.
//
// Tags: metric_route_doc is written only when the commit has a parsed
// OpenAPI file, so with no rows for the commit routes are untagged (doc
// null) and the footer says so. Routes and spec files outside the analysed
// tree or matching the exclusions are dropped (ctx.isIncluded).
//
// Footer notes: undocumented routes ('3 undocumented routes') and operations
// no route matches ('3 OpenAPI paths not matched'), or NO_SPEC_NOTE. A
// handler that cannot be resolved (an inline function) opens at the
// registration line.
// Over the node limit prefix nodes are kept first, then routes and declared
// operations in model order.
import { moduleOf } from '../../../worker/transform/modules.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';
import { ROUTE_SURFACE_LABEL, ROUTE_SURFACE_TYPE, routePrefix, methodWord } from '../../../shared/diagrams/routeSurfaceModel.js';
import { createCallData, railsRouteHandlers } from './callData.js';

export const NO_SPEC_NOTE = 'No OpenAPI file in the repository: routes are not tagged';

/** Node sizes: prefixes always kept over the limit, then nodes in model order. */
const PREFIX_SIZE = 1_000_000_000;

function compareEntries(a, b) {
  return compareStrings(a.path, b.path) || compareStrings(a.method, b.method) || compareStrings(a.file, b.file) || a.line - b.line;
}

function loadRoutes(ctx) {
  return ctx.db
    .prepare(
      `SELECT r.id, t.path AS file, r.framework, r.method, r.path AS route, r.handler_symbol_id, r.handler_text, r.line
         FROM raw_route r JOIN raw_tree_entry t ON t.blob_sha = r.blob_sha AND t.commit_sha = ?`,
    )
    .all(ctx.commitSha)
    .filter((r) => ctx.isIncluded(r.file));
}

function loadDocs(ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT d.status, d.method, d.path, d.route_id, d.route_file, d.openapi_file, o.line AS op_line, o.operation_id
         FROM metric_route_doc d
         LEFT JOIN raw_openapi_operation o ON o.id = d.openapi_operation_id
        WHERE d.commit_sha = ?`,
    )
    .all(ctx.commitSha);
  const byRoute = new Map();
  const declared = [];
  for (const r of rows) {
    if (r.status === 'declared_not_found') {
      if (r.openapi_file && !ctx.isIncluded(r.openapi_file)) continue;
      declared.push({
        method: methodWord(r.method),
        path: r.path,
        file: r.openapi_file ?? '',
        line: r.op_line ?? 1,
        operationId: r.operation_id ?? null,
      });
    } else if (r.route_id !== null && r.route_id !== undefined) {
      byRoute.set(`${r.route_id}@${r.route_file ?? ''}`, { doc: r.status, openapiFile: r.status === 'documented' ? r.openapi_file ?? null : null });
    }
  }
  return { hasDocs: rows.length > 0, byRoute, declared };
}

/**
 * The route surface of the analysed commit.
 *
 * @param {ReturnType<import('../diagramContext.js').createDiagramContext>} ctx
 * @returns {{documentation: boolean,
 *            prefixes: Array<{prefix: string, routes: object[], declared: object[]}>,
 *            frameworks: string[],
 *            counts: {routes: number, prefixes: number, documented: number, undocumented: number, notFound: number}}}
 */
export function buildRouteSurface(ctx) {
  const data = createCallData(ctx);
  const docs = loadDocs(ctx);
  const railsHandler = railsRouteHandlers(ctx);
  const routes = loadRoutes(ctx).map((r) => {
    const method = methodWord(r.method);
    // A rails route's controller action was resolved by Transform (RAILS-005).
    const rails = r.framework === 'rails' && r.handler_symbol_id === null ? railsHandler(r.file, r.method, r.route) : null;
    const fn = rails
      ? data.functionById(rails.symbolId, rails.path)
      : (r.handler_symbol_id !== null ? data.functionById(r.handler_symbol_id, r.file) : null) ?? data.functionNamed(r.handler_text);
    const doc = docs.byRoute.get(`${r.id}@${r.file}`) ?? null;
    return {
      method,
      path: r.route,
      framework: r.framework,
      file: r.file,
      line: r.line,
      handler: rails ? rails.name : r.handler_text,
      handlerResolved: fn !== null,
      handlerFile: fn ? fn.path : r.file,
      handlerLine: fn ? fn.startLine : r.line,
      module: moduleOf(r.file),
      prefix: routePrefix(r.route),
      doc: docs.hasDocs ? (doc?.doc ?? 'undocumented') : null,
      openapiFile: doc?.openapiFile ?? null,
      scope: { kind: 'route', path: r.file, method, route: r.route, line: r.line },
    };
  });
  const declared = docs.declared.map((d) => ({ ...d, prefix: routePrefix(d.path), doc: 'declared_not_found', openapiFile: d.file }));

  const groups = new Map();
  const group = (p) => {
    let g = groups.get(p);
    if (!g) groups.set(p, (g = { prefix: p, routes: [], declared: [] }));
    return g;
  };
  for (const r of routes) group(r.prefix).routes.push(r);
  for (const d of declared) group(d.prefix).declared.push(d);
  const prefixes = [...groups.values()].sort((a, b) => compareStrings(a.prefix, b.prefix));
  for (const g of prefixes) {
    g.routes.sort(compareEntries);
    g.declared.sort(compareEntries);
    for (const d of g.declared) delete d.file;
  }
  return {
    documentation: docs.hasDocs,
    prefixes,
    frameworks: [...new Set(routes.map((r) => r.framework))].sort(compareStrings),
    counts: {
      routes: routes.length,
      prefixes: prefixes.length,
      documented: routes.filter((r) => r.doc === 'documented').length,
      undocumented: routes.filter((r) => r.doc === 'undocumented').length,
      notFound: declared.length,
    },
  };
}

const sourceOf = (s) => (s.frameworks.length > 0 ? s.frameworks.join(', ') : 'OpenAPI');

function routeNode(r, size) {
  return {
    id: `route:${r.method} ${r.path}@${r.file}:${r.line}`,
    label: `${r.method} ${r.path}`,
    kind: 'route',
    source: sourceAt(r.file, r.line),
    ref: { kind: 'function', path: r.handlerFile, line: r.handlerLine, name: r.handler },
    size,
    attrs: {
      method: r.method,
      path: r.path,
      handler: r.handler,
      handlerResolved: r.handlerResolved,
      handlerFile: r.handlerFile,
      handlerLine: r.handlerLine,
      module: r.module,
      file: r.file,
      line: r.line,
      framework: r.framework,
      prefix: r.prefix,
      doc: r.doc,
      openapiFile: r.openapiFile,
      routeScope: { ...r.scope },
    },
  };
}

function declaredNode(d, size) {
  return {
    id: `declared:${d.method} ${d.path}@${d.openapiFile}:${d.line}`,
    label: `${d.method} ${d.path}`,
    kind: 'declared',
    source: sourceAt(d.openapiFile, d.line),
    ref: { kind: 'file', path: d.openapiFile, line: d.line },
    size,
    attrs: { method: d.method, path: d.path, prefix: d.prefix, doc: d.doc, openapiFile: d.openapiFile, line: d.line, operationId: d.operationId },
  };
}

function collect(ctx) {
  const s = buildRouteSurface(ctx);
  const total = s.counts.routes + s.counts.notFound;
  let rank = total;
  const elements = [];
  const edges = [];
  const seen = new Set();
  const push = (prefixId, node) => {
    // Two routes registered on one line with the same method and path are one node.
    if (seen.has(node.id)) return;
    seen.add(node.id);
    elements.push(node);
    edges.push({ id: `contains:${prefixId}->${node.id}`, from: prefixId, to: node.id, kind: 'contains' });
  };
  for (const g of s.prefixes) {
    const id = `prefix:${g.prefix}`;
    elements.push({
      id,
      label: g.prefix,
      kind: 'prefix',
      source: null,
      ref: null,
      size: PREFIX_SIZE,
      attrs: {
        routes: g.routes.length,
        documented: g.routes.filter((r) => r.doc === 'documented').length,
        undocumented: g.routes.filter((r) => r.doc === 'undocumented').length,
        notFound: g.declared.length,
      },
    });
    for (const r of g.routes) push(id, routeNode(r, rank--));
    for (const d of g.declared) push(id, declaredNode(d, rank--));
  }
  const notes = s.documentation
    ? [
        note('undocumented', s.counts.undocumented, plural(s.counts.undocumented, 'undocumented route')),
        note('not_matched', s.counts.notFound, `${plural(s.counts.notFound, 'OpenAPI path')} not matched`),
      ]
    : [note('no_spec', s.counts.routes > 0 ? 1 : 0, NO_SPEC_NOTE)];
  return { title: ROUTE_SURFACE_LABEL, source: sourceOf(s), elements, edges, notes };
}

export const routeSurfaceBuilder = {
  collect,
  /** One card for the repo when it has routes or declared operations. */
  cards(ctx) {
    const s = buildRouteSurface(ctx);
    if (s.counts.routes + s.counts.notFound === 0) return [];
    return [{ type: ROUTE_SURFACE_TYPE, scope: { kind: 'repo', path: null }, title: ROUTE_SURFACE_LABEL, source: sourceOf(s), counts: { ...s.counts } }];
  },
};
