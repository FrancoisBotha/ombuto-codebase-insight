// Reference similarity and the minimum-similarity filter (AD_HOC-001).
// Seeds stored verified evidence directly (metric_duplication_* and
// raw_duplication_token) so every similarity is an exact fraction:
// similarity = aligned tokens with identical kind and text ÷ shared tokens,
// measured between each instance and the group's displayed reference (its
// anchor) over the verified common region. Covers below / exactly / above
// 90%, the unrounded boundary, lowering the threshold, changed literals,
// reordered tokens, overlap chains, tiny fragments, unavailable source and
// filtering beyond the first page.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getDuplication,
  getDuplicationEvidence,
  invalidateDuplicationCaches,
  normalizeMinSimilarity,
} from '../../../../src/main/queries/duplicationQueries.js';
import { DUPLICATION_VERSION, DEFAULT_MIN_SIMILARITY, MIN_MATCHED_TOKENS, DUPLICATION_DEFINITIONS } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const blobOf = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

/** A token stream of n tokens cycling identifier, '=', literal, ';'. */
function baseTokens(n) {
  return Array.from({ length: n }, (_, i) => {
    switch (i % 4) {
      case 0: return { kind: 'identifier', text: `v${i}` };
      case 1: return { kind: 'syntax', text: '=' };
      case 2: return { kind: 'literal', text: `"${i}"` };
      default: return { kind: 'syntax', text: ';' };
    }
  });
}

/** Rename the first k identifier tokens (each to a distinct new name). */
function renamed(tokens, k) {
  let left = k;
  return tokens.map((t) => (t.kind === 'identifier' && left-- > 0 ? { ...t, text: `${t.text}_r` } : t));
}

/** Change the first k literal tokens. */
function changedLiterals(tokens, k) {
  let left = k;
  return tokens.map((t) => (t.kind === 'literal' && left-- > 0 ? { ...t, text: `"x${t.text.slice(1)}` } : t));
}

/** Swap two adjacent statements (tokens 0–3 and 4–7): same multiset of tokens, different order. */
function reordered(tokens) {
  const out = tokens.slice();
  out.splice(0, 8, ...tokens.slice(4, 8), ...tokens.slice(0, 4));
  return out;
}

const contentOf = (n) => Array.from({ length: n }, (_, i) => `t${i}`).join('\n') + '\n';

/**
 * Seeds files (one blob per path with stored content unless `missing`), and a
 * group: instances[0] is the anchor (the displayed reference); every other
 * instance gets an evidence row against it unless `noEvidence`.
 */
function seedGroup(db, { id, shared = 60, instances }) {
  db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
    VALUES (?, ?, ?, ?, ?, ?)`).run(COMMIT_A, id, DUPLICATION_VERSION, shared, shared, instances.length);
  const tok = db.prepare(`INSERT OR REPLACE INTO raw_duplication_token
    (blob_sha, algorithm_version, token_index, kind, text, start_offset, end_offset, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const i of instances) {
    if (i.tokens) i.tokens.forEach((t, k) => tok.run(blobOf(i.path), DUPLICATION_VERSION, k, t.kind, t.text, k * 4, k * 4 + 2, k + 1, k + 1));
    db.prepare(`INSERT INTO metric_duplication_instance
      (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(COMMIT_A, id, i.path, 1, shared, 0, shared, 0, shared * 4 - 2);
  }
  const [anchor, ...members] = instances;
  let evidenceId = 0;
  for (const m of members) {
    if (m.noEvidence) continue;
    db.prepare(`INSERT INTO metric_duplication_evidence
      (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
       anchor_start, member_start, shared_tokens, match_kind, identifier_map, literal_changes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', '[]')`).run(COMMIT_A, id, ++evidenceId, DUPLICATION_VERSION,
      anchor.path, m.path, blobOf(anchor.path), blobOf(m.path), 0, 0, Math.max(shared, 50), m.kind ?? 'exact');
  }
}

function seed(db, groups) {
  const paths = new Map();
  for (const g of groups) for (const i of g.instances) paths.set(i.path, { missing: i.missing, n: g.shared ?? 60 });
  seedCommit(db, { commitSha: COMMIT_A, runStatus: null, files: [...paths].map(([p, f]) => ({ path: p, content: contentOf(Math.max(f.n, 1) + 1) })) });
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed'").run();
  for (const [p, f] of paths) if (f.missing) db.prepare('DELETE FROM raw_blob_content WHERE blob_sha = ?').run(blobOf(p));
  db.prepare(`INSERT OR REPLACE INTO metric_duplication_analysis
    (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
    VALUES (?, ?, 'complete', 10, 8, 0, 0, 0, NULL)`).run(COMMIT_A, DUPLICATION_VERSION);
  for (const g of groups) seedGroup(db, g);
}

const B = baseTokens(60); // 15 identifiers, 15 literals, 30 syntax tokens
const ids = (d) => d.clusters.map((c) => c.clusterId);
const paths = (c) => c.instances.map((i) => i.path);

describe('reference similarity and the minimum-similarity filter (AD_HOC-001)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  it('defaults the UI threshold to 90% and documents an order-sensitive token similarity', () => {
    expect(DEFAULT_MIN_SIMILARITY).toBe(90);
    expect(DUPLICATION_DEFINITIONS.referenceSimilarity).toMatch(/order/i);
    expect(DUPLICATION_DEFINITIONS.referenceSimilarity).toMatch(/reference/i);
    expect(DUPLICATION_DEFINITIONS.referenceSimilarity).not.toMatch(/dice/i);
    expect(DUPLICATION_DEFINITIONS.minimumSimilarity).toBe(DEFAULT_MIN_SIMILARITY);
  });

  it('normalizes the threshold: a percentage in [0, 100] to tenths; 0 or absent means no filter', () => {
    expect(normalizeMinSimilarity(undefined)).toBeNull();
    expect(normalizeMinSimilarity(null)).toBeNull();
    expect(normalizeMinSimilarity(0)).toBeNull();
    expect(normalizeMinSimilarity('abc')).toBeNull();
    expect(normalizeMinSimilarity(90)).toBe(90);
    expect(normalizeMinSimilarity(150)).toBe(100);
    expect(normalizeMinSimilarity(-5)).toBeNull();
    expect(normalizeMinSimilarity(89.96)).toBe(90);
  });

  it('keeps instances below 90% out, and includes exactly 90% and above (inclusive boundary)', () => {
    seed(db, [{
      id: 1, shared: 60, instances: [
        { path: 'src/ref.js', tokens: B },
        { path: 'src/below.js', tokens: renamed(B, 7), kind: 'structural' }, // 53 / 60 = 88.33%
        { path: 'src/exact90.js', tokens: renamed(B, 6), kind: 'structural' }, // 54 / 60 = 90%
        { path: 'src/above.js', tokens: renamed(B, 5), kind: 'structural' }, // 55 / 60 = 91.67%
      ],
    }]);
    const all = getDuplication(db, COMMIT_A);
    const sim = Object.fromEntries(all.clusters[0].instances.map((i) => [i.path, i.referenceSimilarity]));
    expect(sim['src/ref.js']).toMatchObject({ status: 'reference', percent: 100 });
    expect(sim['src/below.js']).toMatchObject({ status: 'available', identical: 53, compared: 60 });
    expect(sim['src/below.js'].percent).toBeCloseTo(88.333, 2);
    expect(sim['src/exact90.js']).toMatchObject({ status: 'available', identical: 54, compared: 60, percent: 90 });
    expect(sim['src/above.js'].percent).toBeCloseTo(91.667, 2);

    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(d.clusters).toHaveLength(1);
    const g = d.clusters[0];
    expect(paths(g)).toEqual(['src/above.js', 'src/exact90.js', 'src/ref.js'].sort());
    expect(g.instances.find((i) => i.role === 'anchor').path).toBe('src/ref.js');
    expect(g.reference).toMatchObject({ path: 'src/ref.js' });
    expect(g.instanceCount).toBe(3);
    expect(g.duplicatedTokens).toBe(60 * 2);
    expect(g.excludedInstanceCount).toBe(1);
    expect(g.minReferenceSimilarity).toBe(90);
  });

  it('filters on the unrounded score: 89.95% is excluded at 90% although it rounds to 90%', () => {
    const big = baseTokens(2000); // 500 identifiers
    seed(db, [{ id: 1, shared: 2000, instances: [
      { path: 'src/ref.js', tokens: big },
      { path: 'src/near.js', tokens: renamed(big, 201), kind: 'structural' }, // 1799 / 2000 = 89.95%
    ] }]);
    const unfiltered = getDuplication(db, COMMIT_A).clusters[0];
    expect(unfiltered.instances.find((i) => i.path === 'src/near.js').referenceSimilarity.percent).toBeCloseTo(89.95, 5);
    expect(Math.round(unfiltered.minReferenceSimilarity)).toBe(90);
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(d.clusters).toEqual([]);
    expect(d.total).toBe(0);
    expect(d.filter).toMatchObject({ minSimilarity: 90, active: true, matchingGroups: 0, totalGroups: 1 });
    expect(getDuplication(db, COMMIT_A, { minSimilarity: 89.9 }).clusters).toHaveLength(1);
  });

  it('shows more findings when the threshold is lowered, and nothing is discarded permanently', () => {
    seed(db, [
      { id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/b.js', tokens: B, kind: 'exact' }] },
      { id: 2, shared: 60, instances: [{ path: 'src/c.js', tokens: B }, { path: 'src/d.js', tokens: renamed(B, 12), kind: 'structural' }] }, // 80%
    ]);
    expect(ids(getDuplication(db, COMMIT_A, { minSimilarity: 90 }))).toEqual([1]);
    expect(ids(getDuplication(db, COMMIT_A, { minSimilarity: 80 }))).toEqual([1, 2]);
    // Back up again: same answer as before; lowering is not a one-way door.
    expect(ids(getDuplication(db, COMMIT_A, { minSimilarity: 90 }))).toEqual([1]);
    expect(getDuplication(db, COMMIT_A, { minSimilarity: 90 }).filter.totalGroups).toBe(2);
  });

  it('treats changed literals as below 100% and never as Exact', () => {
    seed(db, [
      { id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/lit.js', tokens: changedLiterals(B, 2), kind: 'changed_literal' }] },
      // The worker claimed exact, but the stored tokens disagree: incompatible evidence.
      { id: 2, shared: 60, instances: [{ path: 'src/c.js', tokens: B }, { path: 'src/fake.js', tokens: changedLiterals(B, 1), kind: 'exact' }] },
    ]);
    const all = getDuplication(db, COMMIT_A);
    const g1 = all.clusters.find((c) => c.clusterId === 1);
    expect(g1.kind).toBe('changed_literal');
    expect(g1.minReferenceSimilarity).toBeCloseTo((58 / 60) * 100, 6);
    const g2 = all.clusters.find((c) => c.clusterId === 2);
    expect(g2.kind).toBe('unavailable');
    expect(g2.instances.find((i) => i.path === 'src/fake.js').referenceSimilarity).toMatchObject({ status: 'unavailable', reason: 'incompatible_evidence', percent: null });
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(ids(d)).toEqual([1]);
    expect(d.clusters[0].kind).toBe('changed_literal');
  });

  it('never qualifies reordered tokens: same tokens in a different order are incompatible, not Exact', () => {
    // Operator and operand swapped (a = 1 → a 1 =): the token kinds no longer align.
    const swappedOps = B.slice();
    [swappedOps[1], swappedOps[2]] = [swappedOps[2], swappedOps[1]];
    seed(db, [
      { id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/swap.js', tokens: reordered(B), kind: 'exact' }] },
      { id: 2, shared: 60, instances: [{ path: 'src/c.js', tokens: B }, { path: 'src/ops.js', tokens: swappedOps, kind: 'changed_literal' }] },
    ]);
    for (const [id, p] of [[1, 'src/swap.js'], [2, 'src/ops.js']]) {
      const g = getDuplication(db, COMMIT_A).clusters.find((c) => c.clusterId === id);
      expect(g.kind).toBe('unavailable');
      expect(g.instances.find((i) => i.path === p).referenceSimilarity).toMatchObject({ status: 'unavailable', reason: 'incompatible_evidence' });
    }
    expect(getDuplication(db, COMMIT_A, { minSimilarity: 90 }).clusters).toEqual([]);
    expect(getDuplication(db, COMMIT_A, { minSimilarity: 1 }).clusters).toEqual([]);
  });

  it('does not qualify an instance through a partial-overlap chain: only direct reference evidence counts', () => {
    seed(db, [
      // c is in the group but has no evidence row against the reference a (an A-B / B-C chain).
      { id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/b.js', tokens: B, kind: 'exact' }, { path: 'src/c.js', tokens: B, noEvidence: true }] },
      // Only a chained instance: no qualifying copy besides the reference.
      { id: 2, shared: 60, instances: [{ path: 'src/d.js', tokens: B }, { path: 'src/e.js', tokens: B, noEvidence: true }] },
    ]);
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(ids(d)).toEqual([1]);
    expect(paths(d.clusters[0])).toEqual(['src/a.js', 'src/b.js']);
    expect(d.clusters[0].excludedInstanceCount).toBe(1);
    const chained = getDuplication(db, COMMIT_A).clusters.find((c) => c.clusterId === 1).instances.find((i) => i.path === 'src/c.js');
    expect(chained.referenceSimilarity).toMatchObject({ status: 'unavailable', reason: 'no_reference_evidence' });
  });

  it('omits groups below the minimum matched-token size whatever their similarity', () => {
    const tiny = baseTokens(MIN_MATCHED_TOKENS - 1);
    seed(db, [
      { id: 1, shared: MIN_MATCHED_TOKENS - 1, instances: [{ path: 'src/a.js', tokens: tiny }, { path: 'src/b.js', tokens: tiny, kind: 'exact' }] },
      { id: 2, shared: MIN_MATCHED_TOKENS, instances: [{ path: 'src/c.js', tokens: baseTokens(MIN_MATCHED_TOKENS) }, { path: 'src/d.js', tokens: baseTokens(MIN_MATCHED_TOKENS), kind: 'exact' }] },
    ]);
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(ids(d)).toEqual([2]);
    expect(d.filter).toMatchObject({ minMatchedTokens: MIN_MATCHED_TOKENS, excluded: { belowMinTokens: 1 } });
  });

  it('labels missing stored source unavailable: it never qualifies, and a missing reference omits the group', () => {
    seed(db, [
      { id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/b.js', tokens: B, kind: 'exact' }, { path: 'src/gone.js', tokens: B, kind: 'exact', missing: true }] },
      { id: 2, shared: 60, instances: [{ path: 'src/refgone.js', tokens: B, missing: true }, { path: 'src/c.js', tokens: B, kind: 'exact' }] },
      { id: 3, shared: 60, instances: [{ path: 'src/notok.js' }, { path: 'src/notok2.js', kind: 'exact' }] }, // no stored tokens at all
    ]);
    const all = getDuplication(db, COMMIT_A);
    const gone = all.clusters.find((c) => c.clusterId === 1).instances.find((i) => i.path === 'src/gone.js');
    expect(gone.referenceSimilarity).toMatchObject({ status: 'unavailable', reason: 'missing_source', percent: null });
    const refGone = all.clusters.find((c) => c.clusterId === 2);
    expect(refGone.kind).toBe('unavailable');
    expect(refGone.minReferenceSimilarity).toBeNull();
    // No stored tokens: the stored kind stands, but no similarity is claimed.
    const noTokens = all.clusters.find((c) => c.clusterId === 3);
    expect(noTokens.minReferenceSimilarity).toBeNull();
    expect(noTokens.instances.find((i) => i.path === 'src/notok2.js').referenceSimilarity).toMatchObject({ status: 'unavailable', reason: 'missing_tokens', percent: null });
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90 });
    expect(ids(d)).toEqual([1]);
    expect(paths(d.clusters[0])).toEqual(['src/a.js', 'src/b.js']);
    expect(d.clusters[0].kind).toBe('exact');
    expect(d.filter.excluded.unavailable).toBe(2);
    // Lowering to the lowest threshold still never shows unavailable evidence as a qualifying match.
    expect(ids(getDuplication(db, COMMIT_A, { minSimilarity: 0.1 }))).toEqual([1]);
  });

  it('filters the full result set before the limit: qualifying groups beyond the first page are found', () => {
    const groups = [];
    // Ten low-similarity groups rank first (more copies), then three qualifying ones.
    for (let k = 1; k <= 10; k++) {
      groups.push({ id: k, shared: 60, instances: [
        { path: `src/low${k}.js`, tokens: B },
        { path: `src/low${k}b.js`, tokens: renamed(B, 12), kind: 'structural' },
        { path: `src/low${k}c.js`, tokens: renamed(B, 12), kind: 'structural' },
      ] });
    }
    for (let k = 11; k <= 13; k++) {
      groups.push({ id: k, shared: 60, instances: [{ path: `src/hi${k}.js`, tokens: B }, { path: `src/hi${k}b.js`, tokens: B, kind: 'exact' }] });
    }
    seed(db, groups);
    const d = getDuplication(db, COMMIT_A, { minSimilarity: 90, limit: 2 });
    expect(ids(d)).toEqual([11, 12]);
    expect(d).toMatchObject({ total: 3, returned: 2, capped: true });
    expect(d.filter).toMatchObject({ matchingGroups: 3, totalGroups: 13, excluded: { belowThreshold: 10 } });
    expect(d.clusters.map((c) => c.rank)).toEqual([1, 2]);
    // Unfiltered: the stored ranking, as before.
    expect(ids(getDuplication(db, COMMIT_A, { limit: 2 }))).toEqual([1, 2]);
    expect(getDuplication(db, COMMIT_A).filter).toMatchObject({ active: false, minSimilarity: null, totalGroups: 13, matchingGroups: 13 });
  });

  it('carries the pair similarity and match type in the comparison evidence', () => {
    seed(db, [{ id: 1, shared: 60, instances: [{ path: 'src/a.js', tokens: B }, { path: 'src/b.js', tokens: renamed(B, 3), kind: 'structural' }] }]);
    const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1, evidenceId: 1 });
    expect(e.referenceSimilarity).toMatchObject({ status: 'available', identical: 57, compared: 60, percent: 95, changed: { identifier: 3, literal: 0 } });
    expect(e.matchKind).toBe('structural');
  });
});
