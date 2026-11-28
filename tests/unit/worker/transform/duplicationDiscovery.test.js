import { describe, it, expect } from 'vitest';
import { analyzeFingerprints, discoverCandidates, loadDuplicationAnalysis } from '../../../../src/worker/transform/duplication.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';

const windows = n => Array.from({ length: n }, (_, i) => ({ path: 'a', hash: 1, startLine: i + 1, endLine: i + 6 }));
describe('bounded duplication discovery', () => {
  it.each([63, 64, 65])('retains non-overlapping evidence at %i occurrences', n => {
    const result = discoverCandidates(windows(n));
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates.every(({ anchor, member }) => anchor.endLine < member.startLine)).toBe(true);
    expect(result.discovery).toMatchObject({ status: 'complete', reason: null, candidateCount: (n - 6) * (n - 5) / 2, skippedCount: 0 });
  });
  it('bounds thousands of repeated windows and counts omitted eligible pairs', () => {
    const result = discoverCandidates(windows(10000), { maxCandidates: 100, maxCandidatesPerHash: 40 });
    expect(result.candidates).toHaveLength(40);
    expect(result.discovery).toMatchObject({ status: 'incomplete', reason: 'candidate_budget', candidateCount: 40,
      eligibleCount: 9994 * 9995 / 2, skippedCount: 9994 * 9995 / 2 - 40 });
  });
  it('reports exhausted and complete zero-result cases', () => {
    expect(discoverCandidates(windows(65), { maxCandidates: 0 }).discovery).toMatchObject({ status: 'incomplete', candidateCount: 0, reason: 'candidate_budget' });
    expect(discoverCandidates(windows(6)).discovery).toMatchObject({ status: 'complete', candidateCount: 0, skippedCount: 0 });
    const db = { prepare: () => ({ iterate: () => [] }) };
    expect(loadDuplicationAnalysis(db, { commitSha: 'empty' })).toMatchObject({ clusters: [], candidates: [], discovery: { status: 'complete', candidateCount: 0 } });
  });
  it('keeps ordering, evidence and completeness identical under permutations', () => {
    const rows = [...windows(65), ...windows(65).map(r => ({ ...r, path: 'b', hash: 2 }))];
    const options = { maxCandidates: 45, maxCandidatesPerHash: 30 };
    expect(discoverCandidates(rows.slice().reverse(), options)).toEqual(discoverCandidates(rows, options));
    expect(discoverCandidates([...rows.slice(25), ...rows.slice(0, 25)], options)).toEqual(discoverCandidates(rows, options));
  });
  // Same-file repeats with real token evidence: every 60-token window is identical. Copies start
  // every `stride` tokens: 60 is a tandem (periodic, DUPHL-001) repeat, a larger stride leaves
  // unmatched code between copies, so they never form one contiguous region.
  const repeats = (n, stride = 120) => Array.from({ length: n }, (_, i) => ({ path: 'a', blobSha: 'a', hash: 1,
    language: 'javascript', algorithmVersion: DUPLICATION_VERSION, startToken: i * stride, endToken: i * stride + 60,
    startLine: i + 1, endLine: i + 1, tokens: Array.from({ length: 60 }, (_, j) => ({
      tokenIndex: i * stride + j, kind: 'syntax', text: `t${j}`, syntaxContext: '[]',
      startOffset: (i * stride + j) * 2, endOffset: (i * stride + j) * 2 + 1, startLine: i + 1, endLine: i + 1,
    })) }));
  const expectCoherent = clusters => {
    for (const c of clusters) {
      for (const i of c.instances) expect(i.endToken - i.startToken).toBe(c.sharedTokens);
      for (let k = 1; k < c.instances.length; k++) {
        const [p, q] = [c.instances[k - 1], c.instances[k]];
        if (p.path === q.path) expect(p.endToken).toBeLessThanOrEqual(q.startToken);
      }
    }
  };
  it.each([63, 64, 65])('groups the epic reproduction at %i occurrences into verified non-overlapping instances', n => {
    const result = analyzeFingerprints(repeats(n));
    expect(result.discovery.status).toBe(n * (n - 1) / 2 > 2048 ? 'incomplete' : 'complete');
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0]).toMatchObject({ clusterId: 1, sharedTokens: 60, instanceCount: n });
    expect(result.clusters[0].instances.map(i => i.startToken)).toEqual(Array.from({ length: n }, (_, i) => i * 120));
    expectCoherent(result.clusters);
    expect(analyzeFingerprints(repeats(n).reverse())).toEqual(result);
  });
  it.each([63, 64, 65])('drops %i back-to-back copies as a periodic self-match (DUPHL-001)', n => {
    const result = analyzeFingerprints(repeats(n, 60));
    expect(result.clusters).toEqual([]);
    expect(result.grouping.periodicPairCount).toBeGreaterThan(0);
    expect(analyzeFingerprints(repeats(n, 60).reverse())).toEqual(result);
  });
  it('rejects line-only candidates rather than asserting verified clones', () => {
    expect(analyzeFingerprints(windows(65))).toMatchObject({ clusters: [], analysis: { status: 'incomplete', reason: 'unavailable_evidence' } });
  });
  it('carries discovery through loadDuplicationAnalysis without verified evidence', () => {
    const db = { prepare: sql => ({ iterate: () => sql.includes('raw_fingerprint f')
      ? windows(65).map(r => ({ hash: r.hash, blob_sha: 'blob-a', start_line: r.startLine, end_line: r.endLine, start_token: null, end_token: null, algorithm_version: 'v' }))
      : [{ path: 'a', blob_sha: 'blob-a', language: 'javascript' }] }) };
    const result = loadDuplicationAnalysis(db, { commitSha: 'c' });
    expect(result.discovery).toMatchObject({ status: 'complete', skippedCount: 0 });
    expect(result).toMatchObject({ clusters: [], analysis: { status: 'incomplete', reason: 'unavailable_evidence' } });
  });
  it('bounds grouping when a prefix-biased budget truncates thousands of windows', () => {
    const result = analyzeFingerprints(repeats(3000));
    expect(result.discovery).toMatchObject({ status: 'incomplete', reason: 'candidate_budget' });
    expect(result.analysis.status).toBe('incomplete');
    expect(result.clusters.length).toBeGreaterThan(0);
    expect(Math.max(...result.clusters.map(c => c.sharedTokens))).toBe(60);
    expectCoherent(result.clusters);
  });
  describe('budget prefers distinct files (DUPHL-003)', () => {
    const at = (path, i) => ({ path, hash: 1, startLine: i * 10 + 1, endLine: i * 10 + 6 });
    // 3,000 rows of one table file plus one row in each of five other files.
    const tableBucket = () => [...Array.from({ length: 3000 }, (_, i) => at('a/table.ts', i)),
      ...['b', 'c', 'd', 'e', 'f'].map(p => at(`${p}.ts`, 0))];
    const pathsOf = candidates => new Set(candidates.flatMap(c => [c.anchor.path, c.member.path]));
    const crossFirst = candidates => {
      const firstSame = candidates.findIndex(c => c.anchor.path === c.member.path);
      return firstSame === -1 || candidates.slice(firstSame).every(c => c.anchor.path === c.member.path);
    };

    it('keeps every other file of a 3,000-member table bucket', () => {
      const { candidates, discovery } = discoverCandidates(tableBucket());
      expect(candidates).toHaveLength(2048);
      for (const p of ['b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts']) expect(pathsOf(candidates).has(p)).toBe(true);
      expect(discovery).toMatchObject({ status: 'incomplete', reason: 'candidate_budget', candidateCount: 2048,
        exhausted: ['maxCandidatesPerHash'] });
      expect(discovery.skippedCount).toBe(discovery.eligibleCount - 2048);
    });

    it('takes members round-robin by file, in path order, until the per-hash cap', () => {
      const rows = [...[0, 1, 2, 3].map(i => at('a', i)), ...[0, 1].map(i => at('b', i)), at('c', 0)];
      const { candidates } = discoverCandidates(rows, { maxCandidatesPerHash: 3 });
      // Round-robin order a0 b0 c0 a1 b1 a2 a3: the first anchor pairs with the next file's first members.
      expect(candidates.map(c => [c.anchor.path, c.anchor.startLine, c.member.path, c.member.startLine]))
        .toEqual([['a', 1, 'b', 1], ['a', 1, 'c', 1], ['a', 1, 'b', 11]]);
      const wide = discoverCandidates(rows, { maxCandidatesPerHash: 6 }).candidates;
      expect(pathsOf(wide.slice(0, 2))).toEqual(new Set(['a', 'b', 'c']));
    });

    it('emits cross-file pairs before same-file pairs when maxCandidates is reached', () => {
      const rows = [...Array.from({ length: 50 }, (_, i) => at('a', i)), at('b', 0), at('c', 0)];
      for (const maxCandidates of [5, 101, 102, 110]) {
        const { candidates, discovery } = discoverCandidates(rows, { maxCandidates });
        expect(candidates).toHaveLength(maxCandidates);
        expect(crossFirst(candidates)).toBe(true);
        expect(candidates.slice(0, Math.min(maxCandidates, 101)).every(c => c.anchor.path !== c.member.path)).toBe(true);
        expect(discovery).toMatchObject({ status: 'incomplete', reason: 'candidate_budget', candidateCount: maxCandidates,
          eligibleCount: 52 * 51 / 2, skippedCount: 52 * 51 / 2 - maxCandidates, exhausted: ['maxCandidates'] });
      }
    });

    it('keeps the anchor before the member in path order and stays permutation-invariant', () => {
      const rows = tableBucket();
      const result = discoverCandidates(rows, { maxCandidatesPerHash: 300 });
      expect(result.candidates.every(({ anchor, member }) => anchor.path < member.path ||
        (anchor.path === member.path && anchor.endLine < member.startLine))).toBe(true);
      expect(new Set(result.candidates.map(c => `${c.anchor.path}:${c.anchor.startLine}|${c.member.path}:${c.member.startLine}`)).size)
        .toBe(result.candidates.length);
      expect(discoverCandidates(rows.slice().reverse(), { maxCandidatesPerHash: 300 })).toEqual(result);
    });

    it('leaves buckets within budget complete and unchanged in meaning', () => {
      const rows = [...[0, 1, 2].map(i => at('a', i)), at('b', 0)];
      const { candidates, discovery } = discoverCandidates(rows);
      expect(candidates).toHaveLength(6);
      expect(discovery).toMatchObject({ status: 'complete', reason: null, candidateCount: 6, eligibleCount: 6, skippedCount: 0, exhausted: [] });
    });
  });

  it('preserves distinct token windows on one line for the grouping worker', () => {
    const rows = [0, 30, 60].map(startToken => ({ path: 'a', hash: 1, startLine: 1, endLine: 1,
      startToken, endToken: startToken + 30, blobSha: 'blob', language: 'javascript', algorithmVersion: 'duplication-v1' }));
    const result = discoverCandidates(rows);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0]).toEqual({ hash: 1, anchor: rows[0], member: rows[1] });
  });
});
