import { describe, it, expect } from 'vitest';
import { analyzeFingerprints, discoverCandidates, loadDuplicationAnalysis } from '../../../../src/worker/transform/duplication.js';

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
  const expectCoherent = clusters => {
    for (const c of clusters) {
      for (const i of c.instances) expect(i.endLine - i.startLine + 1).toBeLessThanOrEqual(c.lineCount);
      for (let k = 1; k < c.instances.length; k++) {
        const [p, q] = [c.instances[k - 1], c.instances[k]];
        if (p.path === q.path) expect(p.endLine).toBeLessThan(q.startLine);
      }
    }
  };
  const tiles = n => Array.from({ length: Math.floor((n - 1) / 6) + 1 }, (_, k) => ({ path: 'a', startLine: 1 + 6 * k, endLine: 6 + 6 * k }));
  it.each([63, 64, 65])('groups the epic reproduction at %i occurrences into valid non-overlapping instances', n => {
    const result = analyzeFingerprints(windows(n));
    expect(result.discovery.status).toBe('complete');
    expect(result.clusters).toEqual([{ clusterId: 1, lineCount: 6, instanceCount: tiles(n).length, instances: tiles(n) }]);
    expect(result.grouping.tiledRegionCount).toBeGreaterThan(0);
    expect(result.grouping.regionCount).toBeGreaterThan(0);
    expect(result.grouping.regionCount + result.grouping.rejectedMatchCount).toBe(result.discovery.candidateCount);
  });
  it.each([63, 64, 65])('carries the %i-occurrence groups and discovery through loadDuplicationAnalysis', n => {
    const db = { prepare: sql => ({ iterate: () => sql.includes('raw_fingerprint f')
      ? windows(n).map(r => ({ hash: r.hash, blob_sha: 'blob-a', start_line: r.startLine, end_line: r.endLine, start_token: null, end_token: null, algorithm_version: 'v' }))
      : [{ path: 'a', blob_sha: 'blob-a', language: 'javascript' }] }) };
    const result = loadDuplicationAnalysis(db, { commitSha: 'c' });
    expect(result.discovery).toMatchObject({ status: 'complete', skippedCount: 0 });
    expect(result.clusters.map(c => c.instances)).toEqual([tiles(n)]);
  });
  it('bounds merged regions when a prefix-biased budget truncates thousands of windows', () => {
    const result = analyzeFingerprints(windows(3000));
    expect(result.discovery).toMatchObject({ status: 'incomplete', reason: 'candidate_budget' });
    expect(result.clusters.length).toBeGreaterThan(0);
    expect(Math.max(...result.clusters.map(c => c.lineCount))).toBe(6);
    expectCoherent(result.clusters);
    const crossFile = analyzeFingerprints([{ path: 'a', hash: 1, startLine: 1, endLine: 6 }, ...windows(3000).map(r => ({ ...r, path: 'b' }))]);
    expect(Math.max(...crossFile.clusters.flatMap(c => c.instances.map(i => i.endLine - i.startLine + 1)))).toBe(6);
    expectCoherent(crossFile.clusters);
  });
  it('preserves distinct token windows on one line for the grouping worker', () => {
    const rows = [0, 30, 60].map(startToken => ({ path: 'a', hash: 1, startLine: 1, endLine: 1,
      startToken, endToken: startToken + 30, blobSha: 'blob', language: 'javascript', algorithmVersion: 'duplication-v1' }));
    const result = discoverCandidates(rows);
    expect(result.candidates).toHaveLength(3);
    expect(result.candidates[0]).toEqual({ hash: 1, anchor: rows[0], member: rows[1] });
  });
});
