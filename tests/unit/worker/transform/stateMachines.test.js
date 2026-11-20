// State machine transform (STAPI-003, epic 20 FR-137, NFR-039): declared
// machines from raw_state_machine / raw_state_transition and inferred machines
// from raw_status_assignment, written per commit to metric_state_machine and
// metric_state_transition.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  MIN_INFERRED_TRANSITIONS,
  enumMembersFromText,
  scanSqlStateValues,
  isolatedStatesOf,
  loadStateMachines,
} from '../../../../src/worker/transform/stateMachines.js';
import { transformCommit } from '../../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const ORDER_TS = [
  'export enum OrderStatus {', // 1
  '  Pending,', // 2
  "  Paid = 'paid',", // 3
  '  Shipped,', // 4
  '  Cancelled,', // 5
  '}', // 6
  '', // 7
  'export function pay(o) {', // 8
  '  if (o.status === OrderStatus.Pending) {', // 9
  '    o.status = OrderStatus.Paid;', // 10
  '  }', // 11
  '}', // 12
  'export function ship(o) {', // 13
  '  if (o.status === OrderStatus.Paid) o.status = OrderStatus.Shipped;', // 14
  '}', // 15
  '',
].join('\n');

const SCHEMA_SQL = [
  'CREATE TABLE tickets (', // 1
  '  id INTEGER PRIMARY KEY,', // 2
  "  status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'archived', 'spam'))", // 3
  ');', // 4
  '',
].join('\n');

const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

function addAssignment(db, path, { enumName = null, field = 'status', guard, assigned, fn = null, line }) {
  db.prepare(
    `INSERT INTO raw_status_assignment (blob_sha, enum_name, field_name, guard_values, assigned_value, function_name, line)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sha(path), enumName, field, JSON.stringify(guard), assigned, fn, line);
}

function addDeclared(db, path, { kind = 'xstate', name, initial = null, states, line = 1, transitions }) {
  const id = Number(
    db
      .prepare(
        `INSERT INTO raw_state_machine (blob_sha, kind, name, initial_state, state_names, line) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(sha(path), kind, name, initial, JSON.stringify(states), line).lastInsertRowid,
  );
  for (const t of transitions) {
    db.prepare(
      `INSERT INTO raw_state_transition (machine_id, blob_sha, event, source_state, target_state, line) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, sha(path), t.event, t.source, t.target, t.line);
  }
}

const machinesOf = (db) => db.prepare('SELECT * FROM metric_state_machine WHERE commit_sha = ? ORDER BY machine_id').all(COMMIT_A);
const transitionsOf = (db, machineId) =>
  db
    .prepare(
      `SELECT source_state, target_state, label, label_kind, inferred, path, line FROM metric_state_transition
       WHERE commit_sha = ? AND machine_id = ? ORDER BY transition_id`,
    )
    .all(COMMIT_A, machineId);

describe('state machine helpers', () => {
  it('documents a threshold of two transitions (NFR-039)', () => {
    expect(MIN_INFERRED_TRANSITIONS).toBe(2);
  });

  it('reads enum members from the declaration text of TS, Java, C# and Python enums', () => {
    expect(enumMembersFromText(ORDER_TS, 1, 6)).toEqual(['Pending', 'Paid', 'Shipped', 'Cancelled']);
    const java = ['public enum State {', '  NEW("n"), ACTIVE, // comment', '  DONE;', '  State() {}', '  void x() {}', '}'].join('\n');
    expect(enumMembersFromText(java, 1, 6)).toEqual(['NEW', 'ACTIVE', 'DONE']);
    const cs = ['enum Phase', '{', '    Draft = 0,', '    [Obsolete] Live = 1,', '    Closed', '}'].join('\n');
    expect(enumMembersFromText(cs, 1, 6)).toEqual(['Draft', 'Live', 'Closed']);
    const py = ['class Color(Enum):', '    RED = "red"', '    GREEN = auto()', '', '    def label(self):', '        x = 1'].join('\n');
    expect(enumMembersFromText(py, 1, 6)).toEqual(['RED', 'GREEN']);
  });

  it('finds CHECK values, Postgres enum types and MySQL ENUM columns in SQL text', () => {
    const found = scanSqlStateValues(
      [
        "CREATE TYPE order_status AS ENUM ('pending', 'paid');",
        'CREATE TABLE t (',
        "  state VARCHAR(10) CHECK (state = 'a' OR state = 'b'),",
        "  kind ENUM('x','y') NOT NULL,",
        "  CONSTRAINT ck CHECK (\"phase\" IN ('p1', 'p2'))",
        ');',
      ].join('\n'),
    );
    expect(found).toEqual([
      { typeName: 'order_status', column: null, values: ['pending', 'paid'], line: 1 },
      { typeName: null, column: 'state', values: ['a', 'b'], line: 3 },
      { typeName: null, column: 'kind', values: ['x', 'y'], line: 4 },
      { typeName: null, column: 'phase', values: ['p1', 'p2'], line: 5 },
    ]);
  });

  it('flags states with no incoming and no outgoing transitions', () => {
    expect(
      isolatedStatesOf(
        ['a', 'b', 'c', 'd'],
        [
          { source: 'a', target: 'b' },
          { source: 'b', target: null },
        ],
      ),
    ).toEqual(['c', 'd']);
  });
});

describe('state machine transform', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  it('writes a declared machine per commit with inferred = 0', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/traffic.ts', content: 'x\n' }] });
    addDeclared(db, 'src/traffic.ts', {
      name: 'traffic',
      initial: 'green',
      states: ['green', 'yellow', 'red', 'broken'],
      line: 3,
      transitions: [
        { event: 'TIMER', source: 'green', target: 'yellow', line: 5 },
        { event: 'TIMER', source: 'yellow', target: 'red', line: 8 },
        { event: 'TIMER', source: 'red', target: 'green', line: 11 },
      ],
    });
    transformCommit({ db, commitSha: COMMIT_A });

    const [m, ...rest] = machinesOf(db);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({
      inferred: 0,
      kind: 'xstate',
      name: 'traffic',
      enum_name: null,
      field_name: null,
      initial_state: 'green',
      state_source: 'declared',
      assignment_count: null,
      path: 'src/traffic.ts',
      line: 3,
    });
    expect(JSON.parse(m.states)).toEqual(['green', 'yellow', 'red', 'broken']);
    expect(JSON.parse(m.isolated_states)).toEqual(['broken']);
    expect(transitionsOf(db, m.machine_id)).toEqual([
      { source_state: 'green', target_state: 'yellow', label: 'TIMER', label_kind: 'event', inferred: 0, path: 'src/traffic.ts', line: 5 },
      { source_state: 'yellow', target_state: 'red', label: 'TIMER', label_kind: 'event', inferred: 0, path: 'src/traffic.ts', line: 8 },
      { source_state: 'red', target_state: 'green', label: 'TIMER', label_kind: 'event', inferred: 0, path: 'src/traffic.ts', line: 11 },
    ]);
  });

  it('infers a machine whose states come from the enum members (raw_symbol)', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/order.ts', content: ORDER_TS }] });
    seedSymbol(db, { blobSha: sha('src/order.ts'), kind: 'enum', name: 'OrderStatus', startLine: 1, endLine: 6 });
    addAssignment(db, 'src/order.ts', { enumName: 'OrderStatus', guard: ['Pending'], assigned: 'Paid', fn: 'pay', line: 10 });
    addAssignment(db, 'src/order.ts', { enumName: 'OrderStatus', guard: ['Paid'], assigned: 'Shipped', fn: 'ship', line: 14 });
    transformCommit({ db, commitSha: COMMIT_A });

    const [m, ...rest] = machinesOf(db);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({
      inferred: 1,
      kind: 'status',
      name: 'OrderStatus.status',
      enum_name: 'OrderStatus',
      field_name: 'status',
      initial_state: null,
      state_source: 'enum',
      states_path: 'src/order.ts',
      states_line: 1,
      assignment_count: 2,
      path: 'src/order.ts',
      line: 10,
    });
    expect(JSON.parse(m.states)).toEqual(['Pending', 'Paid', 'Shipped', 'Cancelled']);
    expect(JSON.parse(m.isolated_states)).toEqual(['Cancelled']);
    expect(transitionsOf(db, m.machine_id)).toEqual([
      { source_state: 'Pending', target_state: 'Paid', label: 'pay', label_kind: 'function', inferred: 1, path: 'src/order.ts', line: 10 },
      { source_state: 'Paid', target_state: 'Shipped', label: 'ship', label_kind: 'function', inferred: 1, path: 'src/order.ts', line: 14 },
    ]);
  });

  it('infers a machine whose states come from SQL CHECK values', () => {
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'db/schema.sql', content: SCHEMA_SQL },
        { path: 'app/tickets.py', content: 'x\n' },
      ],
    });
    addAssignment(db, 'app/tickets.py', { guard: ['open'], assigned: 'closed', fn: 'close', line: 4 });
    addAssignment(db, 'app/tickets.py', { guard: ['closed'], assigned: 'archived', fn: 'archive', line: 9 });
    transformCommit({ db, commitSha: COMMIT_A });

    const [m, ...rest] = machinesOf(db);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({
      inferred: 1,
      kind: 'status',
      name: 'status',
      enum_name: null,
      field_name: 'status',
      state_source: 'sql',
      states_path: 'db/schema.sql',
      states_line: 3,
      assignment_count: 2,
      path: 'app/tickets.py',
      line: 4,
    });
    expect(JSON.parse(m.states)).toEqual(['open', 'closed', 'archived', 'spam']);
    expect(JSON.parse(m.isolated_states)).toEqual(['spam']);
    expect(transitionsOf(db, m.machine_id).map((x) => [x.source_state, x.target_state, x.label, x.inferred])).toEqual([
      ['open', 'closed', 'close', 1],
      ['closed', 'archived', 'archive', 1],
    ]);
  });

  it('falls back to the observed values when no enum or SQL values are found', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/Job.java', content: 'x\n' }] });
    addAssignment(db, 'src/Job.java', { enumName: 'Phase', field: 'phase', guard: ['NEW', 'RETRY'], assigned: 'RUNNING', fn: 'start', line: 5 });
    addAssignment(db, 'src/Job.java', { enumName: 'Phase', field: 'phase', guard: ['RUNNING'], assigned: 'DONE', fn: null, line: 9 });
    const { machines } = loadStateMachines(db, { commitSha: COMMIT_A });
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ inferred: true, stateSource: 'observed', statesPath: null, statesLine: null });
    expect(machines[0].states).toEqual(['NEW', 'RETRY', 'RUNNING', 'DONE']);
    expect(machines[0].transitions.map((x) => [x.source, x.target, x.label])).toEqual([
      ['NEW', 'RUNNING', 'start'],
      ['RETRY', 'RUNNING', 'start'],
      ['RUNNING', 'DONE', null],
    ]);
  });

  it('writes no machine for a single assignment, even with several guard values (NFR-039)', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/order.ts', content: ORDER_TS }] });
    seedSymbol(db, { blobSha: sha('src/order.ts'), kind: 'enum', name: 'OrderStatus', startLine: 1, endLine: 6 });
    addAssignment(db, 'src/order.ts', { enumName: 'OrderStatus', guard: ['Pending', 'Paid'], assigned: 'Cancelled', fn: 'cancel', line: 10 });
    transformCommit({ db, commitSha: COMMIT_A });
    expect(machinesOf(db)).toEqual([]);
    expect(db.prepare('SELECT count(*) FROM metric_state_transition').pluck().get()).toBe(0);
  });

  it('groups by enum and field, so assignments to different fields do not add up', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.ts', content: 'x\n' }] });
    addAssignment(db, 'src/a.ts', { enumName: 'S', field: 'status', guard: ['A'], assigned: 'B', line: 1 });
    addAssignment(db, 'src/a.ts', { enumName: 'S', field: 'previous', guard: ['B'], assigned: 'C', line: 2 });
    addAssignment(db, 'src/a.ts', { enumName: 'T', field: 'status', guard: ['B'], assigned: 'C', line: 3 });
    expect(loadStateMachines(db, { commitSha: COMMIT_A }).machines).toEqual([]);
  });

  it('replaces the commit rows on a re-run', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/order.ts', content: ORDER_TS }] });
    seedSymbol(db, { blobSha: sha('src/order.ts'), kind: 'enum', name: 'OrderStatus', startLine: 1, endLine: 6 });
    addAssignment(db, 'src/order.ts', { enumName: 'OrderStatus', guard: ['Pending'], assigned: 'Paid', fn: 'pay', line: 10 });
    addAssignment(db, 'src/order.ts', { enumName: 'OrderStatus', guard: ['Paid'], assigned: 'Shipped', fn: 'ship', line: 14 });
    transformCommit({ db, commitSha: COMMIT_A });
    transformCommit({ db, commitSha: COMMIT_A });
    expect(machinesOf(db)).toHaveLength(1);
    expect(db.prepare('SELECT count(*) FROM metric_state_transition').pluck().get()).toBe(2);
  });
});
