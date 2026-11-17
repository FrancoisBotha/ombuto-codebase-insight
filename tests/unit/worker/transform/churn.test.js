// Churn with rename following (HSPOT-002, FR-019): the pure pieces of
// src/worker/transform/churn.js. Commits are walked newest first; renames
// (raw_commit_file.old_path) carry a HEAD path's identity back to its earlier
// names, so commits made under those names count towards the HEAD path.
import { describe, it, expect } from 'vitest';
import { computeChurn, orderNewestFirst } from '../../../../src/worker/transform/churn.js';

const f = (path, changeType, linesAdded, linesDeleted, oldPath = null) => ({ path, oldPath, changeType, linesAdded, linesDeleted });
const c = (sha, committedAt, files) => ({ sha, committedAt, files });

describe('churn · orderNewestFirst', () => {
  it('returns commits reachable from HEAD, children before parents', () => {
    const commits = [
      { sha: 'c1', parentShas: [], committedAt: 100 },
      { sha: 'c2', parentShas: ['c1'], committedAt: 200 },
      { sha: 'c3', parentShas: ['c2'], committedAt: 300 },
    ];
    expect(orderNewestFirst('c3', commits)).toEqual(['c3', 'c2', 'c1']);
  });

  it('orders merged branches topologically even when timestamps disagree', () => {
    // c4 merges c2 (main) and c3 (feature). c3's clock is behind c1's.
    const commits = [
      { sha: 'c1', parentShas: [], committedAt: 100 },
      { sha: 'c2', parentShas: ['c1'], committedAt: 200 },
      { sha: 'c3', parentShas: ['c1'], committedAt: 50 },
      { sha: 'c4', parentShas: ['c2', 'c3'], committedAt: 400 },
    ];
    const order = orderNewestFirst('c4', commits);
    expect(order[0]).toBe('c4');
    expect(order.at(-1)).toBe('c1');
    expect(order.slice(1, 3).sort()).toEqual(['c2', 'c3']);
  });

  it('leaves out commits not reachable from HEAD and tolerates missing parents', () => {
    const commits = [
      { sha: 'c2', parentShas: ['gone'], committedAt: 200 },
      { sha: 'other', parentShas: [], committedAt: 999 },
    ];
    expect(orderNewestFirst('c2', commits)).toEqual(['c2']);
    expect(orderNewestFirst('missing', commits)).toEqual([]);
  });
});

describe('churn · computeChurn', () => {
  it('counts commits, added + deleted lines and first/last commit time per HEAD path', () => {
    const history = [
      c('c3', 300, [f('src/a.js', 'M', 4, 1)]),
      c('c2', 200, [f('src/b.js', 'M', 2, 2)]),
      c('c1', 100, [f('src/a.js', 'A', 10, 0), f('src/b.js', 'A', 3, 0)]),
    ];
    const churn = computeChurn(['src/a.js', 'src/b.js'], history);
    expect(churn.get('src/a.js')).toEqual({ churnCommits: 2, churnLines: 15, firstCommitAt: 100, lastCommitAt: 300 });
    expect(churn.get('src/b.js')).toEqual({ churnCommits: 2, churnLines: 7, firstCommitAt: 100, lastCommitAt: 200 });
  });

  it('follows renames: commits under an earlier path count towards the HEAD path, through chains', () => {
    const history = [
      c('c5', 500, [f('lib/z.js', 'M', 1, 1)]),
      c('c4', 400, [f('lib/z.js', 'R', 0, 0, 'src/y.js')]),
      c('c3', 300, [f('src/y.js', 'M', 5, 0)]),
      c('c2', 200, [f('src/y.js', 'R', 1, 0, 'src/x.js')]),
      c('c1', 100, [f('src/x.js', 'A', 2, 0)]),
    ];
    expect(computeChurn(['lib/z.js'], history).get('lib/z.js')).toEqual({
      churnCommits: 5,
      churnLines: 10,
      firstCommitAt: 100,
      lastCommitAt: 500,
    });
  });

  it('a file renamed and then edited keeps its full commit count and its original first_commit_at', () => {
    const history = [
      c('c3', 300, [f('new.js', 'M', 1, 0)]),
      c('c2', 200, [f('new.js', 'R', 0, 0, 'old.js')]),
      c('c1', 100, [f('old.js', 'A', 3, 0)]),
    ];
    expect(computeChurn(['new.js'], history).get('new.js')).toMatchObject({ churnCommits: 3, firstCommitAt: 100, lastCommitAt: 300 });
  });

  it('does not credit an earlier, unrelated file that once used the same path', () => {
    // old a.js deleted at c2; a different a.js added at c3.
    const history = [
      c('c3', 300, [f('a.js', 'A', 1, 0)]),
      c('c2', 200, [f('a.js', 'D', 0, 9)]),
      c('c1', 100, [f('a.js', 'A', 9, 0)]),
    ];
    expect(computeChurn(['a.js'], history).get('a.js')).toEqual({ churnCommits: 1, churnLines: 1, firstCommitAt: 300, lastCommitAt: 300 });
  });

  it('keeps two files apart when a path is renamed away and then reused', () => {
    // c1 adds a.js; c2 renames a.js → b.js; c3 adds a new a.js.
    const history = [
      c('c3', 300, [f('a.js', 'A', 2, 0)]),
      c('c2', 200, [f('b.js', 'R', 0, 0, 'a.js')]),
      c('c1', 100, [f('a.js', 'A', 5, 0)]),
    ];
    const churn = computeChurn(['a.js', 'b.js'], history);
    expect(churn.get('a.js')).toEqual({ churnCommits: 1, churnLines: 2, firstCommitAt: 300, lastCommitAt: 300 });
    expect(churn.get('b.js')).toEqual({ churnCommits: 2, churnLines: 5, firstCommitAt: 100, lastCommitAt: 200 });
  });

  it('binary changes (NULL line counts) count as commits but add 0 to churn_lines', () => {
    const history = [
      c('c2', 200, [f('logo.png', 'M', null, null)]),
      c('c1', 100, [f('logo.png', 'A', null, null)]),
    ];
    expect(computeChurn(['logo.png'], history).get('logo.png')).toEqual({ churnCommits: 2, churnLines: 0, firstCommitAt: 100, lastCommitAt: 200 });
  });

  it('a copy starts a new file: the source file history is not credited to the copy', () => {
    const history = [
      c('c2', 200, [f('b.js', 'C', 0, 0, 'a.js')]),
      c('c1', 100, [f('a.js', 'A', 4, 0)]),
    ];
    const churn = computeChurn(['a.js', 'b.js'], history);
    expect(churn.get('b.js')).toMatchObject({ churnCommits: 1, firstCommitAt: 200 });
    expect(churn.get('a.js')).toMatchObject({ churnCommits: 1, firstCommitAt: 100 });
  });

  it('gives a HEAD path with no recorded commits zero churn and NULL times', () => {
    expect(computeChurn(['x.js'], []).get('x.js')).toEqual({ churnCommits: 0, churnLines: 0, firstCommitAt: null, lastCommitAt: null });
  });

  it('accepts commits as any iterable (a generator), consumed once', () => {
    function* gen() {
      yield c('c1', 100, [f('a.js', 'A', 1, 0)]);
    }
    expect(computeChurn(['a.js'], gen()).get('a.js')).toMatchObject({ churnCommits: 1 });
  });
});
