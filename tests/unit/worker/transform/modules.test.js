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

  it('counts only human owners in the module bus factor (AUTHID-005, FR-225)', () => {
    const g = computeModuleGraph({
      files: [
        // Over all 205 lines this would be 2 (agent 100 + bot 50); over the 55
        // human lines, human 1's 30 is at least half → 1.
        {
          path: 'src/b/x.js',
          loc: 10,
          owners: [
            { authorId: 9, linesOwned: 100, kind: 'agent' },
            { authorId: 1, linesOwned: 30, kind: 'human' },
            { authorId: 2, linesOwned: 25, kind: 'human' },
            { authorId: 8, linesOwned: 50, kind: 'bot' },
          ],
        },
        // Only machine owners: no human owner → 0.
        { path: 'src/c/z.js', loc: 6, owners: [{ authorId: 9, linesOwned: 6, kind: 'agent' }] },
      ],
      edges: [],
    });
    const m = byModule(g);
    expect(m['src/b'].busFactor).toBe(1);
    expect(m['src/c'].busFactor).toBe(MODULE_BUS_FACTOR_UNKNOWN);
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

// STRAC-002 (epic 48 FR-235): a module edge is test-only when every import
// behind it has a test file at one end; cycles, fan-in, fan-out and
// instability use the production (test_only = 0) edges only.
describe('computeModuleGraph · test-only edges (STRAC-002)', () => {
  const file = (path, role = 'source') => ({ path, loc: 1, role });

  it('packages whose tests import each other have no cycle; both edges are stored test-only', () => {
    const g = computeModuleGraph({
      files: [
        file('packages/a/src/index.ts'),
        file('packages/a/__tests__/x.test.ts', 'test'),
        file('packages/b/src/index.ts'),
        file('packages/b/__tests__/y.ts', 'test'),
      ],
      edges: [
        { fromPath: 'packages/a/__tests__/x.test.ts', toPath: 'packages/b/src/index.ts', importCount: 1 },
        { fromPath: 'packages/b/__tests__/y.ts', toPath: 'packages/a/src/index.ts', importCount: 2 },
      ],
    });
    expect(g.cycles).toEqual([]);
    expect(g.edges).toEqual([
      { fromModule: 'packages/a', toModule: 'packages/b', importCount: 1, inCycle: 0, testOnly: 1 },
      { fromModule: 'packages/b', toModule: 'packages/a', importCount: 2, inCycle: 0, testOnly: 1 },
    ]);
    for (const m of g.modules) expect(m, m.modulePath).toMatchObject({ cycleId: null, fanIn: 0, fanOut: 0, instability: null });
  });

  it('source files importing each other across packages still make one cycle', () => {
    const g = computeModuleGraph({
      files: [file('packages/a/src/index.ts'), file('packages/b/src/index.ts')],
      edges: [
        { fromPath: 'packages/a/src/index.ts', toPath: 'packages/b/src/index.ts', importCount: 1 },
        { fromPath: 'packages/b/src/index.ts', toPath: 'packages/a/src/index.ts', importCount: 1 },
      ],
    });
    expect(g.cycles).toEqual([{ cycleId: 1, moduleCount: 2, edgeCount: 2 }]);
    expect(g.edges.map((e) => [e.inCycle, e.testOnly])).toEqual([
      [1, 0],
      [1, 0],
    ]);
    for (const m of g.modules) expect(m).toMatchObject({ cycleId: 1, fanIn: 1, fanOut: 1, instability: 0.5 });
  });

  it('a test file at the to end also counts; one production import keeps the edge production', () => {
    const g = computeModuleGraph({
      files: [file('p/a/f.js'), file('p/a/g.js'), file('p/b/f.js'), file('p/b/helper.test.js', 'test'), file('p/c/f.js')],
      edges: [
        { fromPath: 'p/a/f.js', toPath: 'p/b/helper.test.js', importCount: 1 }, // test at the to end
        { fromPath: 'p/a/f.js', toPath: 'p/c/f.js', importCount: 1 },
        { fromPath: 'p/b/helper.test.js', toPath: 'p/c/f.js', importCount: 1 }, // mixed with a production import
        { fromPath: 'p/b/f.js', toPath: 'p/c/f.js', importCount: 1 },
      ],
    });
    const flags = Object.fromEntries(g.edges.map((e) => [edgeKey(e), [e.testOnly, e.importCount]]));
    expect(flags).toEqual({ 'p/a -> p/b': [1, 1], 'p/a -> p/c': [0, 1], 'p/b -> p/c': [0, 2] });
    const m = byModule(g);
    expect(m['p/a']).toMatchObject({ fanIn: 0, fanOut: 1, instability: 1 });
    expect(m['p/b']).toMatchObject({ fanIn: 0, fanOut: 1, instability: 1 });
    expect(m['p/c']).toMatchObject({ fanIn: 2, fanOut: 0, instability: 0 });
  });

  it('a test-only edge inside a production cycle is not in_cycle and not in the cycle edge count', () => {
    const g = computeModuleGraph({
      files: [file('p/a/f.js'), file('p/b/f.js'), file('p/c/f.js'), file('p/c/t.test.js', 'test')],
      edges: [
        { fromPath: 'p/a/f.js', toPath: 'p/b/f.js', importCount: 1 },
        { fromPath: 'p/b/f.js', toPath: 'p/c/f.js', importCount: 1 },
        { fromPath: 'p/c/f.js', toPath: 'p/a/f.js', importCount: 1 },
        { fromPath: 'p/c/t.test.js', toPath: 'p/b/f.js', importCount: 1 },
      ],
    });
    expect(g.cycles).toEqual([{ cycleId: 1, moduleCount: 3, edgeCount: 3 }]);
    expect(g.edges.find((e) => edgeKey(e) === 'p/c -> p/b')).toMatchObject({ testOnly: 1, inCycle: 0 });
    expect(byModule(g)['p/b']).toMatchObject({ fanIn: 1, fanOut: 1 });
  });

  it('files without a role are production (test_only 0)', () => {
    const g = computeModuleGraph({ files: FILES, edges: EDGES });
    expect(g.edges.every((e) => e.testOnly === 0)).toBe(true);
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
