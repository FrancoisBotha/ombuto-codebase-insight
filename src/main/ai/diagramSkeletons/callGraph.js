// The Epic 19 call graph as the AI diagram skeleton builders see it (epic 18
// AIDIAG-004). Epic 19 records call sites, resolves them to call edges and
// traces request flows; its model builders plug in here as a CALL GRAPH
// SOURCE, either registered once (setCallGraphSource) or passed to a run
// (the `callGraph` option of runDiagram). Until one is there, sequence
// diagrams are unavailable and question diagrams have no call edges. Nothing
// here guesses calls from text.
//
// Call graph source:
//   {
//     callPath({db, commitSha, target}) → CallPath | null | Promise<…>
//         the request flow of a route, or the call path from a function;
//         null when Epic 19 has none for the target
//     callEdges?({db, commitSha, symbolIds}) → CallEdge[] | Promise<…>
//         resolved calls between the given raw_symbol ids
//   }
// target (parseSequenceTarget): {kind: 'route', ref, method, path} or
//   {kind: 'function', ref, path, name}
// CallPath:
//   { target?: {kind, label},
//     participants: [{id, label, kind?, path, startLine, endLine}]   files or classes
//     messages: [{from, to, label, path, line, returnType?, conditional?}]  calls in source order;
//               from/to are participant ids, path/line the call site }
// CallEdge: {fromSymbolId, toSymbolId, path, line}  path/line: the call site

let registered = null;

/** Registers the Epic 19 call graph source (null removes it). */
export function setCallGraphSource(source) {
  if (source !== null && (typeof source !== 'object' || typeof source.callPath !== 'function')) {
    throw new TypeError('A call graph source needs a callPath({db, commitSha, target}) function');
  }
  registered = source;
}

/** The registered call graph source, or null. */
export function getCallGraphSource() {
  return registered;
}

/** The source a build uses: the one passed in, else the registered one, else null. */
export function resolveCallGraph(callGraph) {
  return callGraph ?? registered ?? null;
}

/** Why there is no call graph at all. */
export const NO_CALL_GRAPH_REASON =
  'The call graph (Epic 19) is not available for this repo, so there is no call path to draw a sequence from.';

/**
 * The route or function a sequence diagram is for, from its scopeRef:
 *   'route:<METHOD> <path>'        e.g. 'route:POST /orders'
 *   'function:<file>#<name>'       e.g. 'function:src/billing/invoice.js#createInvoice'
 * Null for anything else.
 */
export function parseSequenceTarget(scopeRef) {
  if (typeof scopeRef !== 'string') return null;
  const ref = scopeRef.trim();
  const route = /^route:([A-Za-z]+)\s+(\S.*)$/.exec(ref);
  if (route) return { kind: 'route', ref, method: route[1].toUpperCase(), path: route[2].trim() };
  const fn = /^function:([^#]+)#(.+)$/.exec(ref);
  if (fn) return { kind: 'function', ref, path: fn[1].trim().replace(/\\/g, '/'), name: fn[2].trim() };
  return null;
}
