// Module graph transform (MODST-003, FR-036): folder-level modules at the
// default depth, fan-in / fan-out over distinct modules, instability (NULL
// when both are 0), module bus factor from ownership, module edges with
// intra-module edges dropped, and cycles from an iterative SCC search.
import { describe, it, expect } from 'vitest';
import {
  MODULE_DEPTH,
  MODULE_BUS_FACTOR_UNKNOWN,
  moduleOf,
  stronglyConnectedComponents,
  computeModuleGraph,
} from '../../../../src/worker/transform/modules.js';

// Fixture: a 3-module cycle src/a → src/b → src/c → src/a, an acyclic chain
// lib/x → lib/y → lib/z hanging off src/a, an isolated module (docs) and a
// root file. src/a has an intra-module edge and a deeply nested file.
const FILES = [
  { path: 'README.md', loc: 3 },
  { path: 'docs/guide.md', loc: 7 },
  { path: 'src/a/one.js', loc: 10 },
  { path: 'src/a/two.js', loc: 5 },
  { path: 'src/a/deep/nested/f.js', loc: 2 },
  { path: 'src/b/x.js', loc: 8 },
  { path: 'src/b/y.js', loc: 4 },
  { path: 'src/c/z.js', loc: 6 },
  { path: 'lib/x/i.js', loc: 1 },
  { path: 'lib/y/i.js', loc: 1 },
  { path: 'lib/z/i.js', loc: 1 },
];

const EDGES = [
  { fromPath: 'src/a/one.js', toPath: 'src/a/two.js', importCount: 4 }, // intra-module: dropped
  { fromPath: 'src/a/one.js', toPath: 'src/b/x.js', importCount: 2 },
  { fromPath: 'src/a/deep/nested/f.js', toPath: 'src/b/x.js', importCount: 1 },
  { fromPath: 'src/b/y.js', toPath: 'src/c/z.js', importCount: 1 },
  { fromPath: 'src/c/z.js', toPath: 'src/a/two.js', importCount: 1 },
  { fromPath: 'src/a/two.js', toPath: 'lib/x/i.js', importCount: 1 },
  { fromPath: 'lib/x/i.js', toPath: 'lib/y/i.js', importCount: 1 },
  { fromPath: 'lib/y/i.js', toPath: 'lib/z/i.js', importCount: 1 },
];

const byModule = (graph) => Object.fromEntries(graph.modules.map((m) => [m.modulePath, m]));
const edgeKey = (e) => `${e.fromModule} -> ${e.toModule}`;

describe('moduleOf', () => {
  it('documents a default depth of 2 folders', () => {
    expect(MODULE_DEPTH).toBe(2);
  });

  it('maps a file to the folder at the default depth, or its parent folder when shallower', () => {
    expect(moduleOf('src/a/one.js')).toBe('src/a');
    expect(moduleOf('src/a/deep/nested/f.js')).toBe('src/a');
    expect(moduleOf('src\\a\\deep\\f.js')).toBe('src/a');
    expect(moduleOf('docs/guide.md')).toBe('docs');
    expect(moduleOf('README.md')).toBe('.');
    expect(moduleOf('./package.json')).toBe('.');
  });

  it('honours an explicit depth', () => {
    expect(moduleOf('src/a/deep/f.js', 1)).toBe('src');
    expect(moduleOf('src/a/deep/f.js', 3)).toBe('src/a/deep');
  });
});

describe('computeModuleGraph', () => {
  const graph = computeModuleGraph({ files: FILES, edges: EDGES });
  const mods = byModule(graph);

  it('maps every file to exactly one module and sums file_count and loc', () => {
    expect(graph.modules.map((m) => m.modulePath)).toEqual(['.', 'docs', 'lib/x', 'lib/y', 'lib/z', 'src/a', 'src/b', 'src/c']);
    expect(graph.modules.reduce((s, m) => s + m.fileCount, 0)).toBe(FILES.length);
    expect(mods['src/a']).toMatchObject({ fileCount: 3, loc: 17 });
    expect(mods['src/b']).toMatchObject({ fileCount: 2, loc: 12 });
    expect(mods['.']).toMatchObject({ fileCount: 1, loc: 3 });
  });

  it('computes fan-in and fan-out over distinct modules', () => {
    const fan = Object.fromEntries(graph.modules.map((m) => [m.modulePath, [m.fanIn, m.fanOut]]));
    expect(fan).toEqual({
      '.': [0, 0],
      docs: [0, 0],
      'lib/x': [1, 1],
      'lib/y': [1, 1],
      'lib/z': [1, 0],
      'src/a': [1, 2],
      'src/b': [1, 1],
      'src/c': [1, 1],
    });
  });

  it('computes instability = fan_out / (fan_in + fan_out), NULL when both are 0', () => {
    expect(mods['src/a'].instability).toBeCloseTo(2 / 3, 10);
    expect(mods['src/b'].instability).toBe(0.5);
    expect(mods['lib/z'].instability).toBe(0);
    expect(mods.docs.instability).toBeNull();
    expect(mods['.'].instability).toBeNull();
  });

  it('aggregates file edges into module edges with import_count and drops intra-module edges', () => {
    expect(graph.edges.map((e) => [edgeKey(e), e.importCount])).toEqual([
      ['lib/x -> lib/y', 1],
      ['lib/y -> lib/z', 1],
      ['src/a -> lib/x', 1],
      ['src/a -> src/b', 3],
      ['src/b -> src/c', 1],
      ['src/c -> src/a', 1],
    ]);
    expect(graph.edges.some((e) => e.fromModule === e.toModule)).toBe(false);
  });

  it('gives only the 3-module cycle a cycle_id; chain and isolated modules stay NULL', () => {
    expect(mods['src/a'].cycleId).toBe(1);
    expect(mods['src/b'].cycleId).toBe(1);
    expect(mods['src/c'].cycleId).toBe(1);
    for (const m of ['lib/x', 'lib/y', 'lib/z', 'docs', '.']) expect(mods[m].cycleId, m).toBeNull();
    expect(graph.cycles).toEqual([{ cycleId: 1, moduleCount: 3, edgeCount: 3 }]);
  });

  it('flags in_cycle = 1 only on edges whose ends are in the same cycle', () => {
    const flags = Object.fromEntries(graph.edges.map((e) => [edgeKey(e), e.inCycle]));
    expect(flags).toEqual({
      'lib/x -> lib/y': 0,
      'lib/y -> lib/z': 0,
      'src/a -> lib/x': 0,
      'src/a -> src/b': 1,
      'src/b -> src/c': 1,
      'src/c -> src/a': 1,
    });
  });

  it('numbers separate cycles 1..n deterministically and keeps edges between them out of in_cycle', () => {
    const g = computeModuleGraph({
      files: ['p/a/f.js', 'p/b/f.js', 'q/a/f.js', 'q/b/f.js'].map((path) => ({ path, loc: 1 })),
      edges: [
        { fromPath: 'q/a/f.js', toPath: 'q/b/f.js', importCount: 1 },
        { fromPath: 'q/b/f.js', toPath: 'q/a/f.js', importCount: 1 },
        { fromPath: 'p/a/f.js', toPath: 'p/b/f.js', importCount: 1 },
        { fromPath: 'p/b/f.js', toPath: 'p/a/f.js', importCount: 1 },
        { fromPath: 'p/a/f.js', toPath: 'q/a/f.js', importCount: 1 },
      ],
    });
    expect(Object.fromEntries(g.modules.map((m) => [m.modulePath, m.cycleId]))).toEqual({ 'p/a': 1, 'p/b': 1, 'q/a': 2, 'q/b': 2 });
    expect(g.cycles).toEqual([
      { cycleId: 1, moduleCount: 2, edgeCount: 2 },
      { cycleId: 2, moduleCount: 2, edgeCount: 2 },
    ]);
    expect(g.edges.find((e) => e.fromModule === 'p/a' && e.toModule === 'q/a').inCycle).toBe(0);
  });

  it('derives the module bus factor from the ownership of its files', () => {
    const g = computeModuleGraph({
      files: [
        { path: 'src/b/x.js', loc: 8, owners: [{ authorId: 1, linesOwned: 8 }] },
        { path: 'src/b/y.js', loc: 9, owners: [{ authorId: 2, linesOwned: 5 }, { authorId: 3, linesOwned: 4 }] },
        { path: 'src/c/z.js', loc: 6, owners: [{ authorId: 1, linesOwned: 5 }, { authorId: 2, linesOwned: 1 }] },
      ],
      edges: [],
    });
    const m = byModule(g);
    // src/b: authors 8, 5, 4 of 17 lines → the top two are needed to reach 50%.
    expect(m['src/b'].busFactor).toBe(2);
    expect(m['src/c'].busFactor).toBe(1);
  });

  it('falls back to the documented bus factor when there is no ownership data', () => {
    expect(MODULE_BUS_FACTOR_UNKNOWN).toBe(0);
    for (const m of graph.modules) expect(m.busFactor, m.modulePath).toBe(MODULE_BUS_FACTOR_UNKNOWN);
  });

  it('handles an empty repo and edges to paths outside the file list without errors', () => {
    expect(computeModuleGraph({ files: [], edges: [] })).toEqual({ modules: [], edges: [], cycles: [] });
    const g = computeModuleGraph({
      files: [{ path: 'a/f.js', loc: 1 }],
      edges: [{ fromPath: 'a/f.js', toPath: 'gone/f.js', importCount: 1 }],
    });
    expect(g.edges).toEqual([]);
    expect(g.modules[0]).toMatchObject({ modulePath: 'a', fanIn: 0, fanOut: 0, instability: null });
  });
});

describe('stronglyConnectedComponents', () => {
  it('finds components iteratively, without recursion limits on a long chain', () => {
    const n = 20000;
    const nodes = Array.from({ length: n }, (_, i) => `m${i}`);
    const adj = new Map(nodes.map((v, i) => [v, i + 1 < n ? [nodes[i + 1]] : []]));
    adj.get(nodes[n - 1]).push(nodes[0]); // close the ring: one big SCC
    const sccs = stronglyConnectedComponents(nodes, adj);
    expect(sccs.length).toBe(1);
    expect(sccs[0].length).toBe(n);
  });

  it('returns singleton components for an acyclic graph', () => {
    const sccs = stronglyConnectedComponents(['a', 'b', 'c'], new Map([['a', ['b']], ['b', ['c']], ['c', []]]));
    expect(sccs.map((c) => c.length)).toEqual([1, 1, 1]);
  });
});
