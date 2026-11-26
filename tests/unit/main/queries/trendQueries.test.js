// Trend and delta queries (TREND-005, FR-089, FR-090): the previous snapshot
// with health-score and sub-score deltas, new and resolved risks, per-function
// complexity deltas (the Rising filter) and the per-repo change summary for
// Welcome recent rows. Fixture databases seeded with the shared helpers and
// report_* rows written directly, so each delta is known exactly.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  findPreviousSnapshot,
  getHealthTrend,
  getRiskChanges,
  getComplexityDeltas,
  getChangeSummary,
} from '../../../../src/main/queries/trendQueries.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, fakeBlobSha } from './seedInsightDb.js';

const T = 1_700_000_000;
const OLD = '1'.repeat(40);
const NEW = '2'.repeat(40);
const OTHER = '3'.repeat(40);

function seedSnapshot(db, sha, { analysedAt, committedAt = analysedAt - 50, branch = 'main', files = [{ path: 'src/a.js', lines: 5 }] }) {
  seedCommit(db, { commitSha: sha, branch, analysedAt, committedAt, files });
}

function seedReportRows(db, sha, { health, subscores = {}, risks = [], generatedAt = T }) {
  db.prepare(
    `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count,
       author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count)
     VALUES (?, ?, ?, 'v1', 1, 5, 1, 1, 1, '{}', 0, 0, 0)`,
  ).run(sha, generatedAt, health);
  const sub = db.prepare('INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, ?, ?, 1, NULL)');
  for (const [key, score] of Object.entries(subscores)) sub.run(sha, key, score);
  const risk = db.prepare(
    `INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref)
     VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
  );
  risks.forEach((r, i) => risk.run(sha, i + 1, r.category, r.severity, r.title, r.targetKind ?? 'file', r.targetRef ?? r.title));
}

describe('trend queries', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  describe('getHealthTrend', () => {
    it('returns no trend when only one snapshot exists', () => {
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 70, subscores: { complexity: 60 } });
      const trend = getHealthTrend(t.db, NEW);
      expect(trend.hasTrend).toBe(false);
      expect(trend.previous).toBeNull();
      expect(trend.health).toBeNull();
      expect(trend.subscores).toEqual([]);
      expect(findPreviousSnapshot(t.db, NEW)).toBeNull();
    });

    it('returns no trend when the current commit has no report snapshot', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, { health: 70 });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      expect(getHealthTrend(t.db, NEW).hasTrend).toBe(false);
    });

    it('returns the previous snapshot (sha, analysed date) and health / sub-score deltas', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T, committedAt: T - 10, branch: 'main' });
      seedReportRows(t.db, OLD, { health: 72.5, subscores: { complexity: 60, ownership: 80, structure: 50 } });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 69.5, subscores: { complexity: 66, ownership: 80, coverage: 40 } });

      const trend = getHealthTrend(t.db, NEW);
      expect(trend.hasTrend).toBe(true);
      expect(trend.commitSha).toBe(NEW);
      expect(trend.previous).toMatchObject({ commitSha: OLD, shortSha: OLD.slice(0, 7), analysedAt: T, committedAt: T - 10, branch: 'main' });
      expect(trend.health).toEqual({ current: 69.5, previous: 72.5, delta: -3, direction: 'down', comparable: true });

      const byKey = Object.fromEntries(trend.subscores.map((s) => [s.key, s]));
      expect(byKey.complexity).toMatchObject({ current: 66, previous: 60, delta: 6, direction: 'up' });
      expect(byKey.ownership).toMatchObject({ current: 80, previous: 80, delta: 0, direction: 'same' });
      // Present on one side only: no delta.
      expect(byKey.structure).toMatchObject({ current: null, previous: 50, delta: null, direction: null });
      expect(byKey.coverage).toMatchObject({ current: 40, previous: null, delta: null, direction: null });
    });

    // OVHS-007 (FR-150): the trend says when report_snapshot.ownership_risks
    // changed between the two snapshots, so a health score jump is explained.
    it('reports whether single-owner risks were counted on each side and whether that changed', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, { health: 60, subscores: { ownership: 20 } });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 75 });
      t.db.prepare('UPDATE report_snapshot SET ownership_risks = 0 WHERE commit_sha = ?').run(NEW);

      expect(getHealthTrend(t.db, NEW).ownershipRisks).toEqual({ current: false, previous: true, changed: true });

      t.db.prepare('UPDATE report_snapshot SET ownership_risks = 0 WHERE commit_sha = ?').run(OLD);
      expect(getHealthTrend(t.db, NEW).ownershipRisks).toEqual({ current: false, previous: false, changed: false });
    });

    it('has no ownershipRisks change without a trend', () => {
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 70 });
      expect(getHealthTrend(t.db, NEW).ownershipRisks).toBeNull();
    });

    it('picks the latest snapshot analysed before the current one, skipping later and unreported ones', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, { health: 50 });
      seedSnapshot(t.db, OTHER, { analysedAt: T + 50 }); // no report_snapshot: skipped
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 60 });
      const later = '4'.repeat(40);
      seedSnapshot(t.db, later, { analysedAt: T + 200 });
      seedReportRows(t.db, later, { health: 90 });

      expect(findPreviousSnapshot(t.db, NEW).commitSha).toBe(OLD);
      expect(getHealthTrend(t.db, NEW).health.delta).toBe(10);
      expect(findPreviousSnapshot(t.db, later).commitSha).toBe(NEW);
    });
  });

  describe('getRiskChanges', () => {
    it('returns new and resolved risks versus the previous snapshot', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, {
        health: 70,
        risks: [
          { category: 'complexity', severity: 'high', title: 'Complex code in src/a.js', targetRef: 'src/a.js' },
          { category: 'ownership', severity: 'medium', title: 'Single owner for src/b.js', targetRef: 'src/b.js' },
          { category: 'secret', severity: 'critical', title: 'Committed AWS key: src/c.js:3', targetKind: 'secret', targetRef: '7' },
        ],
      });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, {
        health: 65,
        risks: [
          // Same secret, new row id: not new.
          { category: 'secret', severity: 'critical', title: 'Committed AWS key: src/c.js:3', targetKind: 'secret', targetRef: '12' },
          { category: 'complexity', severity: 'critical', title: 'Complex code in src/d.js', targetRef: 'src/d.js' },
          { category: 'complexity', severity: 'high', title: 'Complex code in src/a.js', targetRef: 'src/a.js' },
        ],
      });

      const changes = getRiskChanges(t.db, NEW);
      expect(changes.hasTrend).toBe(true);
      expect(changes.previous.commitSha).toBe(OLD);
      expect(changes.newRisks.map((r) => r.targetRef)).toEqual(['src/d.js']);
      expect(changes.newRisks[0]).toMatchObject({ level: 'critical', severity: 'critical', title: 'Complex code in src/d.js' });
      expect(changes.resolvedRisks.map((r) => r.targetRef)).toEqual(['src/b.js']);
      expect(changes.resolvedRisks[0]).toMatchObject({ level: 'warning', category: 'ownership' });
      expect(changes.counts.new).toEqual({ critical: 1, warning: 0, info: 0, total: 1 });
      expect(changes.counts.resolved).toEqual({ critical: 0, warning: 1, info: 0, total: 1 });
    });

    it('returns no changes and no trend with a single snapshot', () => {
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 65, risks: [{ category: 'complexity', severity: 'high', title: 'x' }] });
      const changes = getRiskChanges(t.db, NEW);
      expect(changes).toMatchObject({ hasTrend: false, previous: null, newRisks: [], resolvedRisks: [] });
    });
  });

  describe('getComplexityDeltas', () => {
    it('returns each function with its cyclomatic delta versus the previous snapshot and flags rising ones', async () => {
      const A = 'src/a.js';
      const B = 'src/b.js';
      const unchanged = fakeBlobSha('shared-b');
      seedSnapshot(t.db, OLD, { analysedAt: T, files: [{ path: A, lines: 30, sha: fakeBlobSha('a-old') }, { path: B, lines: 5, sha: unchanged }] });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-old'), kind: 'function', name: 'grow', fn: { decisionPoints: 3 } });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-old'), kind: 'function', name: 'shrink', startLine: 5, fn: { decisionPoints: 8 } });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-old'), kind: 'function', name: 'gone', startLine: 9, fn: { decisionPoints: 1 } });
      seedSymbol(t.db, { blobSha: unchanged, kind: 'function', name: 'stable', fn: { decisionPoints: 2 } });
      await seedMetrics(t.db, OLD);
      seedReportRows(t.db, OLD, { health: 70 });

      seedSnapshot(t.db, NEW, { analysedAt: T + 100, files: [{ path: A, lines: 40, sha: fakeBlobSha('a-new') }, { path: B, lines: 5, sha: unchanged }] });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-new'), kind: 'function', name: 'grow', startLine: 2, fn: { decisionPoints: 7 } });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-new'), kind: 'function', name: 'shrink', startLine: 8, fn: { decisionPoints: 4 } });
      seedSymbol(t.db, { blobSha: fakeBlobSha('a-new'), kind: 'function', name: 'fresh', startLine: 12, fn: { decisionPoints: 5 } });
      await seedMetrics(t.db, NEW);
      seedReportRows(t.db, NEW, { health: 68 });

      const deltas = getComplexityDeltas(t.db, NEW);
      expect(deltas.hasTrend).toBe(true);
      expect(deltas.previous.commitSha).toBe(OLD);
      const byName = Object.fromEntries(deltas.functions.map((f) => [f.name, f]));
      expect(byName.grow).toMatchObject({ path: A, cyclomatic: 8, previousCyclomatic: 4, delta: 4, isNew: false, rising: true });
      expect(byName.shrink).toMatchObject({ cyclomatic: 5, previousCyclomatic: 9, delta: -4, rising: false });
      expect(byName.stable).toMatchObject({ path: B, cyclomatic: 3, previousCyclomatic: 3, delta: 0, rising: false });
      expect(byName.fresh).toMatchObject({ cyclomatic: 6, previousCyclomatic: null, delta: null, isNew: true, rising: false });
      expect(byName.gone).toBeUndefined();
      expect(typeof byName.grow.symbolId).toBe('number');
      expect(deltas.rising).toBe(1);
      // Largest rise first.
      expect(deltas.functions[0].name).toBe('grow');

      const risingOnly = getComplexityDeltas(t.db, NEW, { risingOnly: true });
      expect(risingOnly.functions.map((f) => f.name)).toEqual(['grow']);
    });

    it('returns no deltas without a previous snapshot', async () => {
      seedSnapshot(t.db, NEW, { analysedAt: T + 100, files: [{ path: 'src/a.js', lines: 5, sha: fakeBlobSha('only') }] });
      seedSymbol(t.db, { blobSha: fakeBlobSha('only'), kind: 'function', name: 'f', fn: { decisionPoints: 1 } });
      await seedMetrics(t.db, NEW);
      seedReportRows(t.db, NEW, { health: 70 });
      expect(getComplexityDeltas(t.db, NEW)).toMatchObject({ hasTrend: false, previous: null, functions: [], rising: 0 });
    });
  });

  describe('getChangeSummary', () => {
    it('summarises the last analysis for a Welcome row: new critical risks and the score delta', () => {
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, { health: 70, generatedAt: T, risks: [{ category: 'ownership', severity: 'medium', title: 'Single owner for b' }] });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, {
        health: 66,
        generatedAt: T + 100,
        risks: [{ category: 'complexity', severity: 'critical', title: 'Complex code in d', targetRef: 'd' }],
      });

      // Without a commit: the most recently analysed snapshot.
      const summary = getChangeSummary(t.db);
      expect(summary).toMatchObject({
        commitSha: NEW,
        analysedAt: T + 100,
        hasTrend: true,
        previous: { commitSha: OLD },
        healthDelta: -4,
        newRisks: { critical: 1, warning: 0, info: 0, total: 1 },
        resolvedRisks: { critical: 0, warning: 1, info: 0, total: 1 },
        label: '1 new critical',
      });
      expect(getChangeSummary(t.db, NEW).commitSha).toBe(NEW);
    });

    it('labels a first analysis and a quiet one, and is null before any report', () => {
      expect(getChangeSummary(t.db)).toBeNull();
      seedSnapshot(t.db, OLD, { analysedAt: T });
      seedReportRows(t.db, OLD, { health: 70, generatedAt: T });
      expect(getChangeSummary(t.db)).toMatchObject({ hasTrend: false, previous: null, healthDelta: null, label: null });
      seedSnapshot(t.db, NEW, { analysedAt: T + 100 });
      seedReportRows(t.db, NEW, { health: 70, generatedAt: T + 100 });
      expect(getChangeSummary(t.db)).toMatchObject({ hasTrend: true, healthDelta: 0, label: 'No new risks' });
    });
  });
});
