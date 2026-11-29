// TSAFE-005 (epic 40 §4.5): smells are counted once per distinct (path,
// rule_id) pair, at its highest severity. metric_smell keeps one row per
// occurrence and the occurrence counts are still returned for display. Since
// XLAP-026 (epic 41 §3.6) smells are no longer scored: the antipatterns part
// (tests/unit/worker/loadReportingAntipatterns.test.js) replaced the smells
// part, so the pairs are listed in the detail but never change the score. Each
// formula change bumps WEIGHTS_VERSION, so trends show a weights comparability
// boundary; reports and the AI metrics tool state the counting rule.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { smellScoreInput } from '../../../src/worker/report/providers.js';
import { SMELL_COUNTING_RULE, WEIGHTS_VERSION, qualityScore } from '../../../src/shared/report/healthScore.js';
import { getHealthTrend } from '../../../src/main/queries/trendQueries.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../src/shared/report/reportHtml.js';
import { METRICS_TOOLS } from '../../../src/main/ai/tools/metricsTools.js';
import { fullModel, RENDER_OPTIONS } from '../shared/report/reportMarkdownFixtures.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const T = 1_700_000_000;
const FILES = [
  { path: 'src/a.rs', lines: 200 },
  { path: 'src/b.rs', lines: 200 },
  { path: 'src/c.js', lines: 20 },
  { path: 'README.md', lines: 4 },
];

describe('quality · smells counted once per file and rule (TSAFE-005), not scored (XLAP-026)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
    const run = runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T },
    });
    expect(run.status).toBe('done');
    db.prepare('DELETE FROM metric_smell WHERE commit_sha = ?').run(COMMIT_A);
  });
  afterEach(() => t.cleanup());

  const insert = (p, line, ruleId, severity, language = 'rust') =>
    db
      .prepare('INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(COMMIT_A, p, line, language, ruleId, severity, 'm');
  const unwraps = (p, n) => {
    for (let i = 1; i <= n; i++) insert(p, i, 'rust/unwrap', 'warning');
  };
  const reload = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
  const quality = () => {
    const row = db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'quality'").get(COMMIT_A);
    return { score: row.score, detail: JSON.parse(row.detail) };
  };

  it('providers.js supplies the distinct (path, rule_id) pairs at their highest severity, unscored', () => {
    reload();
    const clean = quality();
    unwraps('src/a.rs', 3);
    insert('src/a.rs', 50, 'rust/unsafe', 'warning');
    insert('src/a.rs', 51, 'rust/unsafe', 'error'); // same pair: counted once, as error
    insert('src/b.rs', 1, 'rust/unwrap', 'warning'); // same rule, another file: its own pair
    insert('src/c.js', 1, 'js/x', 'info', 'javascript');
    insert('src/c.js', 2, 'js/x', 'info', 'javascript');

    const input = smellScoreInput(db, COMMIT_A);
    expect(input.smells).toEqual({ error: 1, warning: 2, info: 1 });
    expect(input.smellOccurrences).toEqual({ error: 1, warning: 5, info: 2 });

    reload();
    const { detail } = quality();
    expect(detail.smells).toEqual({ error: 1, warning: 2, info: 1 });
    expect(detail.smell_pairs).toBe(4);
    expect(detail.smell_occurrences).toEqual({ error: 1, warning: 5, info: 2 });
    expect(detail.parts).not.toHaveProperty('smells');
    expect(detail.smell_counting).toBe('not_scored');
    expect(quality().score).toBe(clean.score);
  });

  it('a file with 40 unwrap findings scores the same as a file with 1; the occurrence count is still returned', () => {
    unwraps('src/a.rs', 1);
    reload();
    const one = quality();

    db.prepare('DELETE FROM metric_smell WHERE commit_sha = ?').run(COMMIT_A);
    unwraps('src/a.rs', 40);
    reload();
    const forty = quality();

    expect(forty.score).toBe(one.score);
    expect(forty.detail.parts).toEqual(one.detail.parts);
    expect(forty.detail.smells).toEqual(one.detail.smells);
    expect(one.detail.smell_occurrences.warning).toBe(1);
    expect(forty.detail.smell_occurrences.warning).toBe(40);
  });

  it('qualityScore scores neither the pair counts nor the occurrences; both go into the detail', () => {
    const base = { sourceFiles: 2, testFiles: 2, untestedFiles: 0, sourceLoc: 400 };
    const none = qualityScore(base);
    const few = qualityScore({ ...base, smells: { warning: 1 }, smellOccurrences: { warning: 1 } });
    const many = qualityScore({ ...base, smells: { warning: 2 }, smellOccurrences: { warning: 40 } });
    expect(many.score).toBe(few.score);
    expect(few.score).toBe(none.score);
    expect(many.detail.parts).toEqual(few.detail.parts);
    expect(many.detail.smell_occurrences).toEqual({ error: 0, warning: 40, info: 0 });
    expect(many.detail.smell_pairs).toBe(2);
    expect(many.detail.smell_counting).toBe('not_scored');
  });
});

describe('WEIGHTS_VERSION and the trend boundary (TSAFE-005)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  function snapshot(sha, analysedAt, health, weightsVersion) {
    db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)').run(sha, 'main', analysedAt - 10, analysedAt);
    db.prepare(`INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count,
      active_author_count, languages, test_file_count, source_file_count, untested_file_count) VALUES (?, ?, ?, ?, 1, 1, 1, 1, 1, '{}', 0, 1, 1)`)
      .run(sha, analysedAt, health, weightsVersion);
    db.prepare("INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, 'complexity', 80, 1, '{}')").run(sha);
  }

  it('is bumped past provisional-7 (XLAP-026: antipatterns replace smells)', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });

  it('a provisional-7 snapshot against the current one is a weights boundary (XLAP-026)', () => {
    snapshot(COMMIT_B, T, 50, 'provisional-7');
    snapshot(COMMIT_A, T + 100, 80, WEIGHTS_VERSION);
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability.comparable).toBe(false);
    expect(trend.comparability.boundaries).toEqual([
      expect.objectContaining({ kind: 'weights', previous: 'provisional-7', current: WEIGHTS_VERSION }),
    ]);
  });

  it('a provisional-6 snapshot against the current one is a weights boundary: deltas are not comparable', () => {
    snapshot(COMMIT_B, T, 50, 'provisional-6');
    snapshot(COMMIT_A, T + 100, 80, WEIGHTS_VERSION);
    const trend = getHealthTrend(db, COMMIT_A);
    expect(trend.comparability.comparable).toBe(false);
    expect(trend.comparability.boundaries).toEqual([
      expect.objectContaining({ kind: 'weights', previous: 'provisional-6', current: WEIGHTS_VERSION }),
    ]);
    expect(trend.health).toMatchObject({ delta: null, comparable: false });
  });
});

describe('reports and the AI metrics tool state the counting rule (TSAFE-005, XLAP-027)', () => {
  const withPairs = () => {
    const m = fullModel();
    m.sections.quality.smells = { ...m.sections.quality.smells, scored: false, note: SMELL_COUNTING_RULE };
    m.sections.quality.antipatterns = { scored: true, scoredPairs: 4, scoredBySeverity: { error: 1, warning: 3 }, findings: 9 };
    return m;
  };

  it('the rule text names once per file and rule, the highest severity, and that smells are not scored', () => {
    expect(SMELL_COUNTING_RULE).toMatch(/once per file/i);
    expect(SMELL_COUNTING_RULE).toMatch(/highest severity/i);
    expect(SMELL_COUNTING_RULE).toMatch(/not scored/i);
  });

  it('Markdown: the Smells row gives the occurrences, unscored; the Anti-patterns row the scored file-rule pairs', () => {
    const lines = renderReportMarkdown(withPairs(), RENDER_OPTIONS).split('\n');
    const row = lines.find((l) => l.startsWith('| Smells'));
    expect(row).toContain('6 (2 error, 3 warning, 1 info)');
    expect(row).toMatch(/not scored/i);
    const ap = lines.find((l) => l.startsWith('| Anti-patterns'));
    expect(ap).toContain('4 file-rule pairs');
    expect(ap).toMatch(/once per file/i);
  });

  it('HTML: the Code smells row is unscored; the Anti-patterns row gives the scored file-rule pairs', () => {
    const lines = renderReportHtml(withPairs(), RENDER_OPTIONS).split('\n');
    expect(lines.find((l) => l.includes('Code smells'))).toMatch(/not scored/i);
    const ap = lines.find((l) => l.includes('>Anti-patterns<'));
    expect(ap).toContain('4 file-rule pairs');
    expect(ap).toMatch(/once per file/i);
  });

  it('get_overview tells the model how smells count toward the quality score', () => {
    const tool = METRICS_TOOLS.find((x) => x.name === 'get_overview');
    expect(tool.description).toMatch(/once per file and rule/i);
    expect(tool.description).toMatch(/highest severity/i);
  });
});
