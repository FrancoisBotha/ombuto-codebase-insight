// Inferred state machine precision (QFP-005, epic 51 FR-253). An inferred
// machine whose states are only the observed values (state_source observed)
// is written only when the assigned target is a member access or its name
// looks like a status (STATUS_NAME_PATTERN), it has at least
// MIN_INFERRED_STATES distinct states, and no state is a single character.
// Machines backed by an enum or SQL keep the earlier rules.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  MIN_INFERRED_STATES,
  STATUS_NAME_PATTERN,
  buildStateMachines,
  loadStateMachines,
} from '../../../../src/worker/transform/stateMachines.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'java'] });
});

const parse = (language, text) => {
  const r = parseSource({ language, text, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r.statusAssignments;
};

/** parseSource assignments as buildStateMachines input for one file. */
const asInput = (path, list) =>
  list.map((a) => ({
    path,
    enumName: a.enumName,
    fieldName: a.field,
    memberAccess: a.memberAccess,
    guardValues: a.guardValues,
    assignedValue: a.assignedValue,
    functionName: a.functionName,
    line: a.line,
  }));

/** One assignment row for buildStateMachines. */
const row = (fieldName, guard, assigned, line, { memberAccess = false, enumName = null, path = 'src/a.ts' } = {}) => ({
  path,
  enumName,
  fieldName,
  memberAccess,
  guardValues: guard,
  assignedValue: assigned,
  functionName: null,
  line,
});

describe('STATUS_NAME_PATTERN', () => {
  it('matches status-like words as a whole name, case-insensitively', () => {
    for (const name of ['status', 'state', 'phase', 'stage', 'step', 'mode', 'lifecycle', 'Status', 'STATE', 'Lifecycle']) {
      expect(STATUS_NAME_PATTERN.test(name), name).toBe(true);
    }
  });

  it('matches them as a camel-case or snake-case part', () => {
    for (const name of ['orderStatus', 'current_state', 'buildPhase', 'STAGE_NAME', 'stepIndex', 'viewMode', 'order_lifecycle', 'OrderState']) {
      expect(STATUS_NAME_PATTERN.test(name), name).toBe(true);
    }
  });

  it('does not match cmd, type, kind or words that only contain a status word', () => {
    for (const name of ['cmd', 'type', 'kind', 'statement', 'stepper', 'modeled', 'estate', 'restage', 'c']) {
      expect(STATUS_NAME_PATTERN.test(name), name).toBe(false);
    }
  });
});

describe('inferred machine thresholds (buildStateMachines)', () => {
  it('documents a minimum of three distinct states', () => {
    expect(MIN_INFERRED_STATES).toBe(3);
  });

  it('writes an observed machine for a status-like bare name with three multi-character states', () => {
    const { machines } = buildStateMachines({
      assignments: [row('orderStatus', ['draft'], 'sent', 1), row('orderStatus', ['sent'], 'paid', 2)],
    });
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ stateSource: 'observed', states: ['draft', 'sent', 'paid'] });
  });

  it('writes an observed machine for a member access whatever its name', () => {
    const { machines } = buildStateMachines({
      assignments: [row('cmd', ['draft'], 'sent', 1, { memberAccess: true }), row('cmd', ['sent'], 'paid', 2, { memberAccess: true })],
    });
    expect(machines).toHaveLength(1);
  });

  it('drops an observed machine for a bare name that does not look like a status', () => {
    const { machines, stats } = buildStateMachines({
      assignments: [row('cmd', ['draft'], 'sent', 1), row('cmd', ['sent'], 'paid', 2)],
    });
    expect(machines).toEqual([]);
    expect(stats.inferred).toBe(0);
  });

  it('drops an observed machine with fewer than three distinct states', () => {
    const { machines } = buildStateMachines({
      assignments: [row('status', ['open'], 'closed', 1, { memberAccess: true }), row('status', ['closed'], 'open', 2, { memberAccess: true })],
    });
    expect(machines).toEqual([]);
  });

  it('drops an observed machine with a single-character state', () => {
    const { machines } = buildStateMachines({
      assignments: [
        row('status', ['draft'], 'sent', 1, { memberAccess: true }),
        row('status', ['sent'], 'x', 2, { memberAccess: true }),
      ],
    });
    expect(machines).toEqual([]);
  });

  it('keeps the earlier rules for enum-backed machines', () => {
    const { machines } = buildStateMachines({
      assignments: [
        row('cmd', ['A'], 'B', 1, { enumName: 'Cmd' }),
        row('cmd', ['B'], 'A', 2, { enumName: 'Cmd' }),
      ],
      enums: [{ name: 'Cmd', path: 'src/cmd.ts', line: 1, members: ['A', 'B'] }],
    });
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ stateSource: 'enum', states: ['A', 'B'] });
  });

  it('keeps the earlier rules for SQL-backed machines', () => {
    const { machines } = buildStateMachines({
      assignments: [row('flag', ['y'], 'n', 1), row('flag', ['n'], 'y', 2)],
      sqlValues: [{ path: 'db/schema.sql', typeName: null, column: 'flag', values: ['y', 'n'], line: 3 }],
    });
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ stateSource: 'sql', states: ['y', 'n'] });
  });
});

describe('fixtures (parse, then build)', () => {
  it('gives no machine for a local command variable (svgPath.ts shape)', () => {
    const text = 'let cmd = "M"; if (cmd === "M") cmd = "L"; if (cmd === "m") cmd = "l";';
    const { machines } = buildStateMachines({ assignments: asInput('src/svgPath.ts', parse('typescript', text)) });
    expect(machines).toEqual([]);
  });

  it('gives a machine for this.status moving through draft, sent and paid under guards', () => {
    const text = [
      'class Invoice {',
      '  send() {',
      '    if (this.status === "draft") this.status = "sent";',
      '  }',
      '  pay() {',
      '    if (this.status === "sent") this.status = "paid";',
      '  }',
      '}',
    ].join('\n');
    const parsed = parse('typescript', text);
    expect(parsed.every((a) => a.memberAccess === true)).toBe(true);
    const { machines } = buildStateMachines({ assignments: asInput('src/invoice.ts', parsed) });
    expect(machines).toHaveLength(1);
    expect(machines[0]).toMatchObject({ inferred: true, stateSource: 'observed', fieldName: 'status', states: ['draft', 'sent', 'paid'] });
  });

  it('records whether the target is a member access', () => {
    const text = [
      'function f(o, mode) {',
      '  if (o.kind === "a") o.kind = "b";',
      '  if (mode === "a") mode = "b";',
      '}',
    ].join('\n');
    expect(parse('javascript', text).map((a) => [a.field, a.memberAccess])).toEqual([
      ['kind', true],
      ['mode', false],
    ]);
  });

  it('treats a Java setter call as a member access', () => {
    const text = [
      'class Job {',
      '  void run() {',
      '    if (getStatus() == "new") setStatus("running");',
      '  }',
      '}',
    ].join('\n');
    expect(parse('java', text).map((a) => [a.field, a.memberAccess])).toEqual([['status', true]]);
  });
});

describe('member access round trip (raw_status_assignment.member_access)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const add = (path, field, guard, assigned, line, member) =>
    db
      .prepare(
        `INSERT INTO raw_status_assignment (blob_sha, enum_name, field_name, member_access, guard_values, assigned_value, function_name, line)
         VALUES (?, NULL, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(fakeBlobSha(`${COMMIT_A}:${path}`), field, member, JSON.stringify(guard), assigned, line);

  it('reads member_access, so a member access with a plain name still gives a machine', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.ts', content: 'x\n' }] });
    add('src/a.ts', 'cmd', ['draft'], 'sent', 1, 1);
    add('src/a.ts', 'cmd', ['sent'], 'paid', 2, 1);
    add('src/a.ts', 'op', ['draft'], 'sent', 3, 0);
    add('src/a.ts', 'op', ['sent'], 'paid', 4, 0);
    const { machines } = loadStateMachines(db, { commitSha: COMMIT_A });
    expect(machines.map((m) => m.name)).toEqual(['cmd']);
  });
});
