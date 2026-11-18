// Architecture Module Graph view model (epic 6 FR-037): folder clusters,
// the Layer stat from folder conventions, the ELK graph handed to the layout
// worker (folder clusters as compound nodes), reading the laid-out positions,
// fit-to-view, the unresolved-import footer and the inspector stats.
import { describe, it, expect } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import {
  clusterOf, moduleLabel, layerOf, visibleGraph, buildElkGraph, readLayout, fitZoom,
  unresolvedShareText, inspectorModel, CLUSTER_PREFIX,
} from '../../../src/renderer/lib/moduleGraphModel.js';
import { runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';

const mod = (path, over = {}) => ({
  path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null, ...over,
});

const GRAPH = {
  commitSha: 'abc',
  modules: [
    mod('src/billing', { cycleId: 1, fileCount: 5, loc: 2000, fanIn: 2, fanOut: 3, instability: 0.6, busFactor: 1 }),
    mod('src/orders', { cycleId: 1 }),
    mod('src/shared', { fanOut: 0, instability: 0 }),
    mod('lib/utils', { fanOut: 0, instability: 0 }),
    mod('.', { fanIn: 0, fanOut: 0, instability: null, busFactor: 0 }),
  ],
  edges: [
    { from: 'src/billing', to: 'src/orders', importCount: 3, inCycle: true },
    { from: 'src/orders', to: 'src/billing', importCount: 1, inCycle: true },
    { from: 'src/billing', to: 'src/shared', importCount: 2, inCycle: false },
    { from: 'src/orders', to: 'lib/utils', importCount: 1, inCycle: false },
  ],
  cycles: [{ cycleId: 1, moduleCount: 2, edgeCount: 2 }],
  unresolvedImports: { resolved: 90, unresolved: 10, total: 100, share: 0.1 },
};

describe('clusters and labels', () => {
  it('clusters a module by its parent folder; top-level modules have no cluster', () => {
    expect(clusterOf('src/billing')).toBe('src');
    expect(clusterOf('packages/api/core')).toBe('packages/api');
    expect(clusterOf('lib')).toBeNull();
    expect(clusterOf('.')).toBeNull();
  });

  it('labels a module by its last folder', () => {
    expect(moduleLabel('src/billing')).toBe('billing');
    expect(moduleLabel('.')).toBe('(root)');
  });
});

describe('layerOf (folder conventions)', () => {
  it('derives a layer from a conventional folder name', () => {
    expect(layerOf('src/routes')).toBe('api');
    expect(layerOf('src/domain')).toBe('domain');
    expect(layerOf('src/infra')).toBe('infra');
    expect(layerOf('src/shared')).toBe('shared');
    expect(layerOf('app/components')).toBe('ui');
  });

  it('is "—" when no folder follows a convention', () => {
    expect(layerOf('src/billing')).toBe('—');
    expect(layerOf('.')).toBe('—');
  });
});

describe('visibleGraph (filter chips)', () => {
  it('keeps everything by default', () => {
    const v = visibleGraph(GRAPH, {});
    expect(v.modules).toHaveLength(5);
    expect(v.edges).toHaveLength(4);
  });

  it('hides shared-layer modules and their edges', () => {
    const v = visibleGraph(GRAPH, { hideShared: true });
    expect(v.modules.map((m) => m.path)).toEqual(['src/billing', 'src/orders', '.']);
    expect(v.edges.every((e) => e.to !== 'src/shared' && e.to !== 'lib/utils')).toBe(true);
  });
});

describe('buildElkGraph', () => {
  it('makes folder clusters compound nodes holding their modules', () => {
    const g = buildElkGraph(GRAPH, { clusters: true });
    const src = g.children.find((c) => c.id === CLUSTER_PREFIX + 'src');
    expect(src).toBeTruthy();
    expect(src.children.map((c) => c.id).sort()).toEqual(['src/billing', 'src/orders', 'src/shared']);
    expect(src.edges.length).toBeGreaterThan(0);
    // unclustered top-level module sits at the root
    expect(g.children.some((c) => c.id === '.')).toBe(true);
    // cross-cluster edges are aggregated between the compound nodes
    expect(g.edges.some((e) => e.sources[0] === CLUSTER_PREFIX + 'src' && e.targets[0] === CLUSTER_PREFIX + 'lib')).toBe(true);
  });

  it('lays every module out flat when clustering is off', () => {
    const g = buildElkGraph(GRAPH, { clusters: false });
    expect(g.children).toHaveLength(5);
    expect(g.children.every((c) => !c.children)).toBe(true);
    expect(g.edges).toHaveLength(4);
  });
});

describe('readLayout', () => {
  it('returns absolute node centres and cluster rectangles from an ELK result', async () => {
    const elk = new ELK();
    const result = await runElkLayout(elk, buildElkGraph(GRAPH, { clusters: true }));
    const L = readLayout(result);
    expect(L.width).toBeGreaterThan(0);
    expect(L.height).toBeGreaterThan(0);
    expect(Object.keys(L.nodes).sort()).toEqual(GRAPH.modules.map((m) => m.path).sort());
    const src = L.clusters.find((c) => c.id === 'src');
    const billing = L.nodes['src/billing'];
    expect(billing.x).toBeGreaterThan(src.x);
    expect(billing.x).toBeLessThan(src.x + src.w);
    expect(billing.y).toBeGreaterThan(src.y);
    expect(billing.y).toBeLessThan(src.y + src.h);
  });
});

describe('fitZoom', () => {
  it('scales the layout to fit the viewport, clamped', () => {
    expect(fitZoom({ width: 2000, height: 1000 }, { width: 1000, height: 1000 })).toBeCloseTo(0.475, 2);
    expect(fitZoom({ width: 100, height: 100 }, { width: 1000, height: 1000 })).toBe(1);
    expect(fitZoom({ width: 100000, height: 100 }, { width: 1000, height: 600 })).toBe(0.1);
  });
});

describe('unresolvedShareText (graph footer)', () => {
  it('shows the unresolved share with counts', () => {
    expect(unresolvedShareText(GRAPH.unresolvedImports)).toBe('10% of in-repo imports unresolved (10 of 100)');
  });
  it('says everything resolved when the share is 0', () => {
    expect(unresolvedShareText({ resolved: null, unresolved: 0, total: null, share: 0 })).toBe('All in-repo imports resolved');
  });
  it('says not recorded when unknown', () => {
    expect(unresolvedShareText(null)).toBe('Unresolved-import share not recorded');
  });
});

describe('inspectorModel', () => {
  it('lists the stats, imports, importers and cycle partners', () => {
    const m = inspectorModel(GRAPH, 'src/billing');
    expect(m.stats.map((s) => s.k)).toEqual(['Files', 'LOC', 'Fan-in', 'Fan-out', 'Instability', 'Bus factor', 'Layer']);
    expect(Object.fromEntries(m.stats.map((s) => [s.k, s.v]))).toEqual({
      Files: '5', LOC: '2,000', 'Fan-in': '2', 'Fan-out': '3', Instability: '0.60', 'Bus factor': '1', Layer: '—',
    });
    expect(m.inCycle).toBe(true);
    expect(m.cycleWith).toEqual(['src/orders']);
    expect(m.imports.map((i) => [i.path, i.inCycle])).toEqual([['src/orders', true], ['src/shared', false]]);
    expect(m.importedBy.map((i) => i.path)).toEqual(['src/orders']);
  });

  it('shows "—" for unknown instability and bus factor', () => {
    const m = inspectorModel(GRAPH, '.');
    const v = Object.fromEntries(m.stats.map((s) => [s.k, s.v]));
    expect(v.Instability).toBe('—');
    expect(v['Bus factor']).toBe('—');
  });

  it('is null for an unknown module', () => {
    expect(inspectorModel(GRAPH, 'nope')).toBeNull();
  });
});
