// CDIAG-010 (epic 17 FR-114, NFR-032): the graph renderer's view model.
// buildGraphView turns a graph diagram (module graph, import neighbourhood,
// co-change, package tree) and its elkjs layout into nodes and edges to draw:
// cycles highlighted, the focus file and hop distance, co-change edges
// weighted by confidence with NO IMPORT marked, and direct / transitive / dev
// packages. nodeTarget says what clicking a node opens.
import { describe, it, expect } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { layoutDiagramWith, diagramLayoutInput } from '../../../src/renderer/lib/diagramLayoutCore.js';
import { buildGraphView, nodeTarget, cochangeWidth } from '../../../src/renderer/lib/graphDiagramModel.js';
import {
  moduleGraphModel, importNeighbourhoodModel, cochangeModel, packageTreeModel, hostileModuleGraphModel, hostilePackageTreeModel,
} from '../../fixtures/diagrams/models.js';

const elk = new ELK();
const layoutOf = (m) => layoutDiagramWith(elk, diagramLayoutInput(m));
async function viewOf(m) {
  return buildGraphView(m, await layoutOf(m));
}
const byId = (list, id) => list.find((x) => x.id === id);

describe('module graph (cycles highlighted)', () => {
  it('draws every node at its laid-out position with its label', async () => {
    const m = moduleGraphModel();
    const layout = await layoutOf(m);
    const v = buildGraphView(m, layout);
    expect(v.nodes.map((n) => n.label)).toEqual(['src/a', 'src/b', 'src/c']);
    for (const n of v.nodes) {
      expect(n.x).toBe(layout.nodes[n.id].x);
      expect(n.y).toBe(layout.nodes[n.id].y);
      expect(n.w).toBeGreaterThan(0);
      expect(n.h).toBeGreaterThan(0);
    }
    expect(v.width).toBe(layout.width);
  });

  it('marks modules and edges in a cycle', async () => {
    const v = await viewOf(moduleGraphModel());
    expect(byId(v.nodes, 'module:src/a').tone).toBe('cycle');
    expect(byId(v.nodes, 'module:src/a').badges.map((b) => b.text)).toContain('CYCLE');
    expect(byId(v.nodes, 'module:src/c').tone).not.toBe('cycle');
    expect(byId(v.nodes, 'module:src/c').badges).toEqual([]);
    const cyc = byId(v.edges, 'imports:module:src/a->module:src/b');
    const plain = byId(v.edges, 'imports:module:src/b->module:src/c');
    expect(cyc.inCycle).toBe(true);
    expect(cyc.stroke).toMatch(/danger/);
    expect(plain.inCycle).toBe(false);
    expect(plain.stroke).not.toMatch(/danger/);
    expect(cyc.markerEnd).toBeTruthy();
    expect(cyc.d).toMatch(/^M[\d.-]+ [\d.-]+/);
  });

  it('module nodes open the module', async () => {
    const m = moduleGraphModel();
    m.nodes[0].ref = { kind: 'module', path: 'src/a' };
    const v = await viewOf(m);
    expect(byId(v.nodes, 'module:src/a').clickable).toBe(true);
    expect(nodeTarget(m.nodes[0])).toEqual({ kind: 'module', path: 'src/a' });
  });
});

describe('import neighbourhood (1 or 2 hops, imports and importers)', () => {
  it('marks the focus file and each neighbour\'s hop', async () => {
    const m = importNeighbourhoodModel();
    m.nodes.push({ id: 'file:src/deep.js', label: 'src/deep.js', kind: 'file', source: null, ref: { kind: 'file', path: 'src/deep.js' }, size: 1, attrs: { hop: 2, isFocus: false } });
    m.edges.push({ id: 'imports:file:src/util.js->file:src/deep.js', from: 'file:src/util.js', to: 'file:src/deep.js', kind: 'imports', label: null, fromRow: null, toRow: null, weight: 1, source: null, attrs: {} });
    const v = await viewOf(m);
    expect(byId(v.nodes, 'file:src/app.js').tone).toBe('focus');
    expect(byId(v.nodes, 'file:src/util.js').tone).toBe('hop1');
    expect(byId(v.nodes, 'file:src/deep.js').tone).toBe('hop2');
    expect(byId(v.nodes, 'file:src/deep.js').title).toMatch(/2 hops/);
  });

  it('draws both what the file imports and what imports it', async () => {
    const v = await viewOf(importNeighbourhoodModel());
    const imports = byId(v.edges, 'imports:file:src/app.js->file:src/util.js');
    const importer = byId(v.edges, 'imports:file:src/main.js->file:src/app.js');
    expect(imports.direction).toBe('imports');
    expect(importer.direction).toBe('importer');
    expect(imports.markerEnd).toBeTruthy();
    expect(importer.markerEnd).toBeTruthy();
  });

  it('file nodes open the file', () => {
    const n = { id: 'file:src/a.js', label: 'src/a.js', kind: 'file', ref: { kind: 'file', path: 'src/a.js' }, attrs: {} };
    expect(nodeTarget(n)).toEqual({ kind: 'file', path: 'src/a.js' });
  });
});

describe('co-change graph (edges weighted by confidence, NO IMPORT marked)', () => {
  it('edge width grows with confidence', async () => {
    const v = await viewOf(cochangeModel());
    const strong = byId(v.edges, 'cochange:file:src/app.js->file:src/style.css');
    const weak = byId(v.edges, 'cochange:file:src/app.js->file:src/util.js');
    expect(strong.width).toBeGreaterThan(weak.width);
    expect(strong.width).toBe(cochangeWidth(0.8));
    expect(cochangeWidth(1)).toBeGreaterThan(cochangeWidth(0));
    expect(cochangeWidth(5)).toBe(cochangeWidth(1));
    expect(cochangeWidth(-1)).toBe(cochangeWidth(0));
    expect(strong.label).toBe('0.80');
    expect(weak.label).toBe('0.46');
  });

  it('marks pairs without an import edge NO IMPORT', async () => {
    const v = await viewOf(cochangeModel());
    const hidden = byId(v.edges, 'cochange:file:src/app.js->file:src/style.css');
    const imported = byId(v.edges, 'cochange:file:src/app.js->file:src/util.js');
    expect(hidden.noImport).toBe(true);
    expect(hidden.tag).toBe('NO IMPORT');
    expect(hidden.dash).toBeTruthy();
    expect(imported.noImport).toBe(false);
    expect(imported.tag).toBe('');
    // co-change is undirected: no arrow head
    expect(hidden.markerEnd).toBeNull();
    expect(byId(v.nodes, 'file:src/app.js').tone).toBe('focus');
  });

  it('places edge labels on the edge route', async () => {
    const v = await viewOf(cochangeModel());
    for (const e of v.edges) {
      expect(Number.isFinite(e.lx)).toBe(true);
      expect(Number.isFinite(e.ly)).toBe(true);
    }
  });
});

describe('package tree (direct / transitive, dev marked)', () => {
  it('marks dev packages and tells direct from transitive', async () => {
    const v = await viewOf(packageTreeModel());
    const left = byId(v.nodes, 'package:@scope/left-pad@1.3.0');
    const vitest = byId(v.nodes, 'package:vitest@4.1.0');
    const tiny = byId(v.nodes, 'package:tinyspy@3.0.0');
    expect(left.badges.map((b) => b.text)).not.toContain('DEV');
    expect(vitest.badges.map((b) => b.text)).toContain('DEV');
    expect(tiny.badges.map((b) => b.text)).toContain('DEV');
    expect(left.sub).toBe('1.3.0');
    expect(left.dash).toBeFalsy();
    expect(tiny.dash).toBeTruthy();
    expect(tiny.title).toMatch(/transitive/i);
    expect(left.title).toMatch(/direct/i);
    expect(byId(v.nodes, 'transitive:package-lock.json').tone).toBe('group');
    expect(byId(v.nodes, 'lockfile:package-lock.json').tone).toBe('lockfile');
    expect(byId(v.edges, 'transitive:package:tinyspy@3.0.0').dash).toBeTruthy();
    expect(byId(v.edges, 'direct:package:vitest@4.1.0').dash).toBeFalsy();
  });

  it('package nodes open the package; the group opens nothing', () => {
    const pkg = { id: 'package:vitest@4.1.0', kind: 'package', ref: { kind: 'package', path: 'vitest', ecosystem: 'npm', version: '4.1.0' }, attrs: {} };
    expect(nodeTarget(pkg)).toEqual({ kind: 'package', path: 'vitest', ecosystem: 'npm', version: '4.1.0' });
    expect(nodeTarget({ id: 'g', kind: 'group', ref: null })).toBeNull();
    expect(nodeTarget(null)).toBeNull();
    expect(nodeTarget({ id: 'x', ref: { kind: 'nope', path: 'x' } })).toBeNull();
  });
});

describe('escaping and robustness', () => {
  it('keeps hostile labels as single-line plain text', async () => {
    const v = await viewOf(hostileModuleGraphModel());
    for (const n of v.nodes) expect(n.label).not.toMatch(/[\r\n]/);
    const p = await viewOf(hostilePackageTreeModel());
    for (const n of p.nodes) expect(String(n.sub ?? '')).not.toMatch(/[\r\n]/);
  });

  it('skips nodes and edges without a layout', () => {
    const v = buildGraphView(moduleGraphModel(), { width: 10, height: 10, nodes: {}, edges: {} });
    expect(v.nodes).toEqual([]);
    expect(v.edges).toEqual([]);
    expect(buildGraphView(null, null)).toMatchObject({ nodes: [], edges: [] });
  });
});
