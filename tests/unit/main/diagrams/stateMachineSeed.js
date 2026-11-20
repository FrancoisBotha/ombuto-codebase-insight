// Test helper (not a test) for the state machine builder (STAPI-004, FR-138):
// seeds an analysed commit with the metric_state_machine and
// metric_state_transition rows Transform leaves (STAPI-003): a declared
// XState machine, a declared Python `transitions` machine whose initial state
// is not a literal, and an inferred machine; plus a machine in a file that is
// not in the analysed tree (never shown).
import { seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

export const ORDER_FILE = 'src/orders/orderMachine.ts';
export const DOOR_FILE = 'src/door/door.py';
export const SERVICE_FILE = 'src/orders/OrderService.java';
export const ENUM_FILE = 'src/orders/OrderStatus.java';
export const GONE_FILE = 'src/gone/gone.ts';

// machine_id, inferred, kind, name, enum, field, initial, states, isolated, state_source, states_path, states_line, assignments, path, line
const MACHINES = [
  [1, 0, 'xstate', 'order', null, null, 'pending', ['pending', 'paid', 'shipped', 'archived'], ['archived'], 'declared', null, null, null, ORDER_FILE, 3],
  [2, 0, 'transitions', 'door', null, null, null, ['open', 'closed'], [], 'declared', null, null, null, DOOR_FILE, 5],
  [3, 0, 'xstate', 'gone', null, null, 'a', ['a', 'b'], [], 'declared', null, null, null, GONE_FILE, 1],
  [4, 1, 'status', 'OrderStatus.status', 'OrderStatus', 'status', null, ['NEW', 'PAID', 'SHIPPED'], [], 'enum', ENUM_FILE, 1, 3, SERVICE_FILE, 12],
];

// machine_id, transition_id, source, target, label, label_kind, path, line
const TRANSITIONS = [
  [1, 1, 'pending', 'paid', 'PAY', 'event', ORDER_FILE, 7],
  [1, 2, 'paid', 'shipped', 'SHIP', 'event', ORDER_FILE, 11],
  [2, 1, 'closed', 'open', 'open', 'event', DOOR_FILE, 8],
  [2, 2, 'open', 'closed', 'close', 'event', DOOR_FILE, 9],
  [2, 3, '*', 'closed', 'reset', 'event', DOOR_FILE, 10],
  [3, 1, 'a', 'b', 'GO', 'event', GONE_FILE, 2],
  [4, 1, 'NEW', 'PAID', 'pay', 'function', SERVICE_FILE, 12],
  [4, 2, 'PAID', 'SHIPPED', 'ship', 'function', SERVICE_FILE, 20],
  [4, 3, 'NEW', 'SHIPPED', null, 'function', SERVICE_FILE, 30],
];

/**
 * Seeds COMMIT_A. `transform` is the Transform stage status ('done' unlocks
 * state machines). `shuffle` inserts the rows in reverse order.
 */
export function seedStateMachines(db, { commitSha = COMMIT_A, transform = 'done', shuffle = false } = {}) {
  const files = [ORDER_FILE, DOOR_FILE, SERVICE_FILE, ENUM_FILE].map((path) => ({ path, content: 'x\n' }));
  seedCommit(db, { commitSha, files, stages: { transform: { status: transform } } });
  const machine = db.prepare(`
    INSERT INTO metric_state_machine (commit_sha, machine_id, inferred, kind, name, enum_name, field_name, initial_state, states,
      isolated_states, state_source, states_path, states_line, assignment_count, path, line)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const transition = db.prepare(`
    INSERT INTO metric_state_transition (commit_sha, machine_id, transition_id, inferred, source_state, target_state, label, label_kind, path, line)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const order = (rows) => (shuffle ? [...rows].reverse() : rows);
  for (const [id, inf, kind, name, en, field, initial, states, isolated, src, sp, sl, count, path, line] of order(MACHINES)) {
    machine.run(commitSha, id, inf, kind, name, en, field, initial, JSON.stringify(states), JSON.stringify(isolated), src, sp, sl, count, path, line);
  }
  const inferredIds = new Set(MACHINES.filter((m) => m[1] === 1).map((m) => m[0]));
  for (const [mid, tid, from, to, label, lk, path, line] of order(TRANSITIONS)) {
    transition.run(commitSha, mid, tid, inferredIds.has(mid) ? 1 : 0, from, to, label, lk, path, line);
  }
}

export const ORDER_SCOPE = Object.freeze({ kind: 'machine', path: ORDER_FILE, name: 'order', line: 3 });
export const INFERRED_SCOPE = Object.freeze({ kind: 'machine', path: SERVICE_FILE, name: 'OrderStatus.status', line: 12 });
