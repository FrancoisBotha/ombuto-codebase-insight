// CDIAG-009 (epic 17 FR-113, NFR-031): the Epic 06 elkjs layout worker,
// src/renderer/workers/moduleLayout.worker.js, is generalised so box and graph
// diagrams lay out off the UI thread too. layoutDiagram posts { id, diagram }
// to the same module worker; the worker answers through handleLayoutRequest,
// which builds the ELK graph from the diagram model and reads the laid-out
// positions and orthogonal connector routes back. The module map's
// { id, graph } request is unchanged (moduleLayout.test.js).
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ELK from 'elkjs/lib/elk.bundled.js';
import {
  layoutDiagram, layoutModuleGraph, handleLayoutRequest, setModuleLayoutRunner, resetLayoutWorker,
} from '../../../src/renderer/lib/moduleLayout.js';
import {
  buildBoxElkGraph, buildGraphElkGraph, layoutDiagramWith, readDiagramLayout, diagramLayoutInput,
} from '../../../src/renderer/lib/diagramLayoutCore.js';
import { BOX_WIDTH, HEADER_HEIGHT, ROW_HEIGHT } from '../../../src/renderer/lib/boxDiagramModel.js';
import { erdModel, classModel, infraModel, moduleGraphModel, gitGraphModel } from '../../fixtures/diagrams/models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const elk = new ELK();

class FakeWorker {
  static instances = [];
  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.posted = [];
    FakeWorker.instances.push(this);
  }
  postMessage(msg) {
    this.posted.push(msg);
    queueMicrotask(async () => this.onmessage?.({ data: await handleLayoutRequest(elk, msg) }));
  }
  terminate() {}
}

afterEach(() => {
  vi.unstubAllGlobals();
  setModuleLayoutRunner(null);
  resetLayoutWorker();
  FakeWorker.instances = [];
});

describe('layoutDiagram (off the UI thread)', () => {
  it('posts the box diagram to the module layout web worker and resolves with positions', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const layout = await layoutDiagram(erdModel());
    expect(FakeWorker.instances).toHaveLength(1);
    const w = FakeWorker.instances[0];
    expect(w.url).toMatch(/moduleLayout\.worker\.js/);
    expect(w.options).toEqual({ type: 'module' });
    expect(w.posted[0].diagram.kind).toBe('box');
    expect(w.posted[0].graph).toBeUndefined();
    expect(Object.keys(layout.boxes).sort()).toEqual(['table:audit', 'table:orders', 'table:users']);
  });

  it('lays out graph diagrams in the same worker', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const layout = await layoutDiagram(moduleGraphModel());
    expect(FakeWorker.instances[0].posted[0].diagram.kind).toBe('graph');
    expect(Object.keys(layout.nodes).sort()).toEqual(['module:src/a', 'module:src/b', 'module:src/c']);
    expect(layout.edges['imports:module:src/b->module:src/c'].points.length).toBeGreaterThanOrEqual(2);
  });

  it('shares one worker between the module map and diagrams', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    await layoutModuleGraph({ id: 'root', children: [{ id: 'a', width: 10, height: 10 }], edges: [] });
    await layoutDiagram(classModel());
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0].posted.map((m) => Object.keys(m).sort().join(','))).toEqual(['graph,id', 'diagram,id']);
  });

  it('sends only plain layout input, not every field of the model', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    await layoutDiagram(erdModel());
    const sent = FakeWorker.instances[0].posted[0].diagram;
    expect(sent).toEqual(diagramLayoutInput(erdModel()));
    expect(JSON.stringify(sent)).not.toMatch(/db\/002_orders\.sql/);
  });

  it('uses the in-process runner seam when tests set one', async () => {
    vi.stubGlobal('Worker', undefined);
    setModuleLayoutRunner((g) => elk.layout(g));
    const layout = await layoutDiagram(infraModel());
    expect(Object.keys(layout.boxes)).toHaveLength(3);
  });

  it('rejects the git graph, which has its own lane layout', async () => {
    setModuleLayoutRunner((g) => elk.layout(g));
    await expect(layoutDiagram(gitGraphModel())).rejects.toThrow(/git/i);
  });
});

describe('box ELK graph', () => {
  it('sizes each box 230px wide with a 30px header and 24px rows', () => {
    const g = buildBoxElkGraph(diagramLayoutInput(erdModel()));
    const sizes = g.children.map((c) => [c.width, c.height]);
    expect(BOX_WIDTH).toBe(230);
    expect(HEADER_HEIGHT).toBe(30);
    expect(ROW_HEIGHT).toBe(24);
    expect(sizes).toEqual([[230, 30 + 4 * 24], [230, 30 + 2 * 24], [230, 30]]);
  });

  it('routes connectors orthogonally', () => {
    const g = buildBoxElkGraph(diagramLayoutInput(classModel()));
    expect(g.layoutOptions['elk.edgeRouting']).toBe('ORTHOGONAL');
  });

  it('anchors row-to-row connectors on ports at the row centre', () => {
    const g = buildBoxElkGraph(diagramLayoutInput(erdModel()));
    const orders = g.children[0];
    expect(orders.layoutOptions['elk.portConstraints']).toBe('FIXED_POS');
    const out = orders.ports.find((p) => p.layoutOptions['elk.port.side'] === 'EAST');
    expect(out.y).toBe(30 + 1 * 24 + 12); // user_id is row 1
    const users = g.children[1];
    const inn = users.ports.find((p) => p.layoutOptions['elk.port.side'] === 'WEST');
    expect(inn.y).toBe(30 + 0 * 24 + 12); // id is row 0
  });

  it('uses generated ELK ids so repo-derived ids never reach elkjs', () => {
    const g = buildBoxElkGraph(diagramLayoutInput(erdModel()));
    const ids = [...g.children.map((c) => c.id), ...g.edges.map((e) => e.id)];
    for (const id of ids) expect(id).toMatch(/^[a-z]\d+([a-z]\d+[a-z]?)?$/);
  });
});

describe('layoutDiagramWith (worker side)', () => {
  it('returns box frames and connector points that start on the source box', async () => {
    const layout = await layoutDiagramWith(elk, diagramLayoutInput(erdModel()));
    expect(layout.kind).toBe('box');
    expect(layout.width).toBeGreaterThan(230);
    const orders = layout.boxes['table:orders'];
    expect(orders).toMatchObject({ width: 230, height: 126 });
    const fk = layout.edges['rel:1'];
    expect(fk.points.length).toBeGreaterThanOrEqual(2);
    expect(fk.points[0].y).toBe(orders.y + 30 + 24 + 12);
    // orthogonal: each segment is horizontal or vertical
    for (let i = 1; i < fk.points.length; i += 1) {
      const a = fk.points[i - 1];
      const b = fk.points[i];
      expect(a.x === b.x || a.y === b.y).toBe(true);
    }
  });

  it('lays out self references (orders → orders)', async () => {
    const layout = await layoutDiagramWith(elk, diagramLayoutInput(erdModel()));
    expect(layout.edges['rel:2'].points.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back to box-to-box connectors when port layout fails', async () => {
    let calls = 0;
    const flaky = { layout: (g) => { calls += 1; return calls === 1 ? Promise.reject(new Error('ports')) : elk.layout(g); } };
    const layout = await layoutDiagramWith(flaky, diagramLayoutInput(erdModel()));
    expect(calls).toBe(2);
    expect(layout.edges['rel:1'].points.length).toBeGreaterThanOrEqual(2);
  });

  it('graph diagrams get node frames sized for their labels', async () => {
    const g = buildGraphElkGraph(diagramLayoutInput(moduleGraphModel()));
    expect(g.children).toHaveLength(3);
    const layout = readDiagramLayout(diagramLayoutInput(moduleGraphModel()), await elk.layout(g));
    expect(layout.kind).toBe('graph');
    expect(layout.nodes['module:src/a'].width).toBeGreaterThan(0);
  });

  it('handleLayoutRequest answers diagram requests and still answers ELK graph requests', async () => {
    const reply = await handleLayoutRequest(elk, { id: 3, diagram: diagramLayoutInput(classModel()) });
    expect(reply.id).toBe(3);
    expect(Object.keys(reply.layout.boxes)).toHaveLength(5);
    const plain = await handleLayoutRequest(elk, { id: 4, graph: { id: 'root', children: [{ id: 'a', width: 5, height: 5 }], edges: [] } });
    expect(plain.layout.children[0].x).toBeTypeOf('number');
  });

  it('the worker script still lays out through handleLayoutRequest', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/renderer/workers/moduleLayout.worker.js'), 'utf8');
    expect(src).toMatch(/handleLayoutRequest/);
    expect(src).toMatch(/diagram/i);
  });

  it('lays out 150 boxes within 2 seconds (NFR-031)', async () => {
    const base = classModel();
    const boxes = Array.from({ length: 150 }, (_, i) => ({ ...base.boxes[i % 5], id: `b${i}`, rows: base.boxes[i % 5].rows.map((r) => ({ ...r, id: `b${i}.${r.id}` })) }));
    const edges = Array.from({ length: 149 }, (_, i) => ({ id: `e${i}`, from: `b${i + 1}`, to: `b${Math.floor(i / 3)}`, kind: 'association', fromRow: null, toRow: null }));
    const t0 = performance.now();
    const layout = await layoutDiagramWith(elk, diagramLayoutInput({ ...base, boxes, edges }));
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(Object.keys(layout.boxes)).toHaveLength(150);
  });
});
