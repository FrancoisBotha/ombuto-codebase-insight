// State machine diagram models (STAPI-004, FR-138) for the generator golden
// tests and the Diagrams view tests: the shape src/main/diagrams/builders/
// stateMachine.js returns from diagrams:get, built from hand-written
// metric_state_machine / metric_state_transition rows.
import { buildStateDiagram, machineScope } from '../../../src/shared/diagrams/stateMachineModel.js';

export const ORDER_FILE = 'src/orders/orderMachine.ts';
export const SERVICE_FILE = 'src/orders/orderService.ts';
export const ENUM_FILE = 'src/orders/orderStatus.ts';

/** A declared XState machine: initial 'pending', a dead end, an isolated state. */
export function declaredMachine({ name = (n) => n } = {}) {
  return {
    machineId: 1,
    inferred: false,
    kind: 'xstate',
    name: name('order'),
    enumName: null,
    fieldName: null,
    initialState: name('pending'),
    states: [name('pending'), name('paid'), name('shipped'), name('cancelled'), name('archived')],
    isolatedStates: [name('archived')],
    stateSource: 'declared',
    statesPath: null,
    statesLine: null,
    assignmentCount: null,
    path: ORDER_FILE,
    line: 3,
  };
}

export function declaredTransitions({ name = (n) => n } = {}) {
  return [
    { transitionId: 1, inferred: false, sourceState: name('pending'), targetState: name('paid'), label: name('PAY'), labelKind: 'event', path: ORDER_FILE, line: 7 },
    { transitionId: 2, inferred: false, sourceState: name('pending'), targetState: name('cancelled'), label: name('CANCEL'), labelKind: 'event', path: ORDER_FILE, line: 8 },
    { transitionId: 3, inferred: false, sourceState: name('paid'), targetState: name('shipped'), label: name('SHIP'), labelKind: 'event', path: ORDER_FILE, line: 12 },
    { transitionId: 4, inferred: false, sourceState: name('paid'), targetState: name('cancelled'), label: name('REFUND'), labelKind: 'event', path: ORDER_FILE, line: 13 },
  ];
}

/** An inferred machine: OrderStatus.status from 4 guarded assignments, states from the enum. */
export function inferredMachine() {
  return {
    machineId: 2,
    inferred: true,
    kind: 'status',
    name: 'OrderStatus.status',
    enumName: 'OrderStatus',
    fieldName: 'status',
    initialState: null,
    states: ['NEW', 'PAID', 'SHIPPED', 'LOST'],
    isolatedStates: ['LOST'],
    stateSource: 'enum',
    statesPath: ENUM_FILE,
    statesLine: 1,
    assignmentCount: 4,
    path: SERVICE_FILE,
    line: 10,
  };
}

export function inferredTransitions() {
  return [
    { transitionId: 1, inferred: true, sourceState: 'NEW', targetState: 'PAID', label: 'pay', labelKind: 'function', path: SERVICE_FILE, line: 10 },
    { transitionId: 2, inferred: true, sourceState: 'PAID', targetState: 'SHIPPED', label: 'ship', labelKind: 'function', path: SERVICE_FILE, line: 18 },
    { transitionId: 3, inferred: true, sourceState: 'PAID', targetState: 'NEW', label: 'reopen', labelKind: 'function', path: SERVICE_FILE, line: 25 },
    { transitionId: 4, inferred: true, sourceState: 'SHIPPED', targetState: 'PAID', label: null, labelKind: 'function', path: SERVICE_FILE, line: 31 },
  ];
}

const COMMIT = 'a'.repeat(40);

/** The declared machine's model; `name` rewrites every repo-derived name (hostile-name tests). */
export function declaredStateModel(opts = {}) {
  const machine = declaredMachine(opts);
  return buildStateDiagram({ commitSha: COMMIT, scope: machineScope(machine), machine, transitions: declaredTransitions(opts), limit: 300 });
}

export function inferredStateModel() {
  const machine = inferredMachine();
  return buildStateDiagram({ commitSha: COMMIT, scope: machineScope(machine), machine, transitions: inferredTransitions(), limit: 300 });
}

const card = (m, transitions) => ({
  type: 'state_machine',
  scope: machineScope(m),
  title: `${m.name} state machine`,
  source: m.path,
  machineId: m.machineId,
  machineKind: m.kind,
  inferred: m.inferred,
  counts: { states: m.states.length, transitions },
});

/** diagrams:list with the Epic 17 groups empty and the two state machine cards. */
export function stateMachineList() {
  return {
    commitSha: COMMIT,
    groups: [],
    callGroups: [],
    routes: [],
    stateGroups: [
      {
        type: 'state_machine',
        label: 'State machines',
        kind: 'graph',
        stage: 'transform',
        scopes: ['machine'],
        available: true,
        reason: null,
        diagrams: [card(declaredMachine(), 4), card(inferredMachine(), 4)],
      },
    ],
  };
}
