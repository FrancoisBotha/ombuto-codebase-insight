// Request flow (CALLG-007, epic 19 FR-132): from a route's handler (or any
// function), a depth-limited walk of resolved calls in source order, as a
// sequence model (src/shared/diagrams/sequenceModel.js) for the sequence
// renderer and the Mermaid / PlantUML sequence generators. Reads
// metric_call_edge, metric_call_external, metric_call_count, raw_call (call
// text), raw_route and raw_blob_content (conditions) through callData.js.
//
// Scope: { kind: 'route', path, method, route, line? } or
// { kind: 'function', path, name, line? }.
// Options (documented in callDiagramModel.js):
//   depth         1..MAX_REQUEST_FLOW_DEPTH, default DEFAULT_REQUEST_FLOW_DEPTH.
//                 The handler's own calls are depth 1; a callee's calls are
//                 walked while their depth is within the limit. Calls cut off
//                 by the depth are counted in the 'depth' note.
//   cap           message cap, 1..MAX_REQUEST_FLOW_MESSAGES, default
//                 DEFAULT_SEQUENCE_MESSAGE_CAP; applied by finishSequence,
//                 which counts calls and adds the 'cap' note when it bites.
//   external      calls into packages as messages to 'ext:<package>'.
//   participants  'auto' (a method's class, else its file) or 'file'.
//
// Walk. A route flow starts with a 'client' participant and the message
// 'METHOD /path' (source the route's line) to the handler, and ends with the
// handler's return. Each function's resolved calls come in source order (the
// first call's line per callee, then the callee's key), one message per
// callee: repeated calls to it are collapsed into one message labelled ' ×N'.
// A callee already on the walk's stack is recursion: its message is labelled
// ' (recursive)' and not walked again. A callee already walked elsewhere is
// not walked again either. Both collapses are counted in the 'recursion' and
// 'repeated' notes. After a walked call to another participant comes its
// return, labelled with the callee's declared return type (raw_symbol.
// type_text; a type's name for a constructor call) or ''. Self-calls have no
// return. A call under an if / switch / catch / loop in the source is marked
// with that condition (callData.js conditionAt), never evaluated; calls made
// inside a conditional call inherit its condition unless they have their own.
//
// Participants: 'class:<path>#<type>' (kind 'class') for methods of a type,
// 'file:<path>' (kind 'file') otherwise, 'ext:<package>' (kind 'external'),
// 'client' (kind 'external'). Message ids are 'm1', 'm2', ... in walk order.
// Notes: handler_unresolved, calls_unresolved ('N of M calls unresolved' over
// the walked functions), recursion, repeated, depth and cap.
import { note, sourceAt } from '../../../shared/diagrams/diagramModel.js';
import { finishSequence, emptySequence } from '../../../shared/diagrams/sequenceModel.js';
import { requestFlowDepth, requestFlowCap } from '../../../shared/diagrams/callDiagramModel.js';
import { createCallData, functionKey, resolveFocus } from './callData.js';

const CLIENT = Object.freeze({ id: 'client', label: 'Client', kind: 'external', source: null });

function build(ctx, scope, options) {
  const maxDepth = requestFlowDepth(options.depth);
  const external = options.external === true;
  const byFile = options.participants === 'file';
  const data = createCallData(ctx);
  const { fn: handler, route, reason } = resolveFocus(ctx, data, scope);
  if (!handler && !route) return emptySequence('request_flow', ctx.commitSha, scope, reason);

  const participants = new Map();
  const messages = [];
  const counted = new Map(); // function key -> counts, for the unresolved note
  let recursion = 0;
  let repeated = 0;
  let cutByDepth = 0;

  const participantOf = (fn) => {
    const type = byFile ? null : data.isType(fn) ? data.symbol(fn.symbolId) : data.ownerType(fn);
    const p = type
      ? {
          id: `class:${fn.path}#${type.qualified_name ?? type.name}`,
          label: type.name,
          kind: 'class',
          source: sourceAt(fn.path, type.start_line),
        }
      : { id: `file:${fn.path}`, label: fn.path, kind: 'file', source: sourceAt(fn.path, null) };
    if (!participants.has(p.id)) participants.set(p.id, p);
    return p.id;
  };
  const externalOf = (pkg) => {
    const id = `ext:${pkg}`;
    if (!participants.has(id)) participants.set(id, { id, label: pkg, kind: 'external', source: null });
    return id;
  };
  const push = (m) => messages.push({ id: `m${messages.length + 1}`, ...m });
  const returnLabel = (fn) => (data.isType(fn) ? fn.name : fn.typeText ?? '');
  const count = (fn) => {
    const key = functionKey(fn);
    if (!counted.has(key)) counted.set(key, data.counts(fn));
  };

  const expanded = new Set();
  const stack = new Set();
  function walk(fn, depth, inherited) {
    const key = functionKey(fn);
    stack.add(key);
    expanded.add(key);
    count(fn);
    const from = participantOf(fn);
    const steps = [
      ...data.callees(fn).map((e) => ({ line: e.line, order: functionKey(e.fn), edge: e })),
      ...(external ? data.externals(fn).map((x) => ({ line: x.line, order: `~${x.package}`, ext: x })) : []),
    ].sort((a, b) => a.line - b.line || (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));

    for (const step of steps) {
      const condition = data.conditionAt(fn, step.line) ?? inherited;
      const source = sourceAt(fn.path, step.line);
      if (step.ext) {
        const label = data.callLabel(fn, step.line, null, step.ext.package);
        push({ from, to: externalOf(step.ext.package), kind: 'call', label, condition, source });
        continue;
      }
      const { fn: callee, callCount } = step.edge;
      const calleeKey = functionKey(callee);
      const to = participantOf(callee);
      const recursive = stack.has(calleeKey);
      // A Rails callback edge (RAILS-006) has no call site: it is labelled with its declaration.
      let label = step.edge.via ?? data.callLabel(fn, step.line, callee.name);
      if (callCount > 1) {
        label += ` ×${callCount}`;
        repeated += callCount - 1;
      }
      if (recursive) label += ' (recursive)';
      push({ from, to, kind: 'call', label, condition, source });
      count(callee);
      if (recursive) recursion += 1;
      else if (expanded.has(calleeKey)) repeated += 1;
      else if (depth < maxDepth) walk(callee, depth + 1, condition);
      else if (data.callees(callee).length > 0) cutByDepth += 1;
      if (to !== from && !recursive) push({ from: to, to: from, kind: 'return', label: returnLabel(callee), condition, source: null });
    }
    stack.delete(key);
  }

  const notes = [];
  let title;
  if (route) {
    title = `Request flow: ${route.method} ${route.path}`;
    participants.set(CLIENT.id, { ...CLIENT });
    const target = handler ? participantOf(handler) : `file:${route.file}`;
    if (!handler) {
      participants.set(target, { id: target, label: route.file, kind: 'file', source: sourceAt(route.file, null) });
      notes.push(note('handler_unresolved', 1, `Handler not resolved: ${route.handler}`));
    }
    push({ from: CLIENT.id, to: target, kind: 'call', label: `${route.method} ${route.path}`, condition: null, source: route.source });
    if (handler) walk(handler, 1, null);
    push({ from: target, to: CLIENT.id, kind: 'return', label: handler ? returnLabel(handler) : '', condition: null, source: null });
  } else {
    title = `Request flow from ${handler.qualifiedName}`;
    participantOf(handler);
    walk(handler, 1, null);
  }

  let calls = 0;
  let unresolved = 0;
  for (const c of counted.values()) {
    calls += c.calls;
    unresolved += c.unresolved;
  }
  notes.push(
    note('calls_unresolved', unresolved, `${unresolved} of ${calls} calls unresolved`),
    note('recursion', recursion, recursion === 1 ? '1 recursive call collapsed' : `${recursion} recursive calls collapsed`),
    note('repeated', repeated, repeated === 1 ? '1 repeated call collapsed' : `${repeated} repeated calls collapsed`),
    note('depth', cutByDepth, `depth ${maxDepth} reached (${cutByDepth} ${cutByDepth === 1 ? 'call' : 'calls'} not followed)`),
  );

  return finishSequence(
    { type: 'request_flow', commitSha: ctx.commitSha, title, scope, source: route ? route.file : handler.path },
    { participants: [...participants.values()], messages, cap: requestFlowCap(options.cap), notes },
  );
}

/** An unavailable request flow (main's fallback, or before Transform). */
export const unavailableRequestFlow = (commitSha, scope, reason) => emptySequence('request_flow', commitSha, scope, reason);

export const requestFlowBuilder = { build, cards: () => [] };
