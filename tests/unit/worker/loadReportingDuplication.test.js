// DUPACC-006: the report layer consumes duplication through the verified
// query contract (DUPACC-005). The quality sub-score's duplication part uses
// the Code Quality coverage numbers (getDuplicationCoverage: verified spans
// once per path over the eligible lines, tests included); duplication risks
// rank verified groups by shared tokens and describe their stored match kind,
// never "the same lines" for a structural, changed-literal or unavailable
// match; legacy or unavailable analyses are shown as unavailable, never as a
// clean zero; a reanalysis rewrites the report rows.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import {
  LARGE_DUPLICATE_TOKENS,
  DUPLICATION_REDUNDANT_TOKENS,
  duplicationSeverity,
} from '../../../src/worker/report/providers.js';
import { QUALITY_LIMITS, QUALITY_PARTS, WEIGHTS_VERSION, qualityScore } from '../../../src/shared/report/healthScore.js';
import { getDuplication, getDuplicationCoverage } from '../../../src/main/queries/duplicationQueries.js';
import { DUPLICATION_VERSION } from '../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const T = 1_700_000_000;
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i};`).join('\n') + '\n';
const FILES = [
  { path: 'src/app.js', content: lines(60, 'a') },
  { path: 'src/b.js', content: lines(50, 'b') },
  { path: 'tests/b.test.js', content: lines(10, 't') },
  { path: 'README.md', content: 'readme\n' },
];
const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
const round1 = (x) => Math.round(x * 10) / 10;

describe('load_reporting · verified duplication semantics (DUPACC-006)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE language = 'javascript'").run();
    const r = runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T },
    });
    expect(r.status).toBe('done');
    clearDuplication();
  });
  afterEach(() => t.cleanup());

  function clearDuplication() {
    for (const table of ['metric_duplication_evidence', 'metric_duplication_instance', 'metric_duplication_cluster', 'metric_duplication_analysis']) {
      db.prepare(`DELETE FROM ${table} WHERE commit_sha = ?`).run(COMMIT_A);
    }
  }
  function seedAnalysis({ version = DUPLICATION_VERSION, status = 'complete', reason = null, skipped = 0 } = {}) {
    db.prepare(`INSERT OR REPLACE INTO metric_duplication_analysis
      (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
      VALUES (?, ?, ?, 4, 2, ?, 0, 0, ?)`).run(COMMIT_A, version, status, skipped, reason);
  }
  /** instances[0] is the anchor; each member gets an evidence row with kinds[k - 1] (default exact). */
  function seedGroup({ id, shared, kinds = [], version = DUPLICATION_VERSION, instances }) {
    db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
      VALUES (?, ?, ?, ?, ?, ?)`).run(COMMIT_A, id, version, shared, Math.max(...instances.map((i) => i.end - i.start + 1)), instances.length);
    for (const i of instances) {
      db.prepare(`INSERT INTO metric_duplication_instance
        (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(COMMIT_A, id, i.path, i.start, i.end, i.token ?? 0, (i.token ?? 0) + shared, 0, 1);
    }
    const [anchor, ...members] = instances;
    members.forEach((m, k) => {
      db.prepare(`INSERT INTO metric_duplication_evidence
        (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
         anchor_start, member_start, shared_tokens, match_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(COMMIT_A, id, k + 1, version, anchor.path, m.path, blob(anchor.path), blob(m.path), anchor.token ?? 0, m.token ?? 0, Math.max(50, shared), kinds[k] ?? 'exact');
    });
  }
  /** A legacy (pre-verification) cluster: algorithm_version 'legacy', no evidence. */
  function seedLegacyCluster(id, lineCount, paths) {
    db.prepare('INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, line_count, instance_count) VALUES (?, ?, ?, ?)').run(COMMIT_A, id, lineCount, paths.length);
    for (const p of paths) {
      db.prepare('INSERT INTO metric_duplication_instance (commit_sha, cluster_id, path, start_line, end_line) VALUES (?, ?, ?, 1, ?)').run(COMMIT_A, id, p, lineCount);
    }
  }
  const runLoad = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
  const quality = () => {
    const row = db.prepare("SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = 'quality'").get(COMMIT_A);
    return { ...row, detail: JSON.parse(row.detail) };
  };
  const dupRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'quality' AND title LIKE '%duplicated%' ORDER BY rank").all(COMMIT_A);

  describe('quality sub-score', () => {
    it('uses the Code Quality coverage numerator, denominator and test scope, and records the algorithm version', () => {
      seedAnalysis();
      seedGroup({ id: 1, shared: 300, instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
      seedGroup({ id: 2, shared: 80, instances: [{ path: 'src/app.js', start: 20, end: 40, token: 400 }, { path: 'tests/b.test.js', start: 1, end: 10 }] });
      runLoad();
      const cov = getDuplicationCoverage(db, COMMIT_A);
      expect(cov.available).toBe(true);
      const { detail } = quality();
      expect(detail.duplication).toEqual({
        status: 'complete',
        algorithm_version: DUPLICATION_VERSION,
        reason: null,
        duplicated_lines: cov.duplicatedLines,
        eligible_lines: cov.totalLines,
        share: Math.round(cov.share * 1000) / 1000,
        includes_tests: true,
      });
      // 40 + 30 + 10 verified lines once per path, over 60 + 50 + 10 eligible lines (README is not eligible).
      expect(cov.duplicatedLines).toBe(80);
      expect(cov.totalLines).toBe(120);
      expect(detail.duplicated_lines).toBe(80);
      expect(detail.parts.duplication).toBe(round1(Math.max(0, 100 * (1 - cov.share / QUALITY_LIMITS.duplication))));
    });

    it('a legacy-only analysis leaves duplication unavailable: no part, no zero claim, the other parts renormalised', () => {
      seedLegacyCluster(1, 40, ['src/app.js', 'src/b.js']);
      runLoad();
      const { detail, score } = quality();
      expect(detail.duplication).toMatchObject({ status: 'unavailable', algorithm_version: null, reason: 'reanalysis_required', duplicated_lines: null });
      expect(detail.duplicated_lines).toBeNull();
      expect(detail.parts.duplication).toBeNull();
      expect(detail.part_weights).not.toHaveProperty('duplication');
      // The antipatterns part is left out too when no rule is at default (XLAP-026).
      const others = Object.entries(QUALITY_PARTS).filter(([k]) => k !== 'duplication' && detail.parts[k] !== null);
      const total = others.reduce((n, [, w]) => n + w, 0);
      expect(score).toBeCloseTo(others.reduce((n, [k, w]) => n + (detail.parts[k] * w) / total, 0), 0);
      expect(dupRisks()).toEqual([]);
    });

    it('an analysis from another algorithm version is unavailable too, and its rows never count', () => {
      seedAnalysis({ version: 'duplication-v0' });
      seedGroup({ id: 1, shared: 300, version: 'duplication-v0', instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
      runLoad();
      expect(quality().detail.duplication.status).toBe('unavailable');
      expect(dupRisks()).toEqual([]);
    });

    it('marks an incomplete discovery as incomplete', () => {
      seedAnalysis({ status: 'incomplete', reason: 'budget_exhausted', skipped: 3 });
      runLoad();
      expect(quality().detail.duplication).toMatchObject({ status: 'incomplete', reason: 'budget_exhausted', algorithm_version: DUPLICATION_VERSION });
      expect(quality().detail.parts.duplication).toBe(100);
    });

    it('qualityScore never infers duplication from a bare line count', () => {
      const base = { sourceFiles: 4, testFiles: 4, untestedFiles: 0, sourceLoc: 400 };
      const bare = qualityScore({ ...base, duplicatedLines: 300 });
      expect(bare.detail.parts.duplication).toBeNull();
      expect(bare.detail.duplication.status).toBe('unavailable');
      const verified = qualityScore({
        ...base,
        antipatterns: {},
        duplication: { available: true, status: 'complete', algorithmVersion: DUPLICATION_VERSION, duplicatedLines: 100, totalLines: 400 },
      });
      expect(verified.detail.parts.duplication).toBe(round1(100 * (1 - 0.25 / QUALITY_LIMITS.duplication)));
      expect(verified.detail.part_weights).toEqual({ ...QUALITY_PARTS });
    });

    it('the scoring formula id changed with the duplication semantics', () => {
      expect(WEIGHTS_VERSION).not.toBe('provisional-5');
      runLoad();
      expect(db.prepare('SELECT weights_version FROM report_snapshot WHERE commit_sha = ?').pluck().get(COMMIT_A)).toBe(WEIGHTS_VERSION);
    });
  });

  describe('duplication risks', () => {
    it('severity grows with redundant verified tokens', () => {
      expect(duplicationSeverity(LARGE_DUPLICATE_TOKENS, 2)).toBe('low');
      expect(duplicationSeverity(DUPLICATION_REDUNDANT_TOKENS.medium / 2, 3)).toBe('medium');
      expect(duplicationSeverity(DUPLICATION_REDUNDANT_TOKENS.high, 2)).toBe('high');
    });

    it('one risk per large verified group, by shared tokens, with the query match kind', () => {
      seedAnalysis();
      seedGroup({ id: 1, shared: 300, instances: [{ path: 'src/b.js', start: 2, end: 31 }, { path: 'src/app.js', start: 10, end: 40 }] });
      seedGroup({ id: 2, shared: LARGE_DUPLICATE_TOKENS - 1, instances: [{ path: 'src/app.js', start: 41, end: 60, token: 600 }, { path: 'src/b.js', start: 35, end: 50, token: 700 }] });
      runLoad();
      const risks = dupRisks();
      expect(risks).toHaveLength(1);
      const [r] = risks;
      expect(getDuplication(db, COMMIT_A).clusters[0]).toMatchObject({ clusterId: 1, kind: 'exact' });
      expect(r).toMatchObject({ severity: duplicationSeverity(300, 2), target_kind: 'file', target_ref: 'src/app.js' });
      expect(r.title).toBe('300 duplicated tokens in src/app.js and 1 other file');
      expect(r.detail).toMatch(/exact/i);
      expect(r.detail).toContain('src/app.js:10-40');
      expect(r.detail).toContain('src/b.js:2-31');
      expect(r.detail).toMatch(/2 places/);
    });

    it.each([
      ['structural', /structur/i],
      ['changed_literal', /changed literal/i],
    ])('a %s group is never described as exact or identical', (kind, pattern) => {
      seedAnalysis();
      seedGroup({ id: 1, shared: 300, kinds: [kind], instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
      runLoad();
      const [r] = dupRisks();
      expect(getDuplication(db, COMMIT_A).clusters[0].kind).toBe(kind);
      expect(r.detail).toMatch(pattern);
      expect(r.detail).not.toMatch(/exact|identical|the same \d+ lines/i);
    });

    it('missing stored source makes the match type unavailable, never exact', () => {
      seedAnalysis();
      seedGroup({ id: 1, shared: 300, instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
      db.prepare('DELETE FROM raw_blob_content WHERE blob_sha = ?').run(blob('src/b.js'));
      runLoad();
      const [r] = dupRisks();
      expect(getDuplication(db, COMMIT_A).clusters[0].kind).toBe('unavailable');
      expect(r.detail).toMatch(/unavailable/i);
      expect(r.detail).not.toMatch(/exact|identical/i);
    });

    it('an incomplete discovery is stated in the risk detail', () => {
      seedAnalysis({ status: 'incomplete', reason: 'budget_exhausted', skipped: 2 });
      seedGroup({ id: 1, shared: 300, instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
      runLoad();
      expect(dupRisks()[0].detail).toMatch(/incomplete/i);
    });

    it('legacy clusters beside a current analysis produce no risk', () => {
      seedAnalysis();
      seedLegacyCluster(5, 80, ['src/app.js', 'src/b.js']);
      runLoad();
      expect(dupRisks()).toEqual([]);
    });
  });

  it('a reanalysis rewrites the score and risks; the legacy snapshot does not adopt verified semantics', () => {
    seedLegacyCluster(1, 40, ['src/app.js', 'src/b.js']);
    runLoad();
    expect(quality().detail.duplication.status).toBe('unavailable');
    expect(getDuplicationCoverage(db, COMMIT_A).available).toBe(false);

    clearDuplication();
    seedAnalysis();
    seedGroup({ id: 1, shared: 300, instances: [{ path: 'src/app.js', start: 1, end: 30 }, { path: 'src/b.js', start: 1, end: 30 }] });
    runLoad();
    const cov = getDuplicationCoverage(db, COMMIT_A);
    expect(cov.available).toBe(true);
    expect(quality().detail.duplication).toMatchObject({ status: 'complete', duplicated_lines: cov.duplicatedLines, eligible_lines: cov.totalLines });
    expect(dupRisks()).toHaveLength(1);
  });
});
