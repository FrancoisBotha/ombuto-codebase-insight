// diagrams:list / diagrams:get for the Epic 19 call types (CALLG-007, FR-131,
// FR-132, FR-134): call_graph and request_flow (src/shared/diagrams/
// callDiagramModel.js), served next to the Epic 17 types by diagramQueries.js.
//
// diagrams:list adds
//   callGroups  [{ type, label, kind ('graph' | 'sequence'), stage, scopes,
//               available, reason, diagrams }], one per CALL_DIAGRAM_TYPES,
//               unavailable until Transform has finished for the commit. The
//               call graph has no cards (it needs a function); request flow
//               has one card per detected route: { type, scope, title
//               ('POST /orders'), source (the file), counts: { framework } }.
//   routes      [{ method, path, framework, file, line, handler,
//               handlerResolved, source, scope }], every route Extract files
//               detected in the analysed tree (excluded files left out),
//               ordered by path, method, file, line; listed once Extract
//               files has finished, whatever Transform's state.
// diagrams:get takes type 'call_graph' | 'request_flow' with a function or
// route scope (normaliseCallScope) and the options in callDiagramModel.js.
import { emptyDiagram } from '../../shared/diagrams/diagramModel.js';
import { emptySequence } from '../../shared/diagrams/sequenceModel.js';
import { CALL_DIAGRAM_TYPES, CALL_DIAGRAM_KIND, CALL_DIAGRAM_LABELS, CALL_TYPE_SCOPES } from '../../shared/diagrams/callDiagramModel.js';
import { createDiagramContext, stageReason } from './diagramContext.js';
import { callGraphBuilder } from './builders/callGraph.js';
import { requestFlowBuilder } from './builders/requestFlow.js';
import { createCallData, listRoutes } from './builders/callData.js';

/** The stage call types read from (metric_call_*). */
export const CALL_STAGE = 'transform';
/** The stage routes come from (raw_route). */
export const ROUTE_STAGE = 'extract_files';

const BUILDERS = Object.freeze({ call_graph: callGraphBuilder, request_flow: requestFlowBuilder });
const HTTP_METHOD_RE = /^[A-Z]+$/;

function callGroup(type, available, reason, diagrams) {
  return {
    type,
    label: CALL_DIAGRAM_LABELS[type],
    kind: CALL_DIAGRAM_KIND[type],
    stage: CALL_STAGE,
    scopes: [...CALL_TYPE_SCOPES[type]],
    available,
    reason,
    diagrams,
  };
}

/** callGroups with every call type unavailable for `reason`. */
export const emptyCallGroups = (reason) => CALL_DIAGRAM_TYPES.map((t) => callGroup(t, false, reason, []));

function normaliseFilePath(path) {
  if (typeof path !== 'string') throw new TypeError('diagrams: a function or route scope needs a path string');
  let p = path.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  if (p === '') throw new TypeError('diagrams: a function or route scope needs a non-empty file path');
  return p;
}

function optionalLine(line) {
  if (line === undefined || line === null) return null;
  if (!Number.isInteger(line) || line < 1) throw new TypeError('diagrams: scope line must be a positive integer');
  return line;
}

/**
 * Validates a call type's scope and returns it normalised:
 * { kind: 'function', path, name, line? } | { kind: 'route', path, method, route, line? }.
 * Both call types need a scope.
 */
export function normaliseCallScope(type, scope) {
  const allowed = CALL_TYPE_SCOPES[type];
  if (scope === undefined || scope === null) throw new TypeError(`diagrams: ${type} needs a scope (${allowed.join(', ')})`);
  if (typeof scope !== 'object' || Array.isArray(scope)) throw new TypeError('diagrams: scope must be an object');
  if (!allowed.includes(scope.kind)) {
    throw new TypeError(`diagrams: ${type} does not take a ${JSON.stringify(scope.kind)} scope (${allowed.join(', ')})`);
  }
  const path = normaliseFilePath(scope.path);
  const line = optionalLine(scope.line);
  const withLine = (s) => (line === null ? s : { ...s, line });
  if (scope.kind === 'function') {
    if (typeof scope.name !== 'string' || scope.name.trim() === '') throw new TypeError('diagrams: a function scope needs a name');
    return withLine({ kind: 'function', path, name: scope.name.trim() });
  }
  const method = typeof scope.method === 'string' ? scope.method.trim().toUpperCase() : '';
  if (!HTTP_METHOD_RE.test(method)) throw new TypeError('diagrams: a route scope needs an HTTP method');
  if (typeof scope.route !== 'string' || scope.route === '') throw new TypeError('diagrams: a route scope needs the route path');
  return withLine({ kind: 'route', path, method, route: scope.route });
}

/** An unavailable model of a call type: a graph for call_graph, a sequence for request_flow. */
export function unavailableCallDiagram(commitSha, type, scope, reason) {
  return type === 'request_flow' ? emptySequence(type, commitSha, scope, reason) : emptyDiagram(type, commitSha, scope, reason);
}

/** { callGroups, routes } for diagrams:list. */
export function listCallDiagrams(db, commitSha) {
  const routeReason = stageReason(db, commitSha, ROUTE_STAGE);
  const callReason = stageReason(db, commitSha, CALL_STAGE);
  const ctx = routeReason && callReason ? null : createDiagramContext(db, commitSha);
  let routes = [];
  if (!routeReason) {
    const data = createCallData(ctx);
    routes = listRoutes(ctx).map(({ handlerSymbolId, handlerFile, ...r }) => ({
      ...r,
      handlerResolved: (handlerSymbolId !== null && data.functionById(handlerSymbolId, handlerFile) !== null) || data.functionNamed(r.handler) !== null,
    }));
  }
  if (callReason) return { callGroups: emptyCallGroups(callReason), routes };
  const cards = routes.map((r) => ({
    type: 'request_flow',
    scope: { ...r.scope },
    title: `${r.method} ${r.path}`,
    source: r.file,
    counts: { framework: r.framework },
  }));
  return {
    callGroups: [callGroup('call_graph', true, null, callGraphBuilder.cards(ctx)), callGroup('request_flow', true, null, cards)],
    routes,
  };
}

/** One call diagram model; the scope must already be normalised. */
export function getCallDiagram(db, commitSha, type, scope, options) {
  const reason = stageReason(db, commitSha, CALL_STAGE) ?? (scope.kind === 'route' ? stageReason(db, commitSha, ROUTE_STAGE) : null);
  if (reason) return unavailableCallDiagram(commitSha, type, scope, reason);
  return BUILDERS[type].build(createDiagramContext(db, commitSha), scope, options);
}
