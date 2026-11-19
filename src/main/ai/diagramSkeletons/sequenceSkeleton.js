// The sequence diagram skeleton (epic 18 AIDIAG-004, FR-122): the Epic 19
// request flow of a route, or the call path from a function, as skeleton
// elements and edges. Participants and messages come only from that path:
//   participant  → element 'participant:<path participant id>', kind participant,
//                  at the participant's lines
//   message      → edge 'message:NNN' (call order, 1-based, zero-padded so the
//                  ids sort in call order), kind call, at the call site line;
//                  label = the call, '→ <return type>' when declared, and
//                  '(conditional)' for calls under a condition
// A participant whose file is not in the commit's tree, and every message
// that touches one or a participant the path does not list, is left out (and
// counted). Participants no kept message touches are left out. Messages are
// capped (the first `cap` in call order).
//
// When there is no call graph, no call path for the target, or a path with no
// calls, the build throws DiagramUnavailableError (code sequence_unavailable)
// with the reason, and the graph reports the type unavailable.
import { DiagramUnavailableError } from '../diagramNodes/context.js';
import { NO_CALL_GRAPH_REASON, parseSequenceTarget, resolveCallGraph } from './callGraph.js';

/** Most messages a sequence skeleton keeps by default. */
export const DEFAULT_SEQUENCE_MESSAGE_CAP = 40;

const UNAVAILABLE = 'sequence_unavailable';
const unavailable = (reason) => new DiagramUnavailableError(reason, UNAVAILABLE);

const pad = (n) => String(n).padStart(3, '0');
const isPosInt = (n) => Number.isInteger(n) && n >= 1;

function messageLabel(m) {
  let label = typeof m.label === 'string' && m.label.trim() !== '' ? m.label.trim() : 'call';
  if (typeof m.returnType === 'string' && m.returnType.trim() !== '') label += ` → ${m.returnType.trim()}`;
  if (m.conditional === true) label += ' (conditional)';
  return label;
}

/** The call path for the request, or throws DiagramUnavailableError. */
async function loadCallPath({ db, commitSha, scopeRef, callGraph }) {
  const target = parseSequenceTarget(scopeRef);
  if (!target) throw unavailable('A sequence diagram needs a route or a function to start from.');
  const source = resolveCallGraph(callGraph);
  if (!source) throw unavailable(NO_CALL_GRAPH_REASON);
  const path = await source.callPath({ db, commitSha, target });
  const name = target.kind === 'route' ? `${target.method} ${target.path}` : target.name;
  if (!path || !Array.isArray(path.participants) || !Array.isArray(path.messages)) {
    throw unavailable(`The call graph (Epic 19) has no call path for ${target.kind} ${name}.`);
  }
  return { target, name, path };
}

/**
 * Builds the sequence skeleton for a route or function.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string, scopeRef: string,
 *          cap?: number, callGraph?: object}} req
 */
export async function buildSequenceSkeleton({ db, commitSha, scopeRef, cap, callGraph } = {}) {
  const { target, name, path } = await loadCallPath({ db, commitSha, scopeRef, callGraph });
  const limit = isPosInt(cap) ? cap : DEFAULT_SEQUENCE_MESSAGE_CAP;

  const inTree = db.prepare('SELECT 1 FROM raw_tree_entry WHERE commit_sha = ? AND path = ?');
  const participants = new Map();
  for (const p of path.participants) {
    if (!p || typeof p.id !== 'string' || p.id === '' || participants.has(p.id)) continue;
    if (typeof p.path !== 'string' || !isPosInt(p.startLine) || !isPosInt(p.endLine) || p.startLine > p.endLine) continue;
    if (!inTree.get(commitSha, p.path)) continue;
    participants.set(p.id, {
      id: `participant:${p.id}`,
      kind: 'participant',
      label: typeof p.label === 'string' && p.label !== '' ? p.label : p.id,
      ...(typeof p.kind === 'string' && p.kind !== '' ? { detail: p.kind } : {}),
      path: p.path,
      startLine: p.startLine,
      endLine: p.endLine,
    });
  }

  const valid = [];
  let droppedMessages = 0;
  for (const m of path.messages) {
    const ok = m && participants.has(m.from) && participants.has(m.to) && typeof m.path === 'string' && isPosInt(m.line) && inTree.get(commitSha, m.path);
    if (ok) valid.push(m);
    else droppedMessages++;
  }
  if (valid.length === 0) throw unavailable(`The call path for ${target.kind} ${name} has no resolved calls to draw.`);

  const kept = valid.slice(0, limit);
  const edges = kept.map((m, i) => ({
    id: `message:${pad(i + 1)}`,
    from: participants.get(m.from).id,
    to: participants.get(m.to).id,
    kind: 'call',
    label: messageLabel(m),
    path: m.path,
    startLine: m.line,
    endLine: m.line,
  }));
  const used = new Set(kept.flatMap((m) => [m.from, m.to]));
  const elements = [...participants.entries()].filter(([id]) => used.has(id)).map(([, e]) => e);

  return {
    kind: 'sequence',
    scopeRef: target.ref,
    title: `${target.kind === 'route' ? 'Request flow' : 'Call path'}: ${path.target?.label ?? name}`,
    elements,
    edges,
    completeness: {
      unit: 'messages',
      shown: kept.length,
      total: valid.length,
      cap: limit,
      truncated: kept.length < valid.length,
      droppedMessages,
    },
  };
}

/**
 * Whether a sequence diagram can be built for the target: {available: true,
 * reason: null}, or {available: false, reason} (no call graph, no call path,
 * no calls). Never throws for those.
 */
export async function sequenceAvailability(req) {
  try {
    await buildSequenceSkeleton(req);
    return { available: true, reason: null };
  } catch (err) {
    if (err instanceof DiagramUnavailableError) return { available: false, reason: err.message };
    throw err;
  }
}
