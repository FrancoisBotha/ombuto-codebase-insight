// Call graph (CALLG-007, epic 19 FR-131): callers and callees of a function,
// 1..MAX_CALL_GRAPH_DEPTH levels each way, as an Epic 17 graph model
// (diagramModel.js) drawn by the graph renderer. Reads metric_call_edge,
// metric_call_external and metric_call_count (Transform) through callData.js.
//
// Scope: { kind: 'function', path, name, line? } or { kind: 'route', ... }
// (the route's handler). Options: depth (default DEFAULT_CALL_GRAPH_DEPTH),
// external (default false), limit (nodes, as in Epic 17).
//
//   node  'fn:<path>#<qualified name>@<first line>', ordered by id; kind
//         'function' | 'method' | 'property' (or a type kind for a
//         constructor call), label the qualified name, source the
//         function's first line, ref { kind: 'function', path, name, line };
//         attrs isFocus, hop (0 = the function), direction ('focus' |
//         'callee' | 'caller' | 'both'), callCount and unresolvedCount (its
//         own calls). Size favours the function, then closer, busier ones.
//   node  'ext:<package>' (external true): a grey leaf, kind 'external',
//         ref null; only for functions whose callees are shown (the
//         function and callees short of the depth).
//   edge  'calls:<from>-><to>', kind 'calls' ('external' to a package),
//         weight the call count, source the first call site { path, line };
//         attrs resolution (exact | import | typed_receiver | name_only |
//         callback | lifecycle | external), style (CALL_EDGE_STYLES: solid |
//         dashed | dotted), callCount and, for Rails callback / lifecycle
//         edges (RAILS-006), via: the declaration ('before_action :authenticate').
//         A model class that is the source of lifecycle edges is labelled
//         '<Model> <lifecycle>'. Edges are the ones walked: out of the function and its
//         callees, into it and its callers.
//   notes calls_unresolved ('12 of 87 calls unresolved', the shown
//         functions' own calls) and depth ('depth 2').
import { finishDiagram, elementLimit, note, sourceAt, compareStrings, emptyDiagram } from '../../../shared/diagrams/diagramModel.js';
import { callGraphDepth, MAX_CALL_GRAPH_DEPTH, CALL_EDGE_STYLES } from '../../../shared/diagrams/callDiagramModel.js';
import { createCallData, functionKey, resolveFocus } from './callData.js';

const nodeId = (fn) => `fn:${functionKey(fn)}`;

function build(ctx, scope, options) {
  const depth = callGraphDepth(options.depth);
  const external = options.external === true;
  const data = createCallData(ctx);
  const { fn: focus, reason } = resolveFocus(ctx, data, scope);
  if (!focus) return emptyDiagram('call_graph', ctx.commitSha, scope, reason);

  const nodes = new Map(); // id -> { fn, hop, direction }
  const edges = new Map();
  const lifecycleNodes = new Set();
  const visit = (fn, hop, direction) => {
    const id = nodeId(fn);
    const seen = nodes.get(id);
    if (!seen) {
      nodes.set(id, { fn, hop, direction });
      return true;
    }
    if (seen.direction !== direction && seen.direction !== 'focus') seen.direction = 'both';
    seen.hop = Math.min(seen.hop, hop);
    return false;
  };
  const addEdge = (from, to, e) => {
    const id = `calls:${from}->${to}`;
    if (edges.has(id)) return;
    edges.set(id, {
      id,
      from,
      to,
      kind: e.resolution === 'external' ? 'external' : 'calls',
      weight: e.callCount,
      source: sourceAt(e.path, e.line),
      attrs: { resolution: e.resolution, style: CALL_EDGE_STYLES[e.resolution] ?? 'dotted', callCount: e.callCount, ...(e.via ? { via: e.via } : {}) },
    });
  };

  visit(focus, 0, 'focus');
  const expanded = [focus];
  const walk = (next, direction) => {
    let frontier = [focus];
    for (let hop = 1; hop <= depth && frontier.length > 0; hop++) {
      const out = [];
      for (const fn of frontier) {
        for (const e of next(fn)) {
          if (direction === 'callee') addEdge(nodeId(fn), nodeId(e.fn), e);
          else addEdge(nodeId(e.fn), nodeId(fn), e);
          if (e.resolution === 'lifecycle') lifecycleNodes.add(direction === 'callee' ? nodeId(fn) : nodeId(e.fn));
          if (visit(e.fn, hop, direction)) {
            out.push(e.fn);
            if (direction === 'callee' && hop < depth) expanded.push(e.fn);
          }
        }
      }
      frontier = out.sort((a, b) => compareStrings(functionKey(a), functionKey(b)));
    }
  };
  walk(data.callees, 'callee');
  walk(data.callers, 'caller');

  let calls = 0;
  let unresolved = 0;
  const elements = [];
  for (const [id, n] of nodes) {
    const c = data.counts(n.fn);
    calls += c.calls;
    unresolved += c.unresolved;
    elements.push({
      id,
      label: lifecycleNodes.has(id) ? `${n.fn.qualifiedName} <lifecycle>` : n.fn.qualifiedName,
      kind: n.fn.kind,
      source: sourceAt(n.fn.path, n.fn.startLine),
      ref: { kind: 'function', path: n.fn.path, name: n.fn.qualifiedName, line: n.fn.startLine },
      size: n.hop === 0 ? Number.MAX_SAFE_INTEGER : (MAX_CALL_GRAPH_DEPTH + 1 - n.hop) * 1_000_000 + c.calls,
      attrs: { isFocus: n.hop === 0, hop: n.hop, direction: n.direction, callCount: c.calls, unresolvedCount: c.unresolved, external: false },
    });
  }
  if (external) {
    const packages = new Map();
    for (const fn of expanded) {
      for (const x of data.externals(fn)) {
        const to = `ext:${x.package}`;
        packages.set(to, Math.max(packages.get(to) ?? 0, x.callCount));
        addEdge(nodeId(fn), to, { resolution: 'external', callCount: x.callCount, path: fn.path, line: x.line });
      }
    }
    for (const [id, count] of packages) {
      elements.push({
        id,
        label: id.slice(4),
        kind: 'external',
        source: null,
        ref: null,
        size: count,
        attrs: { isFocus: false, hop: null, direction: 'callee', callCount: 0, unresolvedCount: 0, external: true },
      });
    }
  }
  elements.sort((a, b) => compareStrings(a.id, b.id));

  return finishDiagram(
    { type: 'call_graph', commitSha: ctx.commitSha, title: `Call graph of ${focus.qualifiedName}`, scope, source: focus.path },
    {
      elements,
      edges: [...edges.values()],
      limit: elementLimit('call_graph', options.limit),
      notes: [
        note('calls_unresolved', unresolved, `${unresolved} of ${calls} calls unresolved`),
        note('depth', depth, `depth ${depth}`),
      ],
    },
  );
}

export const callGraphBuilder = { build, cards: () => [] };
