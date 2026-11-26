// Verified duplication queries and coverage (DUPACC-005). Seeds the stored
// analysis directly (metric_duplication_analysis / _cluster / _instance /
// _evidence and raw_duplication_token) so each test reasons about exact
// values: the query DTO and its caps, legacy-version states, missing stored
// source, ranking, the coverage numerator/denominator, bounded pair evidence
// and the query caches. The real-pipeline fixtures are in
// duplicationCoverage.pipeline.test.js.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as quality from '../../../../src/main/queries/qualityQueries.js';
import {
  getDuplication,
  getDuplicationCoverage,
  getDuplicationEvidence,
  normalizeEvidenceRequest,
  invalidateDuplicationCaches,
  DEFAULT_EVIDENCE_TOKENS,
  MAX_EVIDENCE_TOKENS,
  MAX_EVIDENCE_CHARS,
} from '../../../../src/main/queries/duplicationQueries.js';
import { DUPLICATION_VERSION, DUPLICATION_DEFINITIONS, MIN_MATCHED_TOKENS } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const lines = (n, tag) => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i};`).join('\n') + '\n';
const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

const FILES = [
  { path: 'src/a.js', content: lines(60, 'a') },
  { path: 'src/b.js', content: lines(50, 'b') },
  { path: 'src/c.py', content: lines(20, 'c').replace(/const /g, '') },
  { path: 'tests/a.test.js', content: lines(10, 't') },
  // Outside the eligibility policy: generated (blob flag), vendored (path), unsupported language.
  { path: 'src/gen.js', content: lines(50, 'g'), generated: true },
  { path: 'vendor/lib.js', content: lines(50, 'v') },
  { path: 'docs/notes.md', content: lines(50, 'm') },
];

function seedFiles(db, files = FILES, commitSha = COMMIT_A) {
  seedCommit(db, { commitSha, files, runStatus: null });
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE is_binary = 0 AND language IN ('javascript', 'python')").run();
}

function seedAnalysis(db, over = {}, commitSha = COMMIT_A) {
  const a = { version: DUPLICATION_VERSION, status: 'complete', candidates: 10, verified: 8, skipped: 0, reason: null, ...over };
  db.prepare(`INSERT OR REPLACE INTO metric_duplication_analysis
    (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
    VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`).run(commitSha, a.version, a.status, a.candidates, a.verified, a.skipped, a.reason);
}

/** Offsets [start, end) of lines startLine..endLine of a text. */
function offsetsOf(text, startLine, endLine) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return [starts[startLine - 1], starts[endLine] - 1];
}

/**
 * One stored group: instances[0] is the anchor; every other instance has an
 * evidence row against it with kinds[k - 1] (default exact).
 */
function seedGroup(db, { id, shared = 60, kinds = [], version = DUPLICATION_VERSION, instances, commitSha = COMMIT_A }) {
  const content = (p) => FILES.find((f) => f.path === p)?.content ?? '';
  db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
    VALUES (?, ?, ?, ?, ?, ?)`).run(commitSha, id, version, shared,
    Math.max(...instances.map((i) => i.end - i.start + 1)), instances.length);
  for (const i of instances) {
    // A blob outside the commit's tree (excluded or gone): stored, but no tree entry and no content.
    if (i.blob) db.prepare("INSERT OR IGNORE INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 40, 'parsed')").run(i.blob);
    const [so, eo] = offsetsOf(content(i.path), i.start, i.end);
    db.prepare(`INSERT INTO metric_duplication_instance
      (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(commitSha, id, i.path, i.start, i.end, i.token ?? 0, (i.token ?? 0) + shared, so ?? 0, eo ?? 1);
  }
  const [anchor, ...members] = instances;
  members.forEach((m, k) => {
    db.prepare(`INSERT INTO metric_duplication_evidence
      (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
       anchor_start, member_start, shared_tokens, match_kind, identifier_map, literal_changes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(commitSha, id, k + 1, version, anchor.path, m.path,
      anchor.blob ?? blob(anchor.path), m.blob ?? blob(m.path), anchor.token ?? 0, m.token ?? 0, Math.max(shared, 50),
      kinds[k] ?? 'exact', JSON.stringify(m.identifierMap ?? { x: 'x' }), JSON.stringify(m.literalChanges ?? []));
  });
}

/** raw_duplication_token rows for a blob: one identifier token per line. */
function seedTokens(db, p, count, { rename = null } = {}) {
  const text = FILES.find((f) => f.path === p).content;
  const ins = db.prepare(`INSERT INTO raw_duplication_token
    (blob_sha, algorithm_version, token_index, kind, text, start_offset, end_offset, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const textLines = text.split('\n');
  let offset = 0;
  for (let k = 0; k < count; k++) {
    const line = textLines[k];
    const word = line.split(' ')[1];
    const start = offset + line.indexOf(word);
    ins.run(blob(p), DUPLICATION_VERSION, k, k % 2 ? 'literal' : 'identifier', rename && k % 2 === 0 ? `${rename}${k}` : word,
      start, start + word.length, k + 1, k + 1);
    offset += line.length + 1;
  }
}

/** Counts executions of statements that read raw_blob_content's content column. */
function spyOnSourceReads(db) {
  const original = db.prepare;
  const spy = { sourceReads: 0, clusterQueries: 0 };
  db.prepare = function prepare(sql, ...rest) {
    const stmt = original.call(this, sql, ...rest);
    const readsContent = /SELECT\s+content\s+FROM\s+raw_blob_content/i.test(sql);
    const readsClusters = /FROM\s+metric_duplication_cluster/i.test(sql);
    if (readsContent || readsClusters) {
      for (const m of ['get', 'all', 'iterate']) {
        const fn = stmt[m].bind(stmt);
        stmt[m] = (...args) => {
          if (readsContent) spy.sourceReads++;
          if (readsClusters) spy.clusterQueries++;
          return fn(...args);
        };
      }
    }
    return stmt;
  };
  return { spy, restore: () => (db.prepare = original) };
}

describe('duplication queries (DUPACC-005)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  describe('getDuplication DTO', () => {
    it('returns persisted match type, common token size, instance spans, version, completeness and counts', () => {
      seedFiles(db);
      seedAnalysis(db, { status: 'incomplete', reason: 'candidate_budget', candidates: 40, verified: 30, skipped: 7 });
      seedGroup(db, { id: 1, shared: 80, kinds: ['structural'], instances: [
        { path: 'src/a.js', start: 1, end: 9, token: 0 },
        { path: 'src/b.js', start: 2, end: 10, token: 4, identifierMap: { a0: 'b1', a1: 'b2' } },
      ] });
      const d = getDuplication(db, COMMIT_A);
      expect(d).toMatchObject({
        commitSha: COMMIT_A, available: true, algorithmVersion: DUPLICATION_VERSION, status: 'incomplete', incomplete: true,
        reason: 'candidate_budget', candidates: 40, verified: 30, skipped: 7, total: 1, returned: 1, capped: false,
        limit: quality.DEFAULT_QUALITY_LIMIT, maxLimit: quality.MAX_QUALITY_LIMIT,
      });
      expect(d.definitions).toEqual(DUPLICATION_DEFINITIONS);
      const [c] = d.clusters;
      expect(c).toMatchObject({ clusterId: 1, rank: 1, kind: 'structural', verifiedMatchKind: 'structural', evidenceStatus: 'available',
        missingSourceCount: 0, sharedTokens: 80, tokenCount: 80, duplicatedTokens: 80, lineCount: 9, instanceCount: 2 });
      expect(c).not.toHaveProperty('similarity');
      expect(c.instances).toEqual([
        expect.objectContaining({ path: 'src/a.js', role: 'anchor', evidenceId: null, matchKind: null, blobSha: blob('src/a.js'),
          startLine: 1, endLine: 9, lines: 9, startToken: 0, endToken: 80, tokenCount: 80, source: 'available' }),
        expect.objectContaining({ path: 'src/b.js', role: 'member', evidenceId: 1, matchKind: 'structural', blobSha: blob('src/b.js'),
          startLine: 2, endLine: 10, startToken: 4, endToken: 84, tokenCount: 80, source: 'available' }),
      ]);
      for (const i of c.instances) {
        expect(Number.isInteger(i.startOffset)).toBe(true);
        expect(i.endOffset).toBeGreaterThan(i.startOffset);
      }
    });

    it('classifies the group by the weakest member evidence, never by a token-overlap score', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, kinds: ['exact', 'changed_literal'], instances: [
        { path: 'src/a.js', start: 1, end: 6 }, { path: 'src/b.js', start: 1, end: 6 }, { path: 'tests/a.test.js', start: 1, end: 6 }] });
      seedGroup(db, { id: 2, kinds: ['exact'], instances: [{ path: 'src/a.js', start: 20, end: 26, token: 200 }, { path: 'src/b.js', start: 20, end: 26, token: 200 }] });
      const by = Object.fromEntries(getDuplication(db, COMMIT_A).clusters.map((c) => [c.clusterId, c]));
      expect(by[1].kind).toBe('changed_literal');
      expect(by[2].kind).toBe('exact');
      // The Dice helper is gone from the query module: it cannot classify anything.
      expect(quality.tokenSimilarity).toBeUndefined();
      expect(quality.codeTokens).toBeUndefined();
    });

    it('caps the returned groups explicitly and reports returned / total', () => {
      seedFiles(db);
      seedAnalysis(db);
      for (let id = 1; id <= 5; id++) seedGroup(db, { id, instances: [{ path: 'src/a.js', start: id, end: id + 5, token: id * 100 }, { path: 'src/b.js', start: id, end: id + 5, token: id * 100 }] });
      const d = getDuplication(db, COMMIT_A, { limit: 2 });
      expect(d).toMatchObject({ total: 5, returned: 2, capped: true, limit: 2, incomplete: false });
      expect(d.clusters).toHaveLength(2);
      expect(getDuplication(db, COMMIT_A, { limit: 10_000 }).limit).toBe(quality.MAX_QUALITY_LIMIT);
      expect(getDuplication(db, COMMIT_A, { limit: 5 })).toMatchObject({ total: 5, returned: 5, capped: false });
    });

    it('ranks by verified duplicated size (shared tokens × (copies − 1)) with deterministic ties', () => {
      seedFiles(db);
      seedAnalysis(db);
      const two = (id, shared, extra = []) => seedGroup(db, { id, shared, instances: [
        { path: 'src/a.js', start: id, end: id + 5, token: id * 1000 }, { path: 'src/b.js', start: id, end: id + 5, token: id * 1000 }, ...extra] });
      two(1, 60); // 60
      two(2, 100); // 100
      two(3, 55, [{ path: 'tests/a.test.js', start: 1, end: 3, token: 3000 }]); // 110 (long physical spans do not matter)
      two(4, 60); // tie with 1
      two(5, 50, [{ path: 'tests/a.test.js', start: 4, end: 9, token: 5000 }]); // 100, tie with 2 but fewer shared tokens
      const d = getDuplication(db, COMMIT_A);
      expect(d.clusters.map((c) => [c.clusterId, c.duplicatedTokens])).toEqual([[3, 110], [2, 100], [5, 100], [1, 60], [4, 60]]);
      expect(d.clusters.map((c) => c.rank)).toEqual([1, 2, 3, 4, 5]);
      expect(d.definitions.ranking).toMatch(/shared tokens/i);
    });

    it('exposes the percentage, threshold and match-type definitions for consumers', () => {
      expect(DUPLICATION_DEFINITIONS).toMatchObject({ algorithmVersion: DUPLICATION_VERSION, minMatchedTokens: MIN_MATCHED_TOKENS, includesTests: true });
      expect(DUPLICATION_DEFINITIONS.percentage.numerator).toMatch(/once per path/i);
      expect(DUPLICATION_DEFINITIONS.percentage.denominator).toMatch(/eligib/i);
      expect(Object.keys(DUPLICATION_DEFINITIONS.matchKinds).sort()).toEqual(['changed_literal', 'exact', 'structural', 'unavailable']);
      expect(DUPLICATION_DEFINITIONS.matchKinds.exact).toMatch(/ordered/i);
      expect(Object.isFrozen(DUPLICATION_DEFINITIONS)).toBe(true);
    });
  });

  describe('legacy-version and unavailable states', () => {
    const legacyRows = () => {
      seedFiles(db);
      // Pre-DUPACC rows: default 'legacy' version, line spans only.
      db.prepare('INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, line_count, instance_count) VALUES (?, 1, 7, 2)').run(COMMIT_A);
      db.prepare('INSERT INTO metric_duplication_instance (commit_sha, cluster_id, path, start_line, end_line) VALUES (?, 1, ?, 1, 7)').run(COMMIT_A, 'src/a.js');
      db.prepare('INSERT INTO metric_duplication_instance (commit_sha, cluster_id, path, start_line, end_line) VALUES (?, 1, ?, 1, 7)').run(COMMIT_A, 'src/b.js');
    };

    it('reports reanalysis_required, no groups and zero coverage for legacy rows without an analysis record', () => {
      legacyRows();
      const d = getDuplication(db, COMMIT_A);
      expect(d).toMatchObject({ available: false, algorithmVersion: null, reason: 'reanalysis_required', incomplete: true, total: 0, returned: 0, capped: false, clusters: [] });
      const c = getDuplicationCoverage(db, COMMIT_A);
      expect(c).toMatchObject({ available: false, reason: 'reanalysis_required', clusters: 0, instances: 0, duplicatedLines: 0 });
    });

    it('treats an analysis recorded by another algorithm version the same way', () => {
      legacyRows();
      seedAnalysis(db, { version: 'duplication-v0' });
      expect(getDuplication(db, COMMIT_A)).toMatchObject({ available: false, reason: 'reanalysis_required', clusters: [] });
      expect(getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 })).toMatchObject({ available: false, found: false, reason: 'reanalysis_required' });
    });

    it('ignores legacy group rows that sit beside a current analysis', () => {
      legacyRows();
      seedAnalysis(db);
      seedGroup(db, { id: 2, instances: [{ path: 'src/a.js', start: 20, end: 25, token: 300 }, { path: 'src/b.js', start: 20, end: 25, token: 300 }] });
      const d = getDuplication(db, COMMIT_A);
      expect(d.clusters.map((c) => c.clusterId)).toEqual([2]);
      expect(d.total).toBe(1);
      expect(getDuplicationCoverage(db, COMMIT_A)).toMatchObject({ clusters: 1, instances: 2, duplicatedLines: 12 });
    });

    it('answers an empty, available envelope for a complete analysis without groups', () => {
      seedFiles(db);
      seedAnalysis(db);
      expect(getDuplication(db, COMMIT_A)).toMatchObject({ available: true, incomplete: false, total: 0, returned: 0, clusters: [] });
    });

    it('answers unavailable for a commit with nothing analysed', () => {
      expect(getDuplication(db, COMMIT_B)).toMatchObject({ commitSha: COMMIT_B, available: false, clusters: [], total: 0 });
      expect(getDuplicationCoverage(db, COMMIT_B)).toMatchObject({ available: false, duplicatedLines: 0, totalLines: 0, share: 0 });
    });
  });

  describe('missing stored source', () => {
    it('marks an instance without stored content as unavailable evidence, never exact', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, kinds: ['exact'], instances: [{ path: 'src/a.js', start: 1, end: 6 }, { path: 'src/b.js', start: 1, end: 6 }] });
      db.prepare('DELETE FROM raw_blob_content WHERE blob_sha = ?').run(blob('src/b.js'));
      const [c] = getDuplication(db, COMMIT_A).clusters;
      expect(c).toMatchObject({ kind: 'unavailable', verifiedMatchKind: 'exact', evidenceStatus: 'unavailable', missingSourceCount: 1 });
      expect(c.instances.map((i) => i.source)).toEqual(['available', 'unavailable']);
    });

    it('keeps a group whose every source is missing unavailable (no 100% fallback)', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, kinds: ['exact'], instances: [{ path: 'src/a.js', start: 1, end: 6 }, { path: 'src/b.js', start: 1, end: 6 }] });
      db.prepare('DELETE FROM raw_blob_content').run();
      const [c] = getDuplication(db, COMMIT_A).clusters;
      expect(c).toMatchObject({ kind: 'unavailable', evidenceStatus: 'unavailable', missingSourceCount: 2 });
      expect(JSON.stringify(c)).not.toMatch(/100/);
      const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1, evidenceId: 1 });
      expect(e).toMatchObject({ found: true, kind: 'unavailable', matchKind: 'exact' });
      expect(e.anchor).toMatchObject({ source: 'unavailable', text: null });
      expect(e.member).toMatchObject({ source: 'unavailable', text: null });
    });

    it('marks an instance whose path is not in the analysed tree as unavailable', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 6 }, { path: 'src/gone.js', start: 1, end: 6, blob: 'f'.repeat(40) }] });
      const [c] = getDuplication(db, COMMIT_A).clusters;
      expect(c.kind).toBe('unavailable');
      expect(c.instances.find((i) => i.path === 'src/gone.js').source).toBe('unavailable');
    });

    it('treats a group without any evidence row as unavailable', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 6 }, { path: 'src/b.js', start: 1, end: 6 }] });
      db.prepare('DELETE FROM metric_duplication_evidence').run();
      expect(getDuplication(db, COMMIT_A).clusters[0]).toMatchObject({ kind: 'unavailable', verifiedMatchKind: null });
    });
  });

  describe('coverage accounting', () => {
    it('unions verified covered lines once per path over the eligible denominator', () => {
      seedFiles(db);
      seedAnalysis(db);
      // a.js 1-10 and 5-14 overlap (counted once: 14 lines); b.js 1-10; a test file 1-5 (tests are included).
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 10, token: 0 }, { path: 'src/b.js', start: 1, end: 10, token: 0 }] });
      seedGroup(db, { id: 2, instances: [{ path: 'src/a.js', start: 5, end: 14, token: 30 }, { path: 'tests/a.test.js', start: 1, end: 5, token: 0 }] });
      const c = getDuplicationCoverage(db, COMMIT_A);
      expect(c).toMatchObject({ available: true, clusters: 2, instances: 4, duplicatedLines: 14 + 10 + 5, includesTests: true, outOfScopeInstances: 0 });
      // Eligible: a.js 60, b.js 50, c.py 20, a.test.js 10. Not gen.js, vendor/lib.js or notes.md.
      expect(c).toMatchObject({ totalLines: 140, eligibleFiles: 4 });
      expect(c.share).toBeCloseTo(29 / 140);
      expect(c.definition).toEqual(DUPLICATION_DEFINITIONS.percentage);
    });

    it('counts adjacent spans without double counting the shared boundary', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 6, token: 0 }, { path: 'src/a.js', start: 6, end: 11, token: 60 }] });
      expect(getDuplicationCoverage(db, COMMIT_A).duplicatedLines).toBe(11);
    });

    it('leaves instances outside the eligibility policy out of the numerator (excluded, generated, vendored)', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [
        { path: 'src/a.js', start: 1, end: 6 },
        { path: 'src/gen.js', start: 1, end: 40 },
        { path: 'vendor/lib.js', start: 1, end: 40 },
        { path: 'src/excluded.js', start: 1, end: 40, blob: 'e'.repeat(40) }, // excluded: no tree entry
      ] });
      const c = getDuplicationCoverage(db, COMMIT_A);
      expect(c).toMatchObject({ duplicatedLines: 6, totalLines: 140, outOfScopeInstances: 3 });
      expect(c.duplicatedLines).toBeLessThanOrEqual(c.totalLines);
    });

    it('does not count unverified spans (no token range) as covered lines', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 6 }, { path: 'src/b.js', start: 1, end: 6 }] });
      db.prepare('UPDATE metric_duplication_instance SET start_token = -1, end_token = NULL WHERE path = ?').run('src/b.js');
      expect(getDuplicationCoverage(db, COMMIT_A)).toMatchObject({ duplicatedLines: 6, outOfScopeInstances: 1 });
    });

    it('counts a blob shared by two paths once per path in both numerator and denominator', () => {
      const shared = fakeBlobSha('shared');
      const files = [{ path: 'src/x.js', content: lines(12, 's'), sha: shared }, { path: 'lib/x.js', content: lines(12, 's'), sha: shared }];
      seedFiles(db, files);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'lib/x.js', start: 1, end: 12, blob: shared }, { path: 'src/x.js', start: 1, end: 12, blob: shared }] });
      const c = getDuplicationCoverage(db, COMMIT_A);
      expect(c).toMatchObject({ duplicatedLines: 24, totalLines: 24, eligibleFiles: 2, share: 1 });
    });

    it('answers a zero share, not NaN, for an empty denominator', () => {
      seedFiles(db, [{ path: 'docs/a.md', content: '# a\n' }, { path: 'src/gen.js', content: lines(5, 'g'), generated: true }]);
      seedAnalysis(db);
      const c = getDuplicationCoverage(db, COMMIT_A);
      expect(c).toMatchObject({ available: true, duplicatedLines: 0, totalLines: 0, eligibleFiles: 0, share: 0 });
    });

    it('feeds the Code Quality stat strip from the same accounting', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 10 }, { path: 'src/b.js', start: 1, end: 10 }] });
      const s = quality.getQualityStats(db, COMMIT_A);
      expect(s.duplication).toMatchObject({ clusters: 1, instances: 2, duplicatedLines: 20, totalLines: 140, includesTests: true });
      expect(s.duplication.share).toBeCloseTo(20 / 140);
      expect(s.counts.duplication).toBe(1);
    });
  });

  describe('getDuplicationEvidence (bounded pair evidence)', () => {
    function seedPair() {
      seedFiles(db);
      seedAnalysis(db);
      seedTokens(db, 'src/a.js', 50);
      seedTokens(db, 'src/b.js', 50, { rename: 'r' });
      seedGroup(db, { id: 1, shared: 50, kinds: ['changed_literal'], instances: [
        { path: 'src/a.js', start: 1, end: 50, token: 0 },
        { path: 'src/b.js', start: 1, end: 50, token: 0, identifierMap: { a0: 'r0', a2: 'r2', keep: 'keep' },
          literalChanges: [{ anchorToken: 1, memberToken: 1, before: '1', after: '2' }] },
      ] });
    }

    it('returns both sides from stored source with matched offsets, identifier and literal changes', () => {
      seedPair();
      const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1, evidenceId: 1 });
      expect(e).toMatchObject({ available: true, found: true, clusterId: 1, evidenceId: 1, matchKind: 'changed_literal', kind: 'changed_literal', sharedTokens: 50 });
      const a = FILES[0].content;
      expect(e.anchor).toMatchObject({ path: 'src/a.js', blobSha: blob('src/a.js'), source: 'available', startLine: 1, textStartLine: 1, textTruncated: false });
      expect(e.anchor.text.slice(e.anchor.matchStart, e.anchor.matchEnd)).toBe(a.slice(e.anchor.startOffset, e.anchor.endOffset));
      expect(e.identifierChanges).toMatchObject({ total: 2, returned: 2, capped: false });
      expect(e.identifierChanges.items).toEqual([{ from: 'a0', to: 'r0' }, { from: 'a2', to: 'r2' }]);
      expect(e.literalChanges).toMatchObject({ total: 1, returned: 1, capped: false });
      expect(e.tokens).toMatchObject({ status: 'available', total: 50, returned: 50, capped: false });
      expect(e.tokens.pairs[0]).toMatchObject({ index: 0, change: 'identifier', anchor: { text: 'a0' }, member: { text: 'r0' } });
      expect(e.tokens.pairs[1].change).toBe('literal');
    });

    it('defaults to the first evidence row and validates the request', () => {
      seedPair();
      expect(getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 }).evidenceId).toBe(1);
      expect(getDuplicationEvidence(db, COMMIT_A, { clusterId: 9 })).toMatchObject({ available: true, found: false });
      expect(() => normalizeEvidenceRequest({})).toThrow(TypeError);
      expect(() => normalizeEvidenceRequest({ clusterId: 1.5 })).toThrow(TypeError);
      expect(normalizeEvidenceRequest({ clusterId: 2 })).toEqual({ clusterId: 2, evidenceId: null, maxTokens: DEFAULT_EVIDENCE_TOKENS, maxChars: expect.any(Number) });
      expect(normalizeEvidenceRequest({ clusterId: 2, evidenceId: 3, maxTokens: 1e9, maxChars: 1e12 })).toMatchObject({ evidenceId: 3, maxTokens: MAX_EVIDENCE_TOKENS, maxChars: MAX_EVIDENCE_CHARS });
    });

    it('bounds tokens and text and says so', () => {
      seedPair();
      const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1, maxTokens: 5, maxChars: 40 });
      expect(e.tokens).toMatchObject({ returned: 5, capped: true });
      expect(e.tokens.pairs).toHaveLength(5);
      expect(e.caps).toEqual({ maxTokens: 5, maxChars: 40 });
      expect(e.anchor.text.length).toBeLessThanOrEqual(40);
      expect(e.anchor.textTruncated).toBe(true);
      expect(e.identifierChanges).toMatchObject({ total: 2, returned: 2 });
    });

    it('reads the analysed revision from the database, never the working tree', () => {
      seedPair();
      const before = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 });
      fs.mkdirSync(path.join(t.repoPath, 'src'), { recursive: true });
      fs.writeFileSync(path.join(t.repoPath, 'src/a.js'), 'edited in the working tree\n');
      invalidateDuplicationCaches();
      expect(getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 })).toEqual(before);
      expect(before.anchor.text).not.toMatch(/edited/);
    });

    it('reports token evidence as unavailable when the stored tokens are gone', () => {
      seedPair();
      db.prepare('DELETE FROM raw_duplication_token').run();
      const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 });
      expect(e.tokens).toMatchObject({ status: 'unavailable', returned: 0, pairs: [] });
      expect(e.anchor.source).toBe('available');
    });
  });

  describe('caches', () => {
    it('reuses source and results across calls and drops them when the data changes (reanalysis)', () => {
      seedFiles(db);
      seedAnalysis(db);
      seedTokens(db, 'src/a.js', 10);
      seedTokens(db, 'src/b.js', 10);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 10 }, { path: 'src/b.js', start: 1, end: 10 }] });
      const { spy, restore } = spyOnSourceReads(db);
      try {
        const first = getDuplication(db, COMMIT_A);
        getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 });
        const reads = spy.sourceReads;
        const queries = spy.clusterQueries;
        expect(reads).toBe(2);
        // Second view open: cached results and cached source, no verification and no source reads.
        expect(getDuplication(db, COMMIT_A)).toEqual(first);
        getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 });
        expect(spy.sourceReads).toBe(reads);
        expect(spy.clusterQueries).toBe(queries);

        // Reanalysis rewrites the analysis: the caches see it without an explicit call.
        db.prepare("UPDATE metric_duplication_analysis SET status = 'incomplete', reason = 'grouping_budget', skipped_count = 1").run();
        expect(getDuplication(db, COMMIT_A)).toMatchObject({ incomplete: true, reason: 'grouping_budget' });
        expect(spy.clusterQueries).toBeGreaterThan(queries);
        getDuplicationEvidence(db, COMMIT_A, { clusterId: 1 });
        expect(spy.sourceReads).toBe(reads + 2);

        // And an explicit invalidation (run completed) drops them too.
        invalidateDuplicationCaches();
        const q2 = spy.clusterQueries;
        getDuplication(db, COMMIT_A);
        expect(spy.clusterQueries).toBeGreaterThan(q2);
      } finally {
        restore();
      }
    });

    it('sees a reanalysis written through another connection', async () => {
      seedFiles(db);
      seedAnalysis(db);
      seedGroup(db, { id: 1, instances: [{ path: 'src/a.js', start: 1, end: 10 }, { path: 'src/b.js', start: 1, end: 10 }] });
      const { openInsightDb } = await import('../../../../src/shared/db/insightDb.js');
      const reader = openInsightDb(t.repoPath, { userDataPath: t.userDataPath, readonly: true });
      try {
        expect(getDuplication(reader, COMMIT_A).total).toBe(1);
        seedGroup(db, { id: 2, instances: [{ path: 'src/a.js', start: 20, end: 25, token: 500 }, { path: 'src/b.js', start: 20, end: 25, token: 500 }] });
        expect(getDuplication(reader, COMMIT_A).total).toBe(2);
      } finally {
        reader.close();
      }
    });
  });
});
