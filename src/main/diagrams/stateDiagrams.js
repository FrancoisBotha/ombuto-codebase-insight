// diagrams:list / diagrams:get for the Epic 20 state machines (STAPI-004,
// FR-138; src/shared/diagrams/stateMachineModel.js), served next to the
// Epic 17 types by diagramQueries.js.
//
// diagrams:list adds
//   stateGroups  [{ type ('state_machine'), label ('State machines'), kind
//                ('graph'), stage ('transform'), scopes (['machine']),
//                available, reason, diagrams }], unavailable until Transform
//                (metric_state_machine) has finished for the commit. One card
//                per metric_state_machine row: { type, scope: { kind:
//                'machine', path, name, line }, title, source, machineId,
//                machineKind, inferred, counts: { states, transitions } }.
// diagrams:get takes 'state_machine' with a machine scope (required) and
// options.limit (nodes).
import { STATE_DIAGRAM_TYPES, STATE_DIAGRAM_KIND, STATE_GROUP_LABEL, STATE_MACHINE_SCOPES, emptyStateDiagram } from '../../shared/diagrams/stateMachineModel.js';
import { createDiagramContext, stageReason } from './diagramContext.js';
import { stateMachineBuilder } from './builders/stateMachine.js';

/** The stage state machines read from (metric_state_machine). */
export const STATE_STAGE = 'transform';

const BUILDERS = Object.freeze({ state_machine: stateMachineBuilder });

function stateGroup(type, available, reason, diagrams) {
  return {
    type,
    label: STATE_GROUP_LABEL,
    kind: STATE_DIAGRAM_KIND[type],
    stage: STATE_STAGE,
    scopes: [...STATE_MACHINE_SCOPES],
    available,
    reason,
    diagrams,
  };
}

/** stateGroups with every state type unavailable for `reason`. */
export const emptyStateGroups = (reason) => STATE_DIAGRAM_TYPES.map((t) => stateGroup(t, false, reason, []));

/** { stateGroups } for diagrams:list. */
export function listStateDiagrams(db, commitSha) {
  const reason = stageReason(db, commitSha, STATE_STAGE);
  if (reason) return { stateGroups: emptyStateGroups(reason) };
  const ctx = createDiagramContext(db, commitSha);
  return { stateGroups: STATE_DIAGRAM_TYPES.map((t) => stateGroup(t, true, null, BUILDERS[t].cards(ctx))) };
}

function requireText(value, what) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`diagrams: a machine scope needs a non-empty ${what}`);
}

/**
 * Validates a state machine scope and returns it normalised:
 * { kind: 'machine', path, name, line? }. A scope is required.
 */
export function normaliseStateScope(type, scope) {
  if (scope === undefined || scope === null) throw new TypeError(`diagrams: ${type} needs a scope (${STATE_MACHINE_SCOPES.join(', ')})`);
  if (typeof scope !== 'object' || Array.isArray(scope)) throw new TypeError('diagrams: scope must be an object');
  if (!STATE_MACHINE_SCOPES.includes(scope.kind)) {
    throw new TypeError(`diagrams: ${type} does not take a ${JSON.stringify(scope.kind)} scope (${STATE_MACHINE_SCOPES.join(', ')})`);
  }
  requireText(scope.path, 'path');
  requireText(scope.name, 'name');
  let path = scope.path.replace(/\\/g, '/');
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/^\/+/, '');
  const out = { kind: 'machine', path, name: scope.name };
  if (scope.line !== undefined && scope.line !== null) {
    if (!Number.isInteger(scope.line) || scope.line < 1) throw new TypeError('diagrams: scope line must be a positive integer');
    out.line = scope.line;
  }
  return out;
}

/** One state machine model; the scope must already be normalised. */
export function getStateDiagram(db, commitSha, type, scope, options) {
  const reason = stageReason(db, commitSha, STATE_STAGE);
  if (reason) return emptyStateDiagram(commitSha, scope, reason);
  return BUILDERS[type].build(createDiagramContext(db, commitSha), scope, options);
}
