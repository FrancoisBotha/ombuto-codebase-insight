// State machine builder (STAPI-004, epic 20 FR-138). Reads
// metric_state_machine and metric_state_transition for the analysed commit
// (declared XState / Python `transitions` machines and machines inferred from
// guarded status assignments, written by src/worker/transform/stateMachines.js)
// and turns one machine into the graph model documented in
// src/shared/diagrams/stateMachineModel.js. Read-only.
//
// cards(ctx)   one card per metric_state_machine row, in machine_id order
//              (declared by path and line, then inferred by name), leaving
//              out machines whose file is not in the analysed tree:
//              { type, scope, title, source, machineId, machineKind,
//              inferred, counts: { states, transitions } }
// build(ctx, scope, options)   the machine named by the scope (path, name,
//              and line when given; the first by machine_id otherwise), or
//              an unavailable model saying it was not found.
import { elementLimit } from '../../../shared/diagrams/diagramModel.js';
import {
  STATE_MACHINE_TYPE,
  buildStateDiagram,
  emptyStateDiagram,
  machineScope,
  machineTitle,
} from '../../../shared/diagrams/stateMachineModel.js';

function parseJsonArray(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

const MACHINE_COLUMNS = `machine_id, inferred, kind, name, enum_name, field_name, initial_state, states, isolated_states,
  state_source, states_path, states_line, assignment_count, path, line`;

function readMachine(r) {
  return {
    machineId: r.machine_id,
    inferred: r.inferred === 1,
    kind: r.kind,
    name: r.name,
    enumName: r.enum_name ?? null,
    fieldName: r.field_name ?? null,
    initialState: r.initial_state ?? null,
    states: parseJsonArray(r.states),
    isolatedStates: parseJsonArray(r.isolated_states),
    stateSource: r.state_source,
    statesPath: r.states_path ?? null,
    statesLine: r.states_line ?? null,
    assignmentCount: r.assignment_count ?? null,
    path: r.path,
    line: r.line,
  };
}

/** Every machine of the commit whose file is in the analysed tree, in machine_id order. */
export function listMachines(ctx) {
  return ctx.db
    .prepare(`SELECT ${MACHINE_COLUMNS} FROM metric_state_machine WHERE commit_sha = ? ORDER BY machine_id`)
    .all(ctx.commitSha)
    .map(readMachine)
    .filter((m) => ctx.isIncluded(m.path));
}

/** A machine's transitions in transition_id order; lines in excluded files lose their source. */
export function readTransitions(ctx, machineId) {
  return ctx.db
    .prepare(
      `SELECT transition_id, inferred, source_state, target_state, label, label_kind, path, line
         FROM metric_state_transition WHERE commit_sha = ? AND machine_id = ? ORDER BY transition_id`,
    )
    .all(ctx.commitSha, machineId)
    .map((r) => ({
      transitionId: r.transition_id,
      inferred: r.inferred === 1,
      sourceState: r.source_state,
      targetState: r.target_state ?? null,
      label: r.label ?? null,
      labelKind: r.label_kind,
      path: ctx.isIncluded(r.path) ? r.path : null,
      line: r.line,
    }));
}

function transitionCounts(ctx) {
  const rows = ctx.db.prepare('SELECT machine_id, COUNT(*) AS n FROM metric_state_transition WHERE commit_sha = ? GROUP BY machine_id').all(ctx.commitSha);
  return new Map(rows.map((r) => [r.machine_id, r.n]));
}

/** The machine a scope names, or null. */
export function findMachine(ctx, scope) {
  const line = Number.isInteger(scope.line) ? scope.line : null;
  return listMachines(ctx).find((m) => m.path === scope.path && m.name === scope.name && (line === null || m.line === line)) ?? null;
}

export const stateMachineBuilder = Object.freeze({
  cards(ctx) {
    const counts = transitionCounts(ctx);
    return listMachines(ctx).map((m) => ({
      type: STATE_MACHINE_TYPE,
      scope: machineScope(m),
      title: machineTitle(m),
      source: m.path,
      machineId: m.machineId,
      machineKind: m.kind,
      inferred: m.inferred,
      counts: { states: m.states.length, transitions: counts.get(m.machineId) ?? 0 },
    }));
  },

  build(ctx, scope, options = {}) {
    const machine = findMachine(ctx, scope);
    if (!machine) {
      return emptyStateDiagram(ctx.commitSha, scope, `State machine ${JSON.stringify(scope.name)} not found in ${scope.path} for this commit`);
    }
    return buildStateDiagram({
      commitSha: ctx.commitSha,
      scope,
      machine,
      transitions: readTransitions(ctx, machine.machineId),
      limit: elementLimit(STATE_MACHINE_TYPE, options.limit),
    });
  },
});
