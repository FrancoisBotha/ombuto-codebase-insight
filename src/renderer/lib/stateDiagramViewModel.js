// State machines on the Diagrams screen (STAPI-004, epic 20 FR-138). Pure
// helpers for DiagramsView and the graph renderer, reading the diagrams:list
// stateGroups (src/main/diagrams/stateDiagrams.js) and the state machine model
// (src/shared/diagrams/stateMachineModel.js):
//   stateNodeStyle      how a node is drawn: the start node as a filled dot,
//                       states as rounded boxes (the initial state in mint),
//                       flagged states (no incoming / no outgoing / neither)
//                       with a coloured border and a badge, inferred machines
//                       with dashed borders
//   stateEdgeStyle      transitions as labelled arrows (dashed when inferred)
//                       carrying their line, so a click opens it
//   stateMachineGroup   the gallery's State machines group: one card per
//                       machine; inferred ones read "Computed · inferred" and
//                       have a dashed border
// Repo-derived text is returned as plain strings for Vue text interpolation.
import { clip } from './boxDiagramModel.js';
import { cardKey } from './diagramGalleryModel.js';
import {
  STATE_MACHINE_TYPE,
  STATE_MACHINE_LABEL,
  STATE_GROUP_LABEL,
  STATE_FLAG_LABELS,
  INFERRED_LABEL,
} from '../../shared/diagrams/stateMachineModel.js';

/** Corner radius of a state box: rounder than the 6px of other graph nodes. */
export const STATE_RX = 14;
/** Size of the start dot (its layout node is this square). */
export const START_DOT_SIZE = 18;

/** Dash of an inferred machine's state borders and transitions. */
export const INFERRED_NODE_DASH = '4 3';
export const INFERRED_EDGE_DASH = '5 4';

/** Badge per flag. */
export const STATE_FLAG_BADGES = Object.freeze({
  isolated: Object.freeze({ text: 'NO TRANSITIONS', tone: 'red' }),
  no_incoming: Object.freeze({ text: 'NO IN', tone: 'yellow' }),
  no_outgoing: Object.freeze({ text: 'NO OUT', tone: 'yellow' }),
});

const EDGE_LABEL_CHARS = 28;
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * How the graph renderer draws a state machine node: { tone, shape ('dot' |
 * 'box'), rx, stroke, fill, dash, sub, badges, facts, flag }.
 */
export function stateNodeStyle(n) {
  const a = n?.attrs ?? {};
  const dash = a.inferred === true ? INFERRED_NODE_DASH : '';
  if (n?.kind === 'start') {
    return { tone: 'start', shape: 'dot', rx: 0, stroke: 'var(--om-text-strong)', fill: 'var(--om-text-strong)', dash: '', sub: '', badges: [], facts: ['start'], flag: null };
  }
  if (n?.kind === 'any') {
    return {
      tone: 'any', shape: 'box', rx: STATE_RX, stroke: 'var(--om-gray-500)', fill: 'var(--om-inset)', dash: '3 3', sub: '', badges: [],
      facts: ['transitions declared on every state'], flag: null,
    };
  }
  const flag = Object.hasOwn(STATE_FLAG_BADGES, a.flag) ? a.flag : null;
  const facts = [];
  if (a.initial === true) facts.push('initial state');
  if (flag) facts.push(STATE_FLAG_LABELS[flag]);
  if (Number.isFinite(Number(a.incoming)) && Number.isFinite(Number(a.outgoing))) facts.push(`${Number(a.incoming)} in, ${Number(a.outgoing)} out`);
  if (a.undeclared === true) facts.push('not among the declared states');
  if (a.inferred === true) facts.push(INFERRED_LABEL);
  let tone = 'default';
  let stroke = 'var(--om-border-hover)';
  let fill = 'var(--om-card)';
  if (flag === 'isolated') {
    tone = 'isolated';
    stroke = 'var(--om-danger)';
    fill = 'color-mix(in srgb, var(--om-danger) 10%, var(--om-card))';
  } else if (flag) {
    tone = 'flagged';
    stroke = 'var(--om-tone-yellow-fg)';
  } else if (a.initial === true) {
    tone = 'initial';
    stroke = 'var(--om-mint)';
  }
  return { tone, shape: 'box', rx: STATE_RX, stroke, fill, dash, sub: '', badges: flag ? [{ ...STATE_FLAG_BADGES[flag] }] : [], facts, flag };
}

/**
 * How the graph renderer draws a transition: a labelled arrow, dashed when
 * inferred, with its line as `source` (null for the start arrow).
 */
export function stateEdgeStyle(e) {
  const inferred = e?.attrs?.inferred === true;
  const isTransition = e?.kind === 'transition';
  const source = isTransition && e.source && typeof e.source.path === 'string' ? { ...e.source } : null;
  return {
    stroke: 'var(--om-gray-300)',
    width: 1.3,
    dash: isTransition && inferred ? INFERRED_EDGE_DASH : '',
    markerEnd: 'dg-g-arrow',
    label: isTransition && typeof e.label === 'string' ? clip(e.label, EDGE_LABEL_CHARS) : '',
    tag: '',
    inCycle: false,
    noImport: false,
    direction: null,
    inferred,
    source,
  };
}

/** Tooltip facts of a transition. */
export function stateEdgeFacts(e, st) {
  if (e?.kind === 'initial') return ['initial state'];
  const facts = [st.label ? `${e.attrs?.labelKind === 'function' ? 'function' : 'event'} ${st.label}` : 'unnamed function'];
  if (e?.attrs?.internal === true) facts.push('stays in the state');
  if (st.inferred) facts.push(INFERRED_LABEL);
  if (st.source) facts.push(`${st.source.path}${Number.isInteger(st.source.line) ? `:${st.source.line}` : ''}`);
  return facts;
}

/** The header's type text: 'State machine', with ' · inferred' for an inferred machine. */
export const stateTypeLabel = (model) => (model?.inferred === true ? `${STATE_MACHINE_LABEL} · ${INFERRED_LABEL}` : STATE_MACHINE_LABEL);

export const NO_MACHINES_NOTE = 'Needs XState machines, Python transitions machines, or guarded status assignments in TS/JS, Python, Java or C#.';

const str = (v) => (v === null || v === undefined ? '' : String(v));
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** The gallery's State machines group, or null when the list has no stateGroups. */
export function stateMachineGroup(list, selectedKey) {
  if (!Array.isArray(list?.stateGroups)) return null;
  const g = list.stateGroups.find((x) => x?.type === STATE_MACHINE_TYPE);
  if (!g) return null;
  const available = g.available !== false;
  const reason = available ? null : str(g.reason) || 'Not available yet';
  const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
    const scope = d.scope ?? null;
    const key = cardKey(STATE_MACHINE_TYPE, scope);
    const inferred = d.inferred === true;
    return {
      key,
      type: STATE_MACHINE_TYPE,
      scope,
      title: str(d.title) || STATE_MACHINE_LABEL,
      typeLabel: STATE_MACHINE_LABEL,
      source: str(d.source),
      counts: [s(n(d.counts?.states), 'state'), s(n(d.counts?.transitions), 'transition')].join(' · '),
      computed: inferred ? `Computed · ${INFERRED_LABEL}` : 'Computed',
      inferred,
      icon: 'mdi-function-variant',
      thumb: 'mdi-state-machine',
      selected: key === selectedKey,
    };
  });
  const note = !available ? reason : cards.length === 0 ? NO_MACHINES_NOTE : null;
  return { type: STATE_MACHINE_TYPE, label: str(g.label) || STATE_GROUP_LABEL, available, reason, note, cards };
}
