// Git graph lane layout (OWNHI-004, FR-027): a pure function that assigns a
// lane to each commit of a page (newest first) and the edges from each row to
// the next, from parent_shas only. Lanes are capped at MAX_VISIBLE_LANES; the
// rest collapse into one overflow column.
import { describe, it, expect } from 'vitest';
import { layoutGitGraph, MAX_VISIBLE_LANES } from '../../../src/shared/history/gitGraph.js';

const c = (sha, ...parentShas) => ({ sha, parentShas });
const edges = (row) => [...row.edges].sort((a, b) => a.from - b.from || a.to - b.to);

describe('layoutGitGraph', () => {
  it('exports a sensible visible-lane cap', () => {
    expect(Number.isInteger(MAX_VISIBLE_LANES)).toBe(true);
    expect(MAX_VISIBLE_LANES).toBeGreaterThanOrEqual(4);
  });

  it('puts a linear history in one lane with straight edges', () => {
    const g = layoutGitGraph([c('d', 'c'), c('c', 'b'), c('b', 'a'), c('a')]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0, 0]);
    expect(g.rows.slice(0, 3).map(edges)).toEqual([[{ from: 0, to: 0 }], [{ from: 0, to: 0 }], [{ from: 0, to: 0 }]]);
    expect(g.rows[3].edges).toEqual([]); // the root has no parent
    expect(g.laneCount).toBe(1);
    expect(g.truncated).toBe(false);
    expect(g.rows.every((r) => !r.isMerge && !r.overflow)).toBe(true);
  });

  it('forks a merged branch into a second lane and joins it back at the fork point', () => {
    // m merges b into c; both branch off a.
    const g = layoutGitGraph([c('m', 'c', 'b'), c('c', 'a'), c('b', 'a'), c('a')]);
    expect(g.rows.map((r) => [r.sha, r.lane])).toEqual([
      ['m', 0],
      ['c', 0],
      ['b', 1],
      ['a', 0],
    ]);
    expect(g.rows[0].isMerge).toBe(true);
    expect(edges(g.rows[0])).toEqual([
      { from: 0, to: 0 },
      { from: 0, to: 1 },
    ]);
    expect(edges(g.rows[1])).toEqual([
      { from: 0, to: 0 },
      { from: 1, to: 1 },
    ]);
    expect(edges(g.rows[2])).toEqual([
      { from: 0, to: 0 },
      { from: 1, to: 0 },
    ]);
    expect(g.laneCount).toBe(2);
  });

  it('reuses a freed lane for a later branch', () => {
    const g = layoutGitGraph([c('m2', 'm1', 'y'), c('y', 'm1'), c('m1', 'c', 'x'), c('x', 'c'), c('c')]);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 1, 0, 1, 0]);
    expect(g.laneCount).toBe(2);
  });

  it('keeps edges to parents beyond the page going down their lane', () => {
    const g = layoutGitGraph([c('m', 'p1', 'p2')]);
    expect(edges(g.rows[0])).toEqual([
      { from: 0, to: 0 },
      { from: 0, to: 1 },
    ]);
  });

  it('first-parent mode follows only the first parent', () => {
    const page = [c('m', 'c', 'b'), c('c', 'a'), c('a')];
    const g = layoutGitGraph(page, { firstParent: true });
    expect(g.firstParent).toBe(true);
    expect(g.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(edges(g.rows[0])).toEqual([{ from: 0, to: 0 }]);
    expect(g.rows[0].isMerge).toBe(true); // still drawn as a merge dot
    expect(g.laneCount).toBe(1);
  });

  it('caps visible lanes and collapses the rest into one overflow column', () => {
    // An octopus merge of 12 branches, each with its own commit, all off root.
    const n = 12;
    const branches = Array.from({ length: n - 1 }, (_, i) => `b${i}`);
    const page = [c('octo', 'main', ...branches), c('main', 'root'), ...branches.map((b) => c(b, 'root')), c('root')];
    const g = layoutGitGraph(page);
    expect(g.truncated).toBe(true);
    expect(g.maxLanes).toBe(MAX_VISIBLE_LANES);
    expect(g.laneCount).toBe(MAX_VISIBLE_LANES + 1);
    for (const r of g.rows) {
      expect(r.lane).toBeLessThanOrEqual(MAX_VISIBLE_LANES);
      expect(r.overflow).toBe(r.lane === MAX_VISIBLE_LANES);
      for (const e of r.edges) {
        expect(e.from).toBeLessThanOrEqual(MAX_VISIBLE_LANES);
        expect(e.to).toBeLessThanOrEqual(MAX_VISIBLE_LANES);
      }
    }
    expect(g.rows.filter((r) => r.overflow).length).toBe(n - MAX_VISIBLE_LANES);
    expect(g.rows.find((r) => r.sha === 'root').lane).toBe(0);
    // No duplicate edges after collapsing.
    for (const r of g.rows) expect(new Set(r.edges.map((e) => `${e.from}>${e.to}`)).size).toBe(r.edges.length);
  });

  it('honours a smaller maxLanes option', () => {
    const g = layoutGitGraph([c('m', 'c', 'b'), c('c', 'a'), c('b', 'a'), c('a')], { maxLanes: 1 });
    expect(g.truncated).toBe(true);
    expect(g.rows.find((r) => r.sha === 'b')).toMatchObject({ lane: 1, overflow: true });
  });

  it('is pure: does not mutate its input and handles an empty page', () => {
    const page = Object.freeze([Object.freeze(c('b', 'a')), Object.freeze(c('a'))]);
    expect(() => layoutGitGraph(page)).not.toThrow();
    expect(layoutGitGraph([])).toMatchObject({ rows: [], laneCount: 0, truncated: false });
  });
});
