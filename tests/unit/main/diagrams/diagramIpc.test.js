// diagrams:list / diagrams:get handlers (CDIAG-007): argument validation and
// the no-repo / no-database fallbacks main uses, over a seeded insight.db.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDiagramHandlers } from '../../../../src/main/diagrams/diagramIpc.js';
import { DIAGRAM_TYPES } from '../../../../src/shared/diagrams/diagramModel.js';
import { AI_DIAGRAM_KINDS } from '../../../../src/shared/diagrams/aiDiagramContract.js';
import { unavailableAiTypes, AI_DIAGRAM_UNAVAILABLE } from '../../../../src/main/ai/aiDiagramIpc.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

describe('createDiagramHandlers', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
    seedCommit(ctx.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }], stages: { transform: { status: 'done' } } });
    ctx.db
      .prepare(
        `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
         VALUES (?, 'src', 1, 3, 0, 0, NULL, 0, NULL)`,
      )
      .run(COMMIT_A);
  });
  afterEach(() => ctx.cleanup());

  const withRepo = () =>
    createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A });
  const noRepo = () => createDiagramHandlers({ query: () => null, headSha: () => null });

  it('lists and gets diagrams for the open repo at its analysed commit', () => {
    const h = withRepo();
    const list = h.list();
    expect(list.commitSha).toBe(COMMIT_A);
    expect(list.groups.find((g) => g.type === 'module_graph').diagrams).toHaveLength(1);
    const d = h.get('module_graph', { kind: 'repo' }, { limit: 10 });
    expect(d.nodes.map((n) => n.id)).toEqual(['module:src']);
    expect(d.completeness.limit).toBe(10);
  });

  it('rejects bad arguments', () => {
    const h = withRepo();
    expect(() => h.get(42)).toThrow(TypeError);
    expect(() => h.get('nope')).toThrow(TypeError);
    expect(() => h.get('erd', 'repo')).toThrow(TypeError);
    expect(() => h.get('erd', null, 'x')).toThrow(TypeError);
  });

  it('returns every type unavailable, and unavailable models, without a repo or database', () => {
    const h = noRepo();
    const list = h.list();
    expect(list.commitSha).toBeNull();
    expect(list.groups.map((g) => g.type)).toEqual(DIAGRAM_TYPES);
    expect(list.groups.every((g) => g.available === false && typeof g.reason === 'string')).toBe(true);
    const d = h.get('erd');
    expect(d).toMatchObject({ type: 'erd', available: false, boxes: [], nodes: [], edges: [] });
    expect(() => h.get('nope')).toThrow(TypeError);
  });

  it('lists the AI types with their availability and reasons (AIDIAG-005), with or without a repo', () => {
    const noProvider = unavailableAiTypes();
    const h = createDiagramHandlers({ query: (fn) => fn(ctx.db, { headSha: COMMIT_A }), headSha: () => COMMIT_A, aiTypes: () => noProvider });
    const list = h.list();
    expect(list.groups.map((g) => g.type)).toEqual(DIAGRAM_TYPES);
    expect(list.aiGroups.map((g) => g.kind)).toEqual(AI_DIAGRAM_KINDS);
    expect(list.aiGroups.every((g) => g.ai === true && g.available === false && g.reason === AI_DIAGRAM_UNAVAILABLE.no_provider)).toBe(true);

    const none = createDiagramHandlers({ query: () => null, headSha: () => null, aiTypes: () => noProvider }).list();
    expect(none.aiGroups).toHaveLength(AI_DIAGRAM_KINDS.length);

    const throwing = createDiagramHandlers({ query: () => null, headSha: () => null, aiTypes: () => { throw new Error('x'); } }).list();
    expect(throwing.aiGroups).toEqual([]);
  });
});
