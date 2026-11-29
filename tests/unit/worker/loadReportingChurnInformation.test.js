// SCORE-003 (epic 50, FR-245): Load reporting stores churn concentration with
// weight 0 (information only), leaves it out of the health score, and a commit
// whose only sub-scores weigh 0 gets no health score (no snapshot), never a
// division by zero. The Overview reads the row as information only with a
// neutral tone, and the trend keeps comparing the sub-score.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runTransform } from '../../../src/worker/stages/transform.js';
import { runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
import { getHealthTrend } from '../../../src/main/queries/trendQueries.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const FILES = [{ path: 'src/a.js', content: 'export const a = 1;\n' }];
const provider = (key, score) => ({ key, label: key, compute: () => (score === null ? null : { score, detail: {} }) });

describe('load reporting: churn concentration is information only (SCORE-003)', () => {
  let t;
  let db;

  const run = (commitSha, providers) =>
    db.transaction(() => {
      runTransform({ db, commitSha });
      return runLoadReporting({ db, commitSha }, { subscoreProviders: providers, riskProviders: [] });
    })();
  const subscore = (sha, key) => db.prepare('SELECT score, weight FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(sha, key);
  const health = (sha) => db.prepare('SELECT health_score FROM report_snapshot WHERE commit_sha = ?').pluck().get(sha);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_B, files: FILES, runStatus: null, analysedAt: 1_700_000_000 });
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null, analysedAt: 1_700_000_500 });
  });

  afterEach(() => t.cleanup());

  it('stores churn concentration with weight 0 and leaves it out of the health score', () => {
    run(COMMIT_A, [provider('complexity', 80), provider('churn_concentration', 10), provider('ownership', 60)]);
    expect(subscore(COMMIT_A, 'churn_concentration')).toEqual({ score: 10, weight: 0 });
    expect(subscore(COMMIT_A, 'complexity').weight).toBeCloseTo(0.5);
    expect(subscore(COMMIT_A, 'ownership').weight).toBeCloseTo(0.5);
    expect(health(COMMIT_A)).toBe(70);
  });

  it('only weight-0 sub-scores available: no health score, no division by zero', () => {
    const result = run(COMMIT_A, [provider('complexity', null), provider('churn_concentration', 42)]);
    expect(result).toEqual({ skipped: expect.any(String) });
    expect(health(COMMIT_A)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) FROM report_subscore WHERE commit_sha = ?').pluck().get(COMMIT_A)).toBe(0);
  });

  it('the Overview reads the row as information only, with a neutral tone', () => {
    run(COMMIT_A, [provider('complexity', 80), provider('churn_concentration', 10)]);
    const churn = getReportOverview(db, COMMIT_A).subscores.find((s) => s.key === 'churn_concentration');
    expect(churn).toMatchObject({ status: 'analysed', score: 10, weight: 0, tone: 'neutral', informationOnly: true });
    const complexity = getReportOverview(db, COMMIT_A).subscores.find((s) => s.key === 'complexity');
    expect(complexity).toMatchObject({ tone: 'green', informationOnly: false });
  });

  it('the trend keeps comparing churn concentration', () => {
    run(COMMIT_B, [provider('complexity', 80), provider('churn_concentration', 30)]);
    run(COMMIT_A, [provider('complexity', 80), provider('churn_concentration', 40)]);
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.hasTrend).toBe(true);
    expect(trend.subscores.find((s) => s.key === 'churn_concentration')).toMatchObject({ current: 40, previous: 30, delta: 10, comparable: true });
  });
});
