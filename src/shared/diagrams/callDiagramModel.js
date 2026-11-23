// Call graph and request flow diagram types (CALLG-007, epic 19 FR-131,
// FR-132). Built in the main process by src/main/diagrams/builders/callGraph.js
// and requestFlow.js from metric_call_* and raw_route rows; served by
// diagrams:list (callGroups, routes) and diagrams:get. Pure module, no I/O.
//
// Not in DIAGRAM_TYPES: the Epic 17 gallery groups stay as they are, and
// diagrams:list carries these as callGroups next to them.
//   call_graph    an Epic 17 graph model (diagramModel.js, kind 'graph')
//   request_flow  a sequence model (sequenceModel.js, kind 'sequence')
//
// Scopes:
//   { kind: 'function', path, name, line? }   name: the qualified name
//                 ('OrderService.create') or plain name; line: the
//                 function's first line, to pick one of several with a name
//   { kind: 'route', path, method, route, line? }   a detected route
//                 (diagrams:list routes[].scope): file, HTTP method, full path
//
// Options:
//   call_graph    depth 1..MAX_CALL_GRAPH_DEPTH (default
//                 DEFAULT_CALL_GRAPH_DEPTH) levels of callers and callees;
//                 external (default false) adds packages as leaf nodes;
//                 limit caps nodes as in Epic 17
//   request_flow  depth 1..MAX_REQUEST_FLOW_DEPTH (default
//                 DEFAULT_REQUEST_FLOW_DEPTH): the handler's own calls are
//                 depth 1; cap 1..MAX_REQUEST_FLOW_MESSAGES calls (default
//                 DEFAULT_SEQUENCE_MESSAGE_CAP); external (default false)
//                 adds calls into packages; participants 'auto' (default:
//                 a method's class, else its file) or 'file'

/** Call diagram types, in gallery order. */
export const CALL_DIAGRAM_TYPES = Object.freeze(['call_graph', 'request_flow']);

/** Which renderer draws each call type. */
export const CALL_DIAGRAM_KIND = Object.freeze({ call_graph: 'graph', request_flow: 'sequence' });

/** Gallery labels per call type. */
export const CALL_DIAGRAM_LABELS = Object.freeze({ call_graph: 'Call graph', request_flow: 'Request flow' });

/** Scope kinds each call type accepts. Both need a scope. */
export const CALL_TYPE_SCOPES = Object.freeze({
  call_graph: Object.freeze(['function', 'route']),
  request_flow: Object.freeze(['route', 'function']),
});

export const DEFAULT_CALL_GRAPH_DEPTH = 1;
export const MAX_CALL_GRAPH_DEPTH = 3;

/** Request flow depth: the handler's calls are depth 1, their callees' calls depth 2, ... */
export const DEFAULT_REQUEST_FLOW_DEPTH = 3;
export const MAX_REQUEST_FLOW_DEPTH = 5;
/** Largest message cap a caller may ask for (the default is DEFAULT_SEQUENCE_MESSAGE_CAP). */
export const MAX_REQUEST_FLOW_MESSAGES = 200;

/** Request flow participant modes. */
export const PARTICIPANT_MODES = Object.freeze(['auto', 'file']);

/**
 * Edge style per resolution kind (epic 19 §6): solid for exact and import,
 * dashed for typed receiver, dotted for name only and external calls. Rails
 * callback and lifecycle edges (RAILS-006) are weak: dotted like name only.
 */
export const CALL_EDGE_STYLES = Object.freeze({
  exact: 'solid',
  import: 'solid',
  typed_receiver: 'dashed',
  name_only: 'dotted',
  external: 'dotted',
  callback: 'dotted',
  lifecycle: 'dotted',
});

export const isCallDiagramType = (type) => typeof type === 'string' && CALL_DIAGRAM_TYPES.includes(type);

function clampInt(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const callGraphDepth = (depth) => clampInt(depth, DEFAULT_CALL_GRAPH_DEPTH, 1, MAX_CALL_GRAPH_DEPTH);
export const requestFlowDepth = (depth) => clampInt(depth, DEFAULT_REQUEST_FLOW_DEPTH, 1, MAX_REQUEST_FLOW_DEPTH);
/** The message cap, or undefined for finishSequence's default. */
export const requestFlowCap = (cap) => (cap === undefined || cap === null ? undefined : clampInt(cap, undefined, 1, MAX_REQUEST_FLOW_MESSAGES));
