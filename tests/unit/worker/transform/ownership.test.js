// Pure ownership transforms (OWNHI-002, FR-025): bus factor on fixed blame
// data, per-file ownership summary, and per-author commit counts that follow
// renames the way churn does.
import { describe, it, expect } from 'vitest';
import { busFactor, computeFileOwnership, countAuthorCommits } from '../../../../src/worker/transform/ownership.js';

describe('ownership · busFactor', () => {
  it('is 1 for a single author', () => {
    expect(busFactor([120])).toBe(1);
  });

  it('is 1 when one author owns exactly 50% of the lines', () => {
    expect(busFactor([50, 30, 20])).toBe(1);
    expect(busFactor([5, 5])).toBe(1);
  });

  it('is 2 when the largest owner has just under 50%', () => {
    expect(busFactor([49, 30, 21])).toBe(2);
    expect(busFactor([499, 498, 3])).toBe(2);
  });

  it('with many equal owners needs half of them (rounded up)', () => {
    expect(busFactor(Array(10).fill(7))).toBe(5);
    expect(busFactor(Array(5).fill(3))).toBe(3);
    expect(busFactor([1, 1, 1, 1])).toBe(2);
  });

  it('is 0 for an empty file (no blamed lines)', () => {
    expect(busFactor([])).toBe(0);
    expect(busFactor([0, 0])).toBe(0);
  });

  it('takes the largest owners first, whatever the input order', () => {
    expect(busFactor([10, 10, 60, 20])).toBe(1);
    expect(busFactor([10, 45, 5, 40])).toBe(2);
  });

  it('accepts any iterable, such as Map values', () => {
    expect(busFactor(new Map([[1, 3], [2, 1]]).values())).toBe(1);
  });
});

describe('ownership · computeFileOwnership', () => {
  it('sums lines per author, computes shares, author count, bus factor and the top owner', () => {
    const lines = new Map([
      [7, 30],
      [3, 60],
      [9, 10],
    ]);
    const commits = new Map([
      [3, 4],
      [7, 2],
    ]);
    expect(computeFileOwnership(lines, commits)).toEqual({
      owners: [
        { authorId: 3, linesOwned: 60, commitCount: 4, share: 0.6, kind: 'human' },
        { authorId: 7, linesOwned: 30, commitCount: 2, share: 0.3, kind: 'human' },
        { authorId: 9, linesOwned: 10, commitCount: 0, share: 0.1, kind: 'human' },
      ],
      authorCount: 3,
      busFactor: 1,
      topOwnerId: 3,
      topOwnerShare: 0.6,
    });
  });

  it('breaks a tie for top owner by the lowest author id, deterministically', () => {
    const r = computeFileOwnership(
      new Map([
        [5, 10],
        [2, 10],
      ]),
      new Map(),
    );
    expect(r.topOwnerId).toBe(2);
    expect(r.topOwnerShare).toBe(0.5);
    expect(r.busFactor).toBe(1);
    expect(r.owners.map((o) => o.authorId)).toEqual([2, 5]);
  });

  it('shares are in 0..1 and sum to 1', () => {
    const r = computeFileOwnership(
      new Map([
        [1, 1],
        [2, 1],
        [3, 1],
      ]),
      new Map(),
    );
    for (const o of r.owners) {
      expect(o.share).toBeGreaterThan(0);
      expect(o.share).toBeLessThanOrEqual(1);
    }
    expect(r.owners.reduce((s, o) => s + o.share, 0)).toBeCloseTo(1, 10);
    expect(r.busFactor).toBe(2);
  });

  it('an empty file has no owners, bus factor 0 and no top owner', () => {
    expect(computeFileOwnership(new Map(), new Map())).toEqual({
      owners: [],
      authorCount: 0,
      busFactor: 0,
      topOwnerId: null,
      topOwnerShare: null,
    });
  });
});

describe('ownership · computeFileOwnership over identities (AUTHID-005, FR-225)', () => {
  // Authors 1 and 2 are identity 1 (human A), 5 is agent X (identity 5), 7 is human B.
  const identities = new Map([
    [1, { identityId: 1, kind: 'human' }],
    [2, { identityId: 1, kind: 'human' }],
    [5, { identityId: 5, kind: 'agent' }],
    [7, { identityId: 7, kind: 'human' }],
  ]);

  it('sums lines and commits per identity and shares human lines over human-owned lines', () => {
    const lines = new Map([
      [1, 30],
      [2, 30],
      [5, 30],
      [7, 10],
    ]);
    const commits = new Map([
      [1, 2],
      [2, 3],
      [5, 4],
      [7, 1],
    ]);
    const r = computeFileOwnership(lines, commits, identities);
    expect(r.owners).toEqual([
      { authorId: 1, linesOwned: 60, commitCount: 5, share: 60 / 70, kind: 'human' },
      { authorId: 5, linesOwned: 30, commitCount: 4, share: 30 / 100, kind: 'agent' },
      { authorId: 7, linesOwned: 10, commitCount: 1, share: 10 / 70, kind: 'human' },
    ]);
    expect(r).toMatchObject({ authorCount: 2, busFactor: 1, topOwnerId: 1, topOwnerShare: 60 / 70 });
  });

  it('never makes a bot or agent the top owner, even with the most lines', () => {
    const r = computeFileOwnership(
      new Map([
        [5, 90],
        [7, 10],
      ]),
      new Map(),
      identities,
    );
    expect(r.topOwnerId).toBe(7);
    expect(r.topOwnerShare).toBe(1);
    expect(r.authorCount).toBe(1);
    expect(r.busFactor).toBe(1);
  });

  it('a file with no human-owned line keeps its machine rows but has bus factor 0 and no top owner', () => {
    const r = computeFileOwnership(new Map([[5, 12]]), new Map([[5, 2]]), identities);
    expect(r).toEqual({
      owners: [{ authorId: 5, linesOwned: 12, commitCount: 2, share: 1, kind: 'agent' }],
      authorCount: 0,
      busFactor: 0,
      topOwnerId: null,
      topOwnerShare: null,
    });
  });

  it('treats an author missing from the identity map as its own human identity', () => {
    const r = computeFileOwnership(new Map([[42, 3]]), new Map(), identities);
    expect(r.owners).toEqual([{ authorId: 42, linesOwned: 3, commitCount: 0, share: 1, kind: 'human' }]);
    expect(r.topOwnerId).toBe(42);
  });
});

describe('ownership · countAuthorCommits', () => {
  const c = (sha, authorId, files) => ({ sha, authorId, committedAt: 0, files });
  const f = (path, changeType = 'M', oldPath = null) => ({ path, oldPath, changeType, linesAdded: 1, linesDeleted: 0 });

  it('counts commits per author per HEAD path, following renames like churn', () => {
    // Newest first: 3 edits app.js (author 2); 2 renames old.js → app.js (author 1);
    // 1 (author 1) adds old.js and other.js.
    const history = [
      c('3', 2, [f('src/app.js')]),
      c('2', 1, [f('src/app.js', 'R', 'src/old.js')]),
      c('1', 1, [f('src/old.js', 'A'), f('other.js', 'A')]),
    ];
    const counts = countAuthorCommits(['src/app.js', 'other.js'], history);
    expect(counts.get('src/app.js')).toEqual(
      new Map([
        [2, 1],
        [1, 2],
      ]),
    );
    expect(counts.get('other.js')).toEqual(new Map([[1, 1]]));
  });

  it('counts a commit once per file even when it lists the file twice', () => {
    const counts = countAuthorCommits(['a.js'], [c('1', 4, [f('a.js'), f('a.js')])]);
    expect(counts.get('a.js')).toEqual(new Map([[4, 1]]));
  });

  it('does not credit an unrelated older file that reused the name', () => {
    const history = [c('3', 1, [f('a.js', 'A')]), c('2', 2, [f('a.js', 'D')]), c('1', 2, [f('a.js', 'A')])];
    expect(countAuthorCommits(['a.js'], history).get('a.js')).toEqual(new Map([[1, 1]]));
  });

  it('gives an empty map for a HEAD path with no history', () => {
    expect(countAuthorCommits(['x.js'], []).get('x.js')).toEqual(new Map());
  });
});
