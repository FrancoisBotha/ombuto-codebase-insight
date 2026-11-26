// DUPACC-006: historical comparisons across a duplication algorithm or a
// scoring formula change. The trend queries read the methodology each
// snapshot was scored with (report_snapshot.weights_version and the quality
// sub-score's detail.duplication.algorithm_version; a detail without it is a
// legacy snapshot) and, when they differ, return an explicit comparability
// boundary instead of a delta: the affected deltas are null, and duplication
// risks are not listed as new or resolved.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getHealthTrend, getRiskChanges, getChangeSummary } from '../../../../src/main/queries/trendQueries.js';
import { WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const T = 1_700_000_000;
const CURRENT_DETAIL = { duplication: { status: 'complete', algorithm_version: DUPLICATION_VERSION, duplicated_lines: 10, eligible_lines: 100 } };
const LEGACY_DETAIL = { duplicated_lines: 120 }; // written before DUPACC-006: no duplication methodology

describe('trend queries · duplication comparability boundary (DUPACC-006)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  function snapshot(sha, { analysedAt, health, weightsVersion = WEIGHTS_VERSION, quality = 70, complexity = 80, qualityDetail = CURRENT_DETAIL, risks = [] }) {
    db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)').run(sha, 'main', analysedAt - 10, analysedAt);
    db.prepare(`INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count,
      active_author_count, languages, test_file_count, source_file_count, untested_file_count) VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, '{}', 0, 1, 1)`)
      .run(sha, analysedAt, health, weightsVersion);
    const sub = db.prepare('INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, ?, ?, 0.5, ?)');
    sub.run(sha, 'complexity', complexity, '{}');
    if (quality !== null) sub.run(sha, 'quality', quality, JSON.stringify(qualityDetail));
    risks.forEach((r, i) =>
      db.prepare(`INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref)
        VALUES (?, ?, ?, 'medium', ?, 'd', 'file', ?)`).run(sha, i + 1, r.category ?? 'quality', r.title, r.ref ?? 'src/a.js'),
    );
  }

  it('same methodology: deltas are shown and the comparison is comparable', () => {
    snapshot(COMMIT_B, { analysedAt: T, health: 60, quality: 60 });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70, quality: 75 });
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability).toEqual({ comparable: true, boundaries: [] });
    expect(trend.health).toMatchObject({ delta: 10, direction: 'up', comparable: true });
    expect(trend.subscores.find((s) => s.key === 'quality')).toMatchObject({ delta: 15, comparable: true });
  });

  it('a legacy snapshot against a verified one: quality and health are not comparable, other sub-scores still are', () => {
    snapshot(COMMIT_B, { analysedAt: T, health: 50, quality: 40, complexity: 70, qualityDetail: LEGACY_DETAIL });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70, quality: 90, complexity: 75 });
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability.comparable).toBe(false);
    expect(trend.comparability.boundaries).toEqual([
      expect.objectContaining({ kind: 'duplication', previous: 'legacy', current: DUPLICATION_VERSION, reason: expect.stringMatching(/duplication/i) }),
    ]);
    expect(trend.health).toMatchObject({ current: 70, previous: 50, delta: null, direction: null, comparable: false });
    expect(trend.subscores.find((s) => s.key === 'quality')).toMatchObject({ current: 90, previous: 40, delta: null, direction: null, comparable: false });
    expect(trend.subscores.find((s) => s.key === 'complexity')).toMatchObject({ delta: 5, direction: 'up', comparable: true });
  });

  it('duplication unavailable on one side is a boundary too', () => {
    const unavailable = { duplication: { status: 'unavailable', algorithm_version: null, reason: 'reanalysis_required' } };
    snapshot(COMMIT_B, { analysedAt: T, health: 50, qualityDetail: unavailable });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70 });
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability.boundaries[0]).toMatchObject({ kind: 'duplication', previous: 'unavailable', current: DUPLICATION_VERSION });
    expect(trend.health.delta).toBeNull();
  });

  it('a scoring formula change makes every score non-comparable', () => {
    snapshot(COMMIT_B, { analysedAt: T, health: 50, weightsVersion: 'provisional-5', qualityDetail: LEGACY_DETAIL });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70 });
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability.boundaries.map((b) => b.kind)).toEqual(['weights', 'duplication']);
    expect(trend.comparability.boundaries[0]).toMatchObject({ previous: 'provisional-5', current: WEIGHTS_VERSION });
    expect(trend.health.delta).toBeNull();
    for (const s of trend.subscores) expect(s).toMatchObject({ delta: null, comparable: false });
  });

  it('risk changes leave duplication risks out across a duplication boundary and say how many', () => {
    snapshot(COMMIT_B, {
      analysedAt: T,
      health: 50,
      qualityDetail: LEGACY_DETAIL,
      risks: [{ title: '120 duplicated lines in src/a.js' }, { title: 'Cycle', category: 'structure', ref: 'x' }],
    });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70, risks: [{ title: '300 duplicated tokens in src/a.js' }, { title: 'New thing', category: 'structure', ref: 'y' }] });
    const changes = getRiskChanges(db, COMMIT_A);
    expect(changes.newRisks.map((r) => r.title)).toEqual(['New thing']);
    expect(changes.resolvedRisks.map((r) => r.title)).toEqual(['Cycle']);
    expect(changes.comparability).toMatchObject({ comparable: false, excludedRisks: { new: 1, resolved: 1 } });
  });

  it('within one duplication version, duplication risks are compared as usual', () => {
    snapshot(COMMIT_B, { analysedAt: T, health: 50, risks: [{ title: '120 duplicated tokens in src/a.js' }] });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70, risks: [{ title: '300 duplicated tokens in src/a.js' }, { title: '90 duplicated tokens in src/b.js', ref: 'src/b.js' }] });
    const changes = getRiskChanges(db, COMMIT_A);
    expect(changes.newRisks.map((r) => r.title)).toEqual(['90 duplicated tokens in src/b.js']);
    expect(changes.comparability).toMatchObject({ comparable: true, excludedRisks: { new: 0, resolved: 0 } });
  });

  it('the change summary carries no health delta across a boundary', () => {
    snapshot(COMMIT_B, { analysedAt: T, health: 50, qualityDetail: LEGACY_DETAIL });
    snapshot(COMMIT_A, { analysedAt: T + 100, health: 70 });
    expect(getChangeSummary(db, COMMIT_A)).toMatchObject({ hasTrend: true, healthDelta: null, comparable: false });
  });
});
