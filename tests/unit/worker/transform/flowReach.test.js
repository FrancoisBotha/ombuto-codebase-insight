// Flow reach (FLOW-003, epic 27 FR-168 / FR-169, NFR-053 / NFR-055;
// src/worker/transform/flowReach.js) on hand-built graphs: strong and weak
// call-graph reach, the import-level fallback, file-level dominators
// (Cooper-Harvey-Kennedy) and chokepoints, and the per-file aggregates.
import { describe, it, expect } from 'vitest';
import {
  CHOKEPOINT_SHARE,
  STRONG_RESOLUTIONS,
  computeFlowReach,
  flowInputKey,
  immediateDominators,
} from '../../../../src/worker/transform/flowReach.js';

const entry = (entryId, path, symbolId, kind = 'main') => ({ entryId, kind, path, symbolId });
const edge = (fromSymbolId, toSymbolId, fromPath, toPath, resolution = 'exact') => ({ fromSymbolId, toSymbolId, fromPath, toPath, resolution });
const imp = (fromPath, toPath) => ({ fromPath, toPath });

const rowsOf = (out, entryId) =>
  Object.fromEntries(out.entryFiles.filter((r) => r.entryId === entryId).map((r) => [r.path, r]));
const fileOf = (out, path) => out.files.find((f) => f.path === path);
const isChokepoint = (rows, row, entryPath) => {
  const reachedOthers = Object.values(rows).filter((r) => r.strong === 1 && r.path !== entryPath).length;
  return row.path !== entryPath && row.dominatedFiles > 0 && row.dominatedFiles >= CHOKEPOINT_SHARE * reachedOthers;
};

/** main (m.go) calls a and b; both call d: no file but the entry dominates d. */
const diamond = () => ({
  entries: [entry('main:m.go#main', 'm.go', 1)],
  callEdges: [edge(1, 2, 'm.go', 'a.go'), edge(1, 3, 'm.go', 'b.go'), edge(2, 4, 'a.go', 'd.go'), edge(3, 4, 'b.go', 'd.go')],
  importEdges: [],
});

/** main calls c, and c calls x, y and z: c is a chokepoint. */
const funnel = () => ({
  entries: [entry('main:m.go#main', 'm.go', 1)],
  callEdges: [edge(1, 2, 'm.go', 'c.go'), edge(2, 3, 'c.go', 'x.go'), edge(2, 4, 'c.go', 'y.go'), edge(2, 5, 'c.go', 'z.go')],
  importEdges: [],
});

describe('constants', () => {
  it('chokepoints need half the reached files; strong edges are exact, import and typed_receiver', () => {
    expect(CHOKEPOINT_SHARE).toBe(0.5);
    expect([...STRONG_RESOLUTIONS].sort()).toEqual(['exact', 'import', 'typed_receiver']);
  });
});

describe('immediateDominators (Cooper-Harvey-Kennedy)', () => {
  it('finds the immediate dominators of a graph with a join and a back edge', () => {
    const succ = { r: ['a', 'b'], a: ['c'], b: ['c'], c: ['d'], d: ['c', 'e'], e: [] };
    const idom = immediateDominators('r', (n) => succ[n] ?? []);
    expect(Object.fromEntries(idom)).toEqual({ r: 'r', a: 'r', b: 'r', c: 'r', d: 'c', e: 'd' });
  });

  it('leaves out nodes the root does not reach', () => {
    const succ = { r: ['a'], a: [], x: ['a'] };
    expect([...immediateDominators('r', (n) => succ[n] ?? []).keys()].sort()).toEqual(['a', 'r']);
  });
});

describe('computeFlowReach: dominators and chokepoints', () => {
  it('diamond: no chokepoint, the entry file dominates everything', () => {
    const out = computeFlowReach(diamond());
    const rows = rowsOf(out, 'main:m.go#main');
    expect(Object.keys(rows).sort()).toEqual(['a.go', 'b.go', 'd.go', 'm.go']);
    for (const r of Object.values(rows)) expect(r).toMatchObject({ level: 'call', strong: 1 });
    expect(rows['m.go'].dominatedFiles).toBe(3);
    expect(rows['a.go'].dominatedFiles).toBe(0);
    expect(rows['b.go'].dominatedFiles).toBe(0);
    expect(rows['d.go'].dominatedFiles).toBe(0);
    for (const f of out.files) expect(f.chokepointCount, f.path).toBe(0);
  });

  it('funnel: the file every path passes through is a chokepoint; the entry file never is', () => {
    const out = computeFlowReach(funnel());
    const rows = rowsOf(out, 'main:m.go#main');
    expect(rows['c.go'].dominatedFiles).toBe(3);
    expect(isChokepoint(rows, rows['c.go'], 'm.go')).toBe(true);
    expect(fileOf(out, 'c.go').chokepointCount).toBe(1);
    expect(fileOf(out, 'm.go').chokepointCount).toBe(0);
    for (const p of ['x.go', 'y.go', 'z.go']) expect(fileOf(out, p).chokepointCount, p).toBe(0);
  });

  it('cycle: terminates, and dominance follows the only way in', () => {
    // main -> a -> b -> a (a cycle), b -> main (back to the entry), a -> a (recursion).
    const out = computeFlowReach({
      entries: [entry('main:m.go#main', 'm.go', 1)],
      callEdges: [
        edge(1, 2, 'm.go', 'a.go'),
        edge(2, 2, 'a.go', 'a.go'),
        edge(2, 3, 'a.go', 'b.go'),
        edge(3, 2, 'b.go', 'a.go'),
        edge(3, 1, 'b.go', 'm.go'),
      ],
      importEdges: [],
    });
    const rows = rowsOf(out, 'main:m.go#main');
    expect(Object.keys(rows).sort()).toEqual(['a.go', 'b.go', 'm.go']);
    expect(rows['a.go'].dominatedFiles).toBe(1);
    expect(rows['b.go'].dominatedFiles).toBe(0);
    expect(fileOf(out, 'a.go').chokepointCount).toBe(1);
    expect(fileOf(out, 'b.go').chokepointCount).toBe(0);
  });

  it('counts chokepoints per entry point across entry points', () => {
    const f = funnel();
    f.entries.push(entry('http_route:r.go#Handle GET /x', 'r.go', 9, 'http_route'));
    f.callEdges.push(edge(9, 2, 'r.go', 'c.go'));
    const out = computeFlowReach(f);
    expect(fileOf(out, 'c.go')).toMatchObject({ reachProd: 2, chokepointCount: 2 });
  });
});

describe('computeFlowReach: strong and weak edges', () => {
  it('a file reached only through a name_only edge is a weak row and not in reach_prod', () => {
    const out = computeFlowReach({
      entries: [entry('main:m.go#main', 'm.go', 1)],
      callEdges: [
        edge(1, 2, 'm.go', 'a.go', 'import'),
        edge(2, 3, 'a.go', 'w.go', 'name_only'),
        edge(3, 4, 'w.go', 'z.go', 'exact'), // strong edge, but only behind a weak one
        edge(1, 5, 'm.go', 't.go', 'typed_receiver'),
      ],
      importEdges: [],
    });
    const rows = rowsOf(out, 'main:m.go#main');
    expect(rows['a.go'].strong).toBe(1);
    expect(rows['t.go'].strong).toBe(1);
    expect(rows['w.go']).toMatchObject({ strong: 0, level: 'call', dominatedFiles: 0 });
    expect(rows['z.go']).toMatchObject({ strong: 0, dominatedFiles: 0 });
    expect(fileOf(out, 'w.go')).toMatchObject({ reachProd: 0, reachProdWeak: 1, approximate: 1 });
    expect(fileOf(out, 'z.go')).toMatchObject({ reachProd: 0, reachProdWeak: 1, approximate: 1 });
    expect(fileOf(out, 'a.go')).toMatchObject({ reachProd: 1, reachProdWeak: 1, approximate: 0 });
    // Weak files are not part of the dominator graph: a dominates nothing.
    expect(rows['a.go'].dominatedFiles).toBe(0);
    expect(rows['m.go'].dominatedFiles).toBe(2);
  });

  it('a file reached both strongly and weakly is strong', () => {
    const out = computeFlowReach({
      entries: [entry('main:m.go#main', 'm.go', 1)],
      callEdges: [edge(1, 2, 'm.go', 'a.go', 'name_only'), edge(1, 3, 'm.go', 'a.go', 'exact')],
      importEdges: [],
    });
    expect(rowsOf(out, 'main:m.go#main')['a.go'].strong).toBe(1);
    expect(fileOf(out, 'a.go')).toMatchObject({ reachProd: 1, reachProdWeak: 1, approximate: 0 });
  });
});

describe('computeFlowReach: import-level fallback', () => {
  it('walks metric_import_edge when the entry file has no outgoing call edges; rows are import-level and approximate', () => {
    const out = computeFlowReach({
      entries: [entry('main:p.py#<module>', 'p.py', 10), entry('user:q.rb:1', 'q.rb', null, 'user')],
      callEdges: [edge(20, 21, 'other.go', 'x.go')],
      importEdges: [imp('p.py', 'q.py'), imp('q.py', 'r.py'), imp('q.py', 's.py'), imp('s.py', 'q.py'), imp('q.rb', 'r.rb')],
    });
    const py = rowsOf(out, 'main:p.py#<module>');
    expect(Object.keys(py).sort()).toEqual(['p.py', 'q.py', 'r.py', 's.py']);
    for (const r of Object.values(py)) expect(r).toMatchObject({ level: 'import', strong: 1 });
    // q.py is the only way to r.py and s.py: a chokepoint on the import graph.
    expect(py['q.py'].dominatedFiles).toBe(2);
    expect(fileOf(out, 'q.py')).toMatchObject({ reachProd: 1, reachProdWeak: 1, approximate: 1, chokepointCount: 1 });
    const rb = rowsOf(out, 'user:q.rb:1');
    expect(Object.keys(rb).sort()).toEqual(['q.rb', 'r.rb']);
    expect(rb['r.rb'].level).toBe('import');
  });

  it('uses the call graph when the entry file has outgoing call edges', () => {
    const out = computeFlowReach({
      entries: [entry('main:p.py#main', 'p.py', 10)],
      callEdges: [edge(10, 11, 'p.py', 'q.py')],
      importEdges: [imp('p.py', 'q.py'), imp('p.py', 'z.py')],
    });
    const rows = rowsOf(out, 'main:p.py#main');
    expect(Object.keys(rows).sort()).toEqual(['p.py', 'q.py']);
    expect(rows['q.py'].level).toBe('call');
    expect(fileOf(out, 'q.py').approximate).toBe(0);
  });
});

describe('computeFlowReach: tests and kinds', () => {
  it('tests count only into reach_test; production counts and by_kind exclude kind test', () => {
    const f = funnel();
    f.entries.push(entry('test:c_test.go#TestC', 'c_test.go', 30, 'test'));
    f.entries.push(entry('http_route:r.go#H GET /', 'r.go', 40, 'http_route'));
    f.callEdges.push(edge(30, 2, 'c_test.go', 'c.go'), edge(40, 3, 'r.go', 'x.go'));
    const out = computeFlowReach(f);
    expect(fileOf(out, 'c.go')).toMatchObject({ reachProd: 1, reachProdWeak: 1, reachTest: 1, chokepointCount: 1 });
    expect(JSON.parse(fileOf(out, 'c.go').byKind)).toEqual({ main: 1 });
    expect(fileOf(out, 'x.go')).toMatchObject({ reachProd: 2, reachTest: 1 });
    expect(JSON.parse(fileOf(out, 'x.go').byKind)).toEqual({ http_route: 1, main: 1 });
    expect(fileOf(out, 'c_test.go')).toMatchObject({ reachProd: 0, reachProdWeak: 0, reachTest: 1, byKind: '{}' });
  });
});

describe('computeFlowReach: determinism (NFR-053)', () => {
  const shuffled = (a) => [...a].reverse();

  it('gives identical rows whatever the input order, sorted by entry id and path', () => {
    const input = funnel();
    input.entries.push(entry('http_route:r.go#H GET /', 'r.go', 40, 'http_route'));
    input.callEdges.push(edge(40, 3, 'r.go', 'x.go'), edge(40, 2, 'r.go', 'c.go', 'name_only'));
    const a = computeFlowReach(input);
    const b = computeFlowReach({ entries: shuffled(input.entries), callEdges: shuffled(input.callEdges), importEdges: [] });
    expect(b.entryFiles).toEqual(a.entryFiles);
    expect(b.files).toEqual(a.files);
    const keys = a.entryFiles.map((r) => `${r.entryId}\u0000${r.path}`);
    expect(keys).toEqual([...keys].sort());
    expect(a.files.map((f) => f.path)).toEqual(a.files.map((f) => f.path).sort());
  });

  it('flowInputKey ignores input order and changes with any input', () => {
    const input = diamond();
    const key = flowInputKey(input);
    expect(key).toMatch(/^[0-9a-f]{40}$/);
    expect(flowInputKey({ entries: shuffled(input.entries), callEdges: shuffled(input.callEdges), importEdges: [] })).toBe(key);
    expect(flowInputKey({ ...input, callEdges: [...input.callEdges, edge(4, 1, 'd.go', 'm.go')] })).not.toBe(key);
    expect(flowInputKey({ ...input, importEdges: [imp('a.go', 'b.go')] })).not.toBe(key);
    expect(flowInputKey({ ...input, entries: [...input.entries, entry('user:a.go:1', 'a.go', null, 'user')] })).not.toBe(key);
    const weakened = input.callEdges.map((e, i) => (i === 0 ? { ...e, resolution: 'name_only' } : e));
    expect(flowInputKey({ ...input, callEdges: weakened })).not.toBe(key);
  });
});
