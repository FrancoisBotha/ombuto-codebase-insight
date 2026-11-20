// The state machine diagram type (STAPI-004, epic 20 FR-138). Built in the
// main process by src/main/diagrams/builders/stateMachine.js from
// metric_state_machine and metric_state_transition (declared XState /
// Python `transitions` machines and machines inferred from guarded status
// assignments, src/worker/transform/stateMachines.js); served by
// diagrams:list (stateGroups) and diagrams:get. An Epic 17 graph model
// (diagramModel.js, kind 'graph') drawn by the graph renderer with rounded
// state boxes and a start dot; Mermaid writes it as stateDiagram-v2 and
// PlantUML as a state diagram. Pure module, no I/O.
//
// Not in DIAGRAM_TYPES: the Epic 17 gallery groups stay as they are, and
// diagrams:list carries state machines as stateGroups next to them.
//
// Scope: { kind: 'machine', path, name, line? }: the machine's file
// (metric_state_machine.path), its name and, to pick one of several with
// that name in the file, its line. Required.
//
// Model (buildStateDiagram), on top of the Epic 17 graph model:
//   inferred   true for a machine inferred from guarded status assignments
//   machine    { machineId, inferred, kind, name, enumName, fieldName,
//              initialState, states, isolatedStates, stateSource,
//              statesPath, statesLine, assignmentCount, path, line }
//   node 'start'          kind 'start': the start dot, only when the initial
//                         state is known
//   node 'state:<name>'   kind 'state', one per state in declaration order
//                         (then states only a transition names); attrs
//                         { initial, incoming, outgoing, flag, inferred,
//                         undeclared }. flag: 'isolated' (no incoming and no
//                         outgoing transition, metric_state_machine
//                         .isolated_states), 'no_incoming' (never entered and
//                         not the initial state), 'no_outgoing' (never left),
//                         or null
//   node 'any'            kind 'any': 'any state', the source of
//                         transitions declared on every state ('*')
//   edge 'initial'        start -> the initial state
//   edge 'transition:<n>' one per metric_state_transition, labelled with the
//                         event (declared) or the function (inferred); a
//                         targetless / internal transition loops back to its
//                         source; source { path, line } opens the line;
//                         attrs { transitionId, inferred, labelKind,
//                         internal }
// Notes: 'inferred' ('inferred from N assignments'), 'isolated',
// 'no_incoming', 'no_outgoing' and, for a declared machine with no literal
// initial state, 'no_initial'.
import { finishDiagram, emptyDiagram, makeEdge, note, plural, sourceAt } from './diagramModel.js';

export const STATE_MACHINE_TYPE = 'state_machine';

/** State diagram types, in gallery order. */
export const STATE_DIAGRAM_TYPES = Object.freeze([STATE_MACHINE_TYPE]);

/** Which renderer draws each state type. */
export const STATE_DIAGRAM_KIND = Object.freeze({ state_machine: 'graph' });

/** Gallery labels: the type, and the group. */
export const STATE_MACHINE_LABEL = 'State machine';
export const STATE_GROUP_LABEL = 'State machines';

/** Scope kinds the state machine accepts (required). */
export const STATE_MACHINE_SCOPES = Object.freeze(['machine']);

/** Shown on an inferred machine's card, and its header. */
export const INFERRED_LABEL = 'inferred';

/** The source state of a transition declared on every state. */
export const ANY_STATE = '*';

export const START_NODE_ID = 'start';
export const ANY_NODE_ID = 'any';
export const ANY_STATE_LABEL = 'any state';

/** Readable state flags. */
export const STATE_FLAG_LABELS = Object.freeze({
  isolated: 'no incoming or outgoing transitions',
  no_incoming: 'no incoming transitions',
  no_outgoing: 'no outgoing transitions',
});

/**
 * How the Mermaid / PlantUML generators mark a flagged state: the Mermaid
 * class, the PlantUML stereotype and the (light theme) border colour.
 */
export const STATE_FLAG_STYLES = Object.freeze({
  isolated: Object.freeze({ cls: 'isolated', stereotype: 'isolated', stroke: '#c0392b' }),
  no_incoming: Object.freeze({ cls: 'noincoming', stereotype: 'no incoming', stroke: '#b7791f' }),
  no_outgoing: Object.freeze({ cls: 'nooutgoing', stereotype: 'no outgoing', stroke: '#b7791f' }),
});

const transitionOrder = (e) => (Number.isFinite(Number(e.attrs?.transitionId)) ? Number(e.attrs.transitionId) : Number.MAX_SAFE_INTEGER);

/**
 * The generators' view of a state machine model: the start node (or null),
 * the other nodes in model order, the initial edges, the transitions in
 * source order (metric_state_transition.transition_id) and the
 * "inferred" note text (null for a declared machine).
 */
export function readStateMachine(model) {
  const seen = new Set();
  const nodes = (Array.isArray(model?.nodes) ? model.nodes : []).filter((n) => n && typeof n.id === 'string' && !seen.has(n.id) && seen.add(n.id));
  const start = nodes.find((n) => n.kind === 'start') ?? null;
  const states = nodes.filter((n) => n.kind !== 'start');
  const edges = Array.isArray(model?.edges) ? model.edges.filter(Boolean) : [];
  return {
    start,
    states,
    initial: edges.filter((e) => e.kind === 'initial'),
    transitions: edges
      .filter((e) => e.kind !== 'initial')
      .map((e) => ({ ...e, from: String(e.from), to: String(e.to), id: String(e.id ?? '') }))
      .sort((a, b) => transitionOrder(a) - transitionOrder(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    note: model?.inferred === true ? inferredText(model.machine?.assignmentCount) : null,
  };
}

export const isStateDiagramType = (type) => typeof type === 'string' && STATE_DIAGRAM_TYPES.includes(type);

export const stateNodeId = (name) => `state:${name}`;

/** The diagrams:get scope of a machine. */
export const machineScope = (m) => ({ kind: 'machine', path: m.path, name: m.name, line: m.line });

/** 'order state machine'. */
export const machineTitle = (m) => `${m.name} state machine`;

/** 'inferred from 7 assignments'. */
export const inferredText = (count) =>
  Number.isFinite(Number(count)) && count !== null ? `${INFERRED_LABEL} from ${plural(Number(count), 'assignment')}` : INFERRED_LABEL;

const str = (v) => (v === null || v === undefined ? null : String(v));

/**
 * Nodes, edges and notes of a machine, before the element limit.
 *
 * @param {object} machine      see `machine` above (camelCase metric_state_machine)
 * @param {Array<{transitionId: number, inferred?: boolean, sourceState: string, targetState: string|null,
 *                label: string|null, labelKind: string, path: string, line: number}>} transitions  in transition order
 */
export function stateMachineParts(machine, transitions) {
  const inferred = machine.inferred === true;
  const declared = Array.isArray(machine.states) ? machine.states.map(String) : [];
  const names = [...new Set(declared)];
  const undeclared = new Set();
  const addState = (s) => {
    if (s === null || s === undefined || s === ANY_STATE || names.includes(s)) return;
    names.push(s);
    undeclared.add(s);
  };
  const initial = str(machine.initialState);
  addState(initial);
  for (const t of transitions) {
    addState(str(t.sourceState));
    addState(str(t.targetState));
  }

  const hasAny = transitions.some((t) => t.sourceState === ANY_STATE);
  const incoming = new Map(names.map((s) => [s, 0]));
  const outgoing = new Map(names.map((s) => [s, 0]));
  // '*' counts as outgoing for every state; a targetless / internal transition enters nothing.
  for (const t of transitions) {
    if (t.sourceState === ANY_STATE) for (const s of names) outgoing.set(s, outgoing.get(s) + 1);
    else outgoing.set(t.sourceState, outgoing.get(t.sourceState) + 1);
    if (t.targetState !== null && t.targetState !== undefined) incoming.set(t.targetState, incoming.get(t.targetState) + 1);
  }

  const isolated = new Set(Array.isArray(machine.isolatedStates) ? machine.isolatedStates.map(String) : []);
  const flagOf = (s) => {
    if (isolated.has(s)) return 'isolated';
    if (incoming.get(s) === 0 && s !== initial) return 'no_incoming';
    if (outgoing.get(s) === 0) return 'no_outgoing';
    return null;
  };
  const stateSource = machine.statesPath ? sourceAt(machine.statesPath, machine.statesLine) : sourceAt(machine.path, machine.line);

  const nodes = [];
  if (initial !== null) {
    nodes.push({ id: START_NODE_ID, label: '', kind: 'start', source: null, ref: null, size: Number.MAX_SAFE_INTEGER, attrs: {} });
  }
  for (const s of names) {
    nodes.push({
      id: stateNodeId(s),
      label: s,
      kind: 'state',
      source: undeclared.has(s) ? null : stateSource,
      ref: null,
      size: incoming.get(s) + outgoing.get(s) + (s === initial ? Number.MAX_SAFE_INTEGER / 2 : 0),
      attrs: {
        initial: s === initial,
        incoming: incoming.get(s),
        outgoing: outgoing.get(s),
        flag: flagOf(s),
        inferred,
        undeclared: undeclared.has(s),
      },
    });
  }
  if (hasAny) {
    nodes.push({ id: ANY_NODE_ID, label: ANY_STATE_LABEL, kind: 'any', source: null, ref: null, size: Number.MAX_SAFE_INTEGER, attrs: { inferred } });
  }

  const edges = [];
  if (initial !== null) {
    edges.push(makeEdge({ id: 'initial', from: START_NODE_ID, to: stateNodeId(initial), kind: 'initial', source: sourceAt(machine.path, machine.line), attrs: { inferred } }));
  }
  for (const t of transitions) {
    const from = t.sourceState === ANY_STATE ? ANY_NODE_ID : stateNodeId(t.sourceState);
    const internal = t.targetState === null || t.targetState === undefined;
    edges.push(
      makeEdge({
        id: `transition:${t.transitionId}`,
        from,
        to: internal ? from : stateNodeId(t.targetState),
        kind: 'transition',
        label: str(t.label),
        source: sourceAt(t.path, t.line),
        attrs: { transitionId: t.transitionId, inferred: t.inferred ?? inferred, labelKind: t.labelKind ?? (inferred ? 'function' : 'event'), internal },
      }),
    );
  }

  const count = (flag) => names.filter((s) => flagOf(s) === flag).length;
  const notes = [];
  if (inferred) notes.push(note('inferred', Number(machine.assignmentCount) || 1, inferredText(machine.assignmentCount)));
  if (!inferred && initial === null) notes.push(note('no_initial', 1, 'initial state not declared'));
  for (const flag of ['isolated', 'no_incoming', 'no_outgoing']) {
    const n = count(flag);
    notes.push(note(flag, n, `${plural(n, 'state')} with ${STATE_FLAG_LABELS[flag]}`));
  }
  return { nodes, edges, notes };
}

/**
 * The state machine diagram model for a machine and its transitions.
 *
 * @param {{commitSha: string|null, scope: object, machine: object, transitions: object[], limit: number}} p
 */
export function buildStateDiagram({ commitSha, scope, machine, transitions, limit }) {
  const parts = stateMachineParts(machine, transitions);
  const model = finishDiagram(
    { type: STATE_MACHINE_TYPE, commitSha, title: machineTitle(machine), scope, source: machine.path },
    { elements: parts.nodes, edges: parts.edges, limit, notes: parts.notes },
  );
  return { ...model, inferred: machine.inferred === true, machine: { ...machine } };
}

/** An empty or unavailable state machine model. */
export function emptyStateDiagram(commitSha, scope, reason = null) {
  return { ...emptyDiagram(STATE_MACHINE_TYPE, commitSha, scope, reason), inferred: false, machine: null };
}
