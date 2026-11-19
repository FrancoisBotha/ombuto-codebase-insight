// CDIAG-009 (epic 17 FR-112, FR-113): the pure view models behind the
// Diagrams screen. boxDiagramModel turns a box diagram (ERD, class,
// infrastructure) and its elkjs layout into boxes, rows and connectors;
// diagramGalleryModel turns diagrams:list into the gallery and empty state.
import { describe, it, expect } from 'vitest';
import {
  BOX_WIDTH, HEADER_HEIGHT, ROW_HEIGHT, boxHeight, rowKey, buildBoxView, connectorStyle, fitView, completenessNotes, clip,
} from '../../../src/renderer/lib/boxDiagramModel.js';
import {
  galleryGroups, countsText, cardKey, hasAnyDiagram, emptyStateItems, TYPE_NEEDS,
} from '../../../src/renderer/lib/diagramGalleryModel.js';
import { DIAGRAM_TYPES } from '../../../src/shared/diagrams/diagramModel.js';
import { erdModel, classModel, infraModel } from '../../fixtures/diagrams/models.js';

const layoutFor = (model) => {
  const boxes = {};
  model.boxes.forEach((b, i) => {
    boxes[b.id] = { x: 20 + i * 300, y: 20, width: BOX_WIDTH, height: boxHeight(b) };
  });
  const edges = {};
  for (const e of model.edges) edges[e.id] = { points: [{ x: 250, y: 66 }, { x: 280, y: 66 }, { x: 280, y: 42 }, { x: 320, y: 42 }] };
  return { kind: 'box', width: 20 + model.boxes.length * 300, height: 200, boxes, edges };
};

describe('box sizes', () => {
  it('follows the handoff: 230px wide, 30px header, 24px rows', () => {
    expect([BOX_WIDTH, HEADER_HEIGHT, ROW_HEIGHT]).toEqual([230, 30, 24]);
    expect(boxHeight({ rows: [1, 2, 3] })).toBe(30 + 72);
    expect(boxHeight({ rows: [] })).toBe(30);
  });
});

describe('rowKey', () => {
  const col = (flags) => ({ kind: 'column', flags, visibility: null });
  it('marks PK rows amber and FK rows blue', () => {
    expect(rowKey(col(['pk', 'not_null']))).toMatchObject({ text: 'PK', tone: 'pk', fg: 'var(--om-warning)' });
    expect(rowKey(col(['fk']))).toMatchObject({ text: 'FK', tone: 'fk', fg: 'var(--om-blue)' });
    expect(rowKey(col(['unique']))).toMatchObject({ text: 'UQ', tone: 'muted' });
    expect(rowKey(col([]))).toMatchObject({ text: '', tone: 'muted' });
  });
  it('a column that is both PK and FK is shown as PK', () => {
    expect(rowKey(col(['pk', 'fk'])).tone).toBe('pk');
  });
  it('shows UML visibility markers for members', () => {
    const m = (visibility) => rowKey({ kind: 'field', flags: [], visibility }).text;
    expect([m('public'), m('private'), m('protected'), m('package'), m(null)]).toEqual(['+', '-', '#', '~', '']);
  });
  it('labels infrastructure rows by kind', () => {
    expect(rowKey({ kind: 'image', flags: [], visibility: null }).text).toBe('img');
    expect(rowKey({ kind: 'port', flags: [], visibility: null }).text).toBe('port');
    expect(rowKey({ kind: 'env', flags: [], visibility: null }).text).toBe('env');
  });
});

describe('buildBoxView', () => {
  it('places every box at its layout position with rows 24px apart under a 30px header', () => {
    const model = erdModel();
    const v = buildBoxView(model, layoutFor(model));
    expect(v.boxes).toHaveLength(3);
    const orders = v.boxes[0];
    expect(orders).toMatchObject({ id: 'table:orders', label: 'orders', x: 20, y: 20, w: 230, h: 126 });
    expect(orders.rows.map((r) => r.y)).toEqual([50, 74, 98, 122]);
    expect(orders.rows[0]).toMatchObject({ label: 'id', type: 'INTEGER', key: 'PK', keyFg: 'var(--om-warning)' });
    expect(orders.rows[1]).toMatchObject({ key: 'FK', keyFg: 'var(--om-blue)' });
    expect(orders.rows[0].rowFill).toMatch(/warning/);
    expect(orders.rows[1].rowFill).toMatch(/blue/);
  });

  it('draws connectors as orthogonal paths from the layout points with relation markers', () => {
    const model = classModel();
    const v = buildBoxView(model, layoutFor(model));
    const ext = v.connectors.find((c) => c.kind === 'extends');
    expect(ext.d).toBe('M250 66H280V42H320');
    expect(ext.markerEnd).toBe('dg-m-triangle');
    const impl = v.connectors.find((c) => c.kind === 'implements');
    expect(impl.dash).not.toBe('');
    expect(v.connectors.find((c) => c.kind === 'association').markerEnd).toBe('dg-m-arrow');
  });

  it('ERD foreign keys get the many (open) and one (filled) end markers', () => {
    const s = connectorStyle('foreign_key');
    expect(s.markerStart).toBe('dg-m-many');
    expect(s.markerEnd).toBe('dg-m-one');
  });

  it('infrastructure links: depends_on solid, volume dashed', () => {
    expect(connectorStyle('depends_on').dash).toBe('');
    expect(connectorStyle('volume').dash).not.toBe('');
  });

  it('opens the box source for the header and the row source (or the box source) for rows', () => {
    const model = classModel();
    const v = buildBoxView(model, layoutFor(model));
    expect(v.boxes[0].source).toEqual({ path: 'src/models/animal.ts', line: 3 });
    expect(v.boxes[0].rows[0].source).toEqual({ path: 'src/models/animal.ts', line: 3 });
    const withRowSource = { ...model, boxes: [{ ...model.boxes[0], rows: [{ ...model.boxes[0].rows[0], source: { path: 'x.ts', line: 9 } }] }] };
    expect(buildBoxView(withRowSource, layoutFor(withRowSource)).boxes[0].rows[0].source).toEqual({ path: 'x.ts', line: 9 });
  });

  it('shows the stereotype of interfaces, structs and services', () => {
    const v = buildBoxView(infraModel(), layoutFor(infraModel()));
    expect(v.boxes[0].stereotype).toBe('«service»');
  });

  it('skips boxes and connectors the layout has no position for', () => {
    const model = erdModel();
    const v = buildBoxView(model, { kind: 'box', width: 10, height: 10, boxes: {}, edges: {} });
    expect(v.boxes).toEqual([]);
    expect(v.connectors).toEqual([]);
  });

  it('clips long names so they stay inside the box', () => {
    expect(clip('a'.repeat(80), 10)).toBe('aaaaaaaaa…');
    expect(clip('short', 10)).toBe('short');
    expect(clip(null, 10)).toBe('');
  });
});

describe('fitView', () => {
  it('scales the drawing into the viewport and centres it', () => {
    const f = fitView({ width: 2000, height: 1000 }, { width: 1000, height: 500 });
    expect(f.zoom).toBeLessThan(0.5);
    expect(f.x).toBeGreaterThanOrEqual(0);
  });
  it('never zooms in past 1', () => {
    expect(fitView({ width: 100, height: 100 }, { width: 1000, height: 1000 }).zoom).toBe(1);
  });
});

describe('completenessNotes', () => {
  it('lists the model notes: statements not parsed, type references unresolved, showing N of M', () => {
    const m = classModel();
    m.completeness.notes = [
      { key: 'type_refs_unresolved', count: 4, label: '4 type references unresolved' },
      { key: 'truncated', count: 40, label: 'showing 40 of 112' },
    ];
    expect(completenessNotes(m)).toEqual(['4 type references unresolved', 'showing 40 of 112']);
    expect(completenessNotes(erdModel())).toEqual(['2 statements not parsed']);
  });
  it('says the diagram is complete when there are no notes', () => {
    expect(completenessNotes(infraModel())).toEqual(['Complete · 3 boxes, 0 connectors']);
  });
});

// --- gallery ------------------------------------------------------------------------

const group = (type, over = {}) => ({ type, label: type.toUpperCase(), kind: 'box', stage: 'transform', scopes: ['repo'], available: true, reason: null, diagrams: [], ...over });
const LIST = {
  commitSha: 'abc',
  groups: [
    group('erd', { label: 'Database schema (ERD)', diagrams: [{ type: 'erd', scope: { kind: 'repo', path: null }, title: 'Database schema', source: '3 .sql files', counts: { tables: 6, columns: 30, relations: 5, unparsed: 0 } }] }),
    group('class', { label: 'Class diagram', diagrams: [
      { type: 'class', scope: { kind: 'module', path: 'src/a' }, title: 'Classes in src/a', source: 'src/a', counts: { types: 4, edges: 3 } },
      { type: 'class', scope: { kind: 'module', path: 'src/b' }, title: 'Classes in src/b', source: 'src/b', counts: { types: 1, edges: 0 } },
    ] }),
    group('infra', { label: 'Infrastructure' }),
    group('git_graph', { label: 'Git graph', kind: 'git', available: false, reason: 'Waiting for "Extract history" to finish' }),
  ],
};

describe('galleryGroups', () => {
  it('groups the cards by type with type, source, counts and the Computed label', () => {
    const g = galleryGroups(LIST, cardKey('class', { kind: 'module', path: 'src/b' }));
    expect(g.map((x) => x.type)).toEqual(['erd', 'class', 'infra', 'git_graph']);
    const card = g[0].cards[0];
    expect(card).toMatchObject({ title: 'Database schema', typeLabel: 'Database schema (ERD)', source: '3 .sql files', counts: '6 tables · 5 relations', computed: 'Computed', icon: 'mdi-function-variant' });
    expect(g[1].cards.map((c) => c.selected)).toEqual([false, true]);
  });

  it('available types without cards say what they need; unavailable types say why', () => {
    const g = galleryGroups(LIST, null);
    expect(g[2].cards).toEqual([]);
    expect(g[2].note).toBe(TYPE_NEEDS.infra);
    expect(g[3].available).toBe(false);
    expect(g[3].note).toBe('Waiting for "Extract history" to finish');
  });

  it('has no sample AI-assisted or request-flow cards', () => {
    const all = galleryGroups(LIST, null).flatMap((x) => x.cards);
    expect(all.every((c) => c.computed === 'Computed')).toBe(true);
    expect(JSON.stringify(galleryGroups(LIST, null))).not.toMatch(/AI-assisted|Request flow|Sequence/);
  });

  it('copes with a missing list', () => {
    expect(galleryGroups(null, null)).toEqual([]);
  });
});

describe('countsText', () => {
  it('formats the counts of each type', () => {
    expect(countsText('erd', { tables: 1, relations: 0 })).toBe('1 table · 0 relations');
    expect(countsText('class', { types: 4, edges: 3 })).toBe('4 types · 3 relations');
    expect(countsText('infra', { nodes: 5, edges: 4 })).toBe('5 objects · 4 links');
    expect(countsText('module_graph', { modules: 12, edges: 30, cycles: 1 })).toBe('12 modules · 30 edges · 1 cycle');
    expect(countsText('package_tree', { packages: 120, direct: 14, dev: 3 })).toBe('120 packages · 14 direct');
    expect(countsText('git_graph', { commits: 200, total: 900 })).toBe('200 of 900 commits');
    expect(countsText('erd', null)).toBe('');
  });
});

describe('empty state', () => {
  it('knows when there are no diagrams at all', () => {
    expect(hasAnyDiagram(LIST)).toBe(true);
    expect(hasAnyDiagram({ groups: [group('erd'), group('infra')] })).toBe(false);
    expect(hasAnyDiagram(null)).toBe(false);
  });

  it('explains what each diagram type needs, with the reason for unavailable ones', () => {
    const items = emptyStateItems({ groups: [group('erd', { label: 'Database schema (ERD)' }), group('git_graph', { label: 'Git graph', available: false, reason: 'Run an analysis first' })] });
    expect(items).toEqual([
      { type: 'erd', label: 'Database schema (ERD)', needs: TYPE_NEEDS.erd, reason: null },
      { type: 'git_graph', label: 'Git graph', needs: TYPE_NEEDS.git_graph, reason: 'Run an analysis first' },
    ]);
  });

  it('has a "needs" text for every computed type', () => {
    for (const t of DIAGRAM_TYPES) expect(TYPE_NEEDS[t]).toMatch(/\w/);
  });
});
