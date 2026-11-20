// State machine builder and diagrams:list / diagrams:get (STAPI-004, epic 20
// FR-138): one state machine card per metric_state_machine row (with the
// inferred flag and transition count), and the machine's states and
// transitions as an Epic 17 graph model. Seeded with stateMachineSeed.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listDiagrams, getDiagram, emptyDiagramList, unavailableDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { STATE_DIAGRAM_TYPES } from '../../../../src/shared/diagrams/stateMachineModel.js';
import { makeTempDb, COMMIT_A } from '../queries/seedInsightDb.js';
import { seedStateMachines, ORDER_FILE, DOOR_FILE, SERVICE_FILE, ENUM_FILE, ORDER_SCOPE, INFERRED_SCOPE } from './stateMachineSeed.js';

describe('state machines in diagrams:list', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedStateMachines(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  it('documents its type', () => {
    expect(STATE_DIAGRAM_TYPES).toEqual(['state_machine']);
  });

  it('lists one card per metric_state_machine row with the inferred flag and transition count', () => {
    const list = listDiagrams(ctx.db, COMMIT_A);
    expect(list.stateGroups).toHaveLength(1);
    const g = list.stateGroups[0];
    expect(g).toMatchObject({ type: 'state_machine', label: 'State machines', kind: 'graph', stage: 'transform', scopes: ['machine'], available: true, reason: null });
    expect(g.diagrams).toEqual([
      {
        type: 'state_machine',
        scope: { kind: 'machine', path: ORDER_FILE, name: 'order', line: 3 },
        title: 'order state machine',
        source: ORDER_FILE,
        machineId: 1,
        machineKind: 'xstate',
        inferred: false,
        counts: { states: 4, transitions: 2 },
      },
      {
        type: 'state_machine',
        scope: { kind: 'machine', path: DOOR_FILE, name: 'door', line: 5 },
        title: 'door state machine',
        source: DOOR_FILE,
        machineId: 2,
        machineKind: 'transitions',
        inferred: false,
        counts: { states: 2, transitions: 3 },
      },
      {
        type: 'state_machine',
        scope: { kind: 'machine', path: SERVICE_FILE, name: 'OrderStatus.status', line: 12 },
        title: 'OrderStatus.status state machine',
        source: SERVICE_FILE,
        machineId: 4,
        machineKind: 'status',
        inferred: true,
        counts: { states: 3, transitions: 3 },
      },
    ]);
    // The Epic 17 groups are unchanged.
    expect(list.groups.map((x) => x.type)).not.toContain('state_machine');
  });

  it('is unavailable with a reason until Transform has finished', () => {
    const other = makeTempDb();
    try {
      seedStateMachines(other.db, { transform: 'running' });
      const g = listDiagrams(other.db, COMMIT_A).stateGroups[0];
      expect(g).toMatchObject({ type: 'state_machine', available: false, reason: 'Waiting for Transform structure & history', diagrams: [] });
    } finally {
      other.cleanup();
    }
  });

  it('has an unavailable state group and model without a database', () => {
    expect(emptyDiagramList(null).stateGroups).toEqual([
      { type: 'state_machine', label: 'State machines', kind: 'graph', stage: 'transform', scopes: ['machine'], available: false, reason: 'No analysed repository is open', diagrams: [] },
    ]);
    expect(unavailableDiagram(null, 'state_machine', ORDER_SCOPE)).toMatchObject({ type: 'state_machine', kind: 'graph', available: false });
  });

  it('is identical whatever the row order', () => {
    const other = makeTempDb();
    try {
      seedStateMachines(other.db, { shuffle: true });
      expect(JSON.stringify(listDiagrams(other.db, COMMIT_A).stateGroups)).toBe(JSON.stringify(listDiagrams(ctx.db, COMMIT_A).stateGroups));
      expect(JSON.stringify(getDiagram(other.db, COMMIT_A, 'state_machine', ORDER_SCOPE))).toBe(JSON.stringify(getDiagram(ctx.db, COMMIT_A, 'state_machine', ORDER_SCOPE)));
    } finally {
      other.cleanup();
    }
  });
});

describe('state machine model (diagrams:get)', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedStateMachines(ctx.db);
  });
  afterEach(() => ctx.cleanup());

  const get = (scope = ORDER_SCOPE, options) => getDiagram(ctx.db, COMMIT_A, 'state_machine', scope, options);

  it('is an Epic 17 graph model with the start dot, the states and the transitions', () => {
    const d = get();
    expect(d).toMatchObject({ type: 'state_machine', kind: 'graph', available: true, reason: null, inferred: false, title: 'order state machine', source: ORDER_FILE });
    expect(d.scope).toEqual(ORDER_SCOPE);
    expect(d.nodes.map((n) => n.id)).toEqual(['start', 'state:pending', 'state:paid', 'state:shipped', 'state:archived']);
    expect(d.edges.map((e) => [e.id, e.from, e.to, e.label])).toEqual([
      ['initial', 'start', 'state:pending', null],
      ['transition:2', 'state:paid', 'state:shipped', 'SHIP'],
      ['transition:1', 'state:pending', 'state:paid', 'PAY'],
    ]);
    expect(d.machine).toMatchObject({ machineId: 1, kind: 'xstate', initialState: 'pending', isolatedStates: ['archived'] });
  });

  it('keeps each transition line as its source', () => {
    expect(get().edges.find((e) => e.id === 'transition:1').source).toEqual({ path: ORDER_FILE, line: 7 });
  });

  it('flags the isolated state', () => {
    const archived = get().nodes.find((n) => n.id === 'state:archived');
    expect(archived.attrs.flag).toBe('isolated');
    expect(get().completeness.notes.find((n) => n.key === 'isolated')).toMatchObject({ count: 1 });
  });

  it('notes a declared machine whose initial state is not declared, and draws no start dot', () => {
    const d = get({ kind: 'machine', path: DOOR_FILE, name: 'door' });
    expect(d.nodes.map((n) => n.id)).toEqual(['state:open', 'state:closed', 'any']);
    expect(d.edges.find((e) => e.id === 'transition:3')).toMatchObject({ from: 'any', to: 'state:closed', label: 'reset' });
    expect(d.completeness.notes.map((n) => n.key)).toContain('no_initial');
  });

  it('marks an inferred machine and says how many assignments it comes from', () => {
    const d = get(INFERRED_SCOPE);
    expect(d.inferred).toBe(true);
    expect(d.completeness.notes[0]).toEqual({ key: 'inferred', count: 3, label: 'inferred from 3 assignments' });
    expect(d.nodes.find((n) => n.id === 'state:NEW').source).toEqual({ path: ENUM_FILE, line: 1 });
    expect(d.edges.find((e) => e.id === 'transition:1')).toMatchObject({ label: 'pay', source: { path: SERVICE_FILE, line: 12 }, attrs: { inferred: true, labelKind: 'function' } });
  });

  it('needs a machine scope that names a machine of the commit', () => {
    expect(() => getDiagram(ctx.db, COMMIT_A, 'state_machine')).toThrow(TypeError);
    expect(() => get({ kind: 'file', path: ORDER_FILE })).toThrow(TypeError);
    expect(() => get({ kind: 'machine', path: ORDER_FILE })).toThrow(TypeError);
    const missing = get({ kind: 'machine', path: ORDER_FILE, name: 'nope' });
    expect(missing).toMatchObject({ available: false, nodes: [] });
    expect(missing.reason).toMatch(/not found/i);
  });

  it('does not show a machine in a file outside the analysed tree', () => {
    expect(get({ kind: 'machine', path: 'src/gone/gone.ts', name: 'gone' }).available).toBe(false);
  });

  it('is unavailable with the reason until Transform has finished', () => {
    const other = makeTempDb();
    try {
      seedStateMachines(other.db, { transform: 'running' });
      const d = getDiagram(other.db, COMMIT_A, 'state_machine', ORDER_SCOPE);
      expect(d).toMatchObject({ type: 'state_machine', kind: 'graph', available: false, reason: 'Waiting for Transform structure & history', nodes: [] });
    } finally {
      other.cleanup();
    }
  });

  it('is served by the diagrams:list and diagrams:get IPC handlers', () => {
    const h = createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
    expect(h.list().stateGroups[0].diagrams).toHaveLength(3);
    expect(h.get('state_machine', ORDER_SCOPE).nodes[0].id).toBe('start');
    expect(() => h.get('state_machine', { kind: 'repo' })).toThrow(TypeError);
    const none = createDiagramHandlers({ query: () => null, headSha: () => null });
    expect(none.list().stateGroups[0].available).toBe(false);
    expect(none.get('state_machine', ORDER_SCOPE).available).toBe(false);
  });
});
