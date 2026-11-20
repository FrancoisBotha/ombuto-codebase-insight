// The sequence diagram model (CALLG-006, epic 19 FR-132, FR-133). Shared by
// the request flow builder (main), the sequence renderer
// (src/renderer/lib/sequenceDiagramModel.js, drawn by diagramSvg.js), the
// Mermaid / PlantUML sequence generators (mermaid.js, plantuml.js) and the
// Epic 17 exports. Plain data, safe to send over IPC. Pure module, no I/O.
//
// ---------------------------------------------------------------------------
// Sequence diagram
// ---------------------------------------------------------------------------
//   {
//     type          one of SEQUENCE_TYPES ('request_flow')
//     kind          'sequence' (SEQUENCE_KIND): which renderer draws it
//     commitSha, title, scope, source, available, reason
//                   as in a computed diagram (diagramModel.js)
//     participants  Participant[]  left to right, by first appearance
//     messages      Message[]      in source order (the order calls happen)
//     boxes, nodes, edges, commits  always [] (kept so shared code that reads
//                   any diagram model sees the usual shape)
//     completeness  { shown, total, limit, truncated, edgesShown, edgesTotal,
//                   notes }: shown / total count calls; limit is the message cap
//   }
//
// Participant (a file or a class; a package for external calls):
//   { id, label, kind, source }
//     kind     one of PARTICIPANT_KINDS ('file' | 'class' | 'external')
//     source   { path, line } to open in Files, or null
//
// Message (a call, or the return from one):
//   { id, from, to, kind, label, number, condition, source }
//     kind       'call' | 'return' (MESSAGE_KINDS); returns are drawn dashed
//     from / to  participant ids; from === to is a self-call
//     label      the call text ('createOrder(req.body)') or, for a return, the
//                declared return type when known ('' otherwise)
//     number     1, 2, 3 ... for calls in order; null for returns
//     condition  null, or { id, kind, label } when the message only happens
//                under a condition (marked, never evaluated): kind 'opt' (an
//                if / switch / try branch) or 'loop'. Consecutive messages
//                sharing a condition id form one block.
//     source     the call site { path, line }, or null
//
// Determinism (FR-133): the same input gives the same model, and the
// generators and the renderer read it in model order, so the same commit and
// options give the same bytes.
import { note } from './diagramModel.js';

/** Sequence diagram types. Not in DIAGRAM_TYPES: they have their own builders. */
export const SEQUENCE_TYPES = Object.freeze(['request_flow']);

/** The renderer kind for every sequence type. */
export const SEQUENCE_KIND = 'sequence';

/** Gallery labels per sequence type. */
export const SEQUENCE_LABELS = Object.freeze({ request_flow: 'Request flow' });

export const PARTICIPANT_KINDS = Object.freeze(['file', 'class', 'external']);
export const MESSAGE_KINDS = Object.freeze(['call', 'return']);
export const CONDITION_KINDS = Object.freeze(['opt', 'loop']);

/** Messages a request flow shows when no cap is given (FR-132). */
export const DEFAULT_SEQUENCE_MESSAGE_CAP = 40;

/** Whether a diagram model is a sequence diagram. */
export const isSequenceDiagram = (model) => model?.kind === SEQUENCE_KIND;

const text = (v) => (v === null || v === undefined ? '' : String(v));
const sourceOf = (s) => (s && typeof s.path === 'string' ? { path: s.path, line: Number.isInteger(s.line) ? s.line : null } : null);

function makeParticipant(p) {
  return {
    id: String(p.id),
    label: text(p.label),
    kind: PARTICIPANT_KINDS.includes(p.kind) ? p.kind : 'class',
    source: sourceOf(p.source),
  };
}

function makeCondition(c) {
  if (!c || typeof c !== 'object' || c.id === null || c.id === undefined) return null;
  return { id: String(c.id), kind: CONDITION_KINDS.includes(c.kind) ? c.kind : 'opt', label: text(c.label) };
}

/**
 * An empty, available sequence diagram of `type`; with `reason`, an
 * unavailable one.
 */
export function emptySequence(type, commitSha, scope, reason = null) {
  return {
    type,
    kind: SEQUENCE_KIND,
    commitSha: commitSha ?? null,
    title: SEQUENCE_LABELS[type] ?? 'Sequence',
    scope: scope ?? null,
    source: null,
    available: reason === null,
    reason,
    participants: [],
    messages: [],
    boxes: [],
    nodes: [],
    edges: [],
    commits: [],
    completeness: { shown: 0, total: 0, limit: 0, truncated: false, edgesShown: 0, edgesTotal: 0, notes: [] },
  };
}

/**
 * Finishes a sequence diagram: keeps known message kinds between known
 * participants, applies the message cap (calls counted; a return is kept with
 * the calls before it), numbers calls 1..n, orders participants by first
 * appearance (unused ones after, in input order) and fills completeness.
 * Never mutates its input.
 *
 * @param {{type: string, commitSha: string|null, title: string, scope: object|null, source: string|null}} base
 * @param {{participants: object[], messages: object[], cap?: number, notes?: object[]}} parts
 */
export function finishSequence(base, { participants = [], messages = [], cap = DEFAULT_SEQUENCE_MESSAGE_CAP, notes = [] } = {}) {
  const byId = new Map();
  for (const p of Array.isArray(participants) ? participants : []) {
    if (p && p.id !== null && p.id !== undefined && !byId.has(String(p.id))) byId.set(String(p.id), makeParticipant(p));
  }
  const limit = Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_SEQUENCE_MESSAGE_CAP;
  const valid = (Array.isArray(messages) ? messages : []).filter(
    (m) => m && MESSAGE_KINDS.includes(m.kind) && byId.has(String(m.from)) && byId.has(String(m.to)),
  );
  const total = valid.filter((m) => m.kind === 'call').length;
  const kept = [];
  let calls = 0;
  for (const m of valid) {
    if (m.kind === 'call') {
      if (calls >= limit) break;
      calls += 1;
    }
    kept.push({
      id: String(m.id),
      from: String(m.from),
      to: String(m.to),
      kind: m.kind,
      label: text(m.label),
      number: m.kind === 'call' ? calls : null,
      condition: makeCondition(m.condition),
      source: sourceOf(m.source),
    });
  }
  const order = [];
  const seen = new Set();
  const add = (id) => {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(byId.get(id));
    }
  };
  for (const m of kept) {
    add(m.from);
    add(m.to);
  }
  for (const id of byId.keys()) add(id);

  const truncated = calls < total;
  const allNotes = truncated ? [...notes, note('cap', calls, `showing ${calls} of ${total} messages (cap)`)] : [...notes];
  return {
    ...emptySequence(base.type, base.commitSha, base.scope),
    title: base.title ?? SEQUENCE_LABELS[base.type] ?? 'Sequence',
    source: base.source ?? null,
    participants: order,
    messages: kept,
    completeness: {
      shown: calls,
      total,
      limit,
      truncated,
      edgesShown: kept.length,
      edgesTotal: valid.length,
      notes: allNotes.filter((x) => x && x.count > 0),
    },
  };
}

/**
 * A sequence model read defensively for the generators and the renderer:
 * participants with a string id (first wins), and messages between them, in
 * model order. Never mutates the model.
 *
 * @returns {{participants: object[], messages: object[]}}
 */
export function readSequence(model) {
  const participants = [];
  const ids = new Set();
  for (const p of Array.isArray(model?.participants) ? model.participants : []) {
    if (p && typeof p.id === 'string' && !ids.has(p.id)) {
      ids.add(p.id);
      participants.push(p);
    }
  }
  const messages = (Array.isArray(model?.messages) ? model.messages : []).filter((m) => m && ids.has(m.from) && ids.has(m.to));
  return { participants, messages };
}

/** The message number for display ('3. '), or '' for a return or an unnumbered message. */
export const messageNumber = (m) => (Number.isInteger(m?.number) && m.number > 0 ? `${m.number}. ` : '');

/**
 * Consecutive messages grouped by condition id: [{ condition, messages }],
 * condition null for unconditional runs.
 */
export function sequenceSegments(messages) {
  const segments = [];
  for (const m of messages) {
    const c = m.condition && typeof m.condition === 'object' && m.condition.id !== undefined && m.condition.id !== null ? m.condition : null;
    const last = segments[segments.length - 1];
    const sameBlock = last && (c === null ? last.condition === null : last.condition !== null && String(last.condition.id) === String(c.id));
    if (sameBlock) last.messages.push(m);
    else segments.push({ condition: c, messages: [m] });
  }
  return segments;
}
