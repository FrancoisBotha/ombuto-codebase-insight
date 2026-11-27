// TSAFE-005 (epic 40 §4.5): the smells part of the quality sub-score counts
// each distinct (path, rule_id) pair once, at its highest severity
// (SMELL_POINTS[max severity] per pair, over source files, against
// QUALITY_LIMITS.smells). metric_smell keeps one row per occurrence and the
// occurrence counts are still returned for display. The formula change bumps
// WEIGHTS_VERSION, so trends show a weights comparability boundary; reports
// and the AI metrics tool state the counting rule.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { smellScoreInput } from '../../../src/worker/report/providers.js';
import {
  QUALITY_LIMITS,
  SMELL_COUNTING_RULE,
  SMELL_POINTS,
  WEIGHTS_VERSION,
  qualityScore,
} from '../../../src/shared/report/healthScore.js';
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

describe('quality · smells scored once per file and rule (TSAFE-005)', () => {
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

  it('providers.js supplies SMELL_POINTS per distinct (path, rule_id) at its highest severity', () => {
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
    const points = SMELL_POINTS.error + 2 * SMELL_POINTS.warning + SMELL_POINTS.info;
    const expected = Math.round(10 * Math.min(100, Math.max(0, 100 * (1 - points / detail.source_files / QUALITY_LIMITS.smells)))) / 10;
    expect(detail.parts.smells).toBe(expected);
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
    expect(forty.detail.parts.smells).toBe(one.detail.parts.smells);
    expect(forty.detail.smells).toEqual(one.detail.smells);
    expect(one.detail.smell_occurrences.warning).toBe(1);
    expect(forty.detail.smell_occurrences.warning).toBe(40);
  });

  it('qualityScore scores only the pair counts; occurrences go into the detail unscored', () => {
    const base = { sourceFiles: 2, testFiles: 2, untestedFiles: 0, sourceLoc: 400, smells: { warning: 1 } };
    const few = qualityScore({ ...base, smellOccurrences: { warning: 1 } });
    const many = qualityScore({ ...base, smellOccurrences: { warning: 40 } });
    expect(many.score).toBe(few.score);
    expect(many.detail.parts.smells).toBe(few.detail.parts.smells);
    expect(many.detail.smell_occurrences).toEqual({ error: 0, warning: 40, info: 0 });
    expect(many.detail.smell_counting).toBe('per_file_rule');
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

  it('is bumped past provisional-6', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-7');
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

describe('reports and the AI metrics tool state the counting rule (TSAFE-005)', () => {
  const withPairs = () => {
    const m = fullModel();
    m.sections.quality.smells = { ...m.sections.quality.smells, scoredPairs: 4, countingRule: SMELL_COUNTING_RULE };
    return m;
  };

  it('the rule text names once per file and rule and the highest severity', () => {
    expect(SMELL_COUNTING_RULE).toMatch(/once per file/i);
    expect(SMELL_COUNTING_RULE).toMatch(/highest severity/i);
  });

  it('Markdown: the Smells row gives the occurrences and the scored file-rule pairs', () => {
    const md = renderReportMarkdown(withPairs(), RENDER_OPTIONS);
    const row = md.split('\n').find((l) => l.startsWith('| Smells'));
    expect(row).toContain('6 (2 error, 3 warning, 1 info)');
    expect(row).toContain('4 file-rule pairs');
    expect(row).toMatch(/once per file/i);
  });

  it('HTML: the Code smells row gives the occurrences and the scored file-rule pairs', () => {
    const html = renderReportHtml(withPairs(), RENDER_OPTIONS);
    const row = html.split('\n').find((l) => l.includes('Code smells'));
    expect(row).toContain('4 file-rule pairs');
    expect(row).toMatch(/once per file/i);
  });

  it('get_overview tells the model how smells count toward the quality score', () => {
    const tool = METRICS_TOOLS.find((x) => x.name === 'get_overview');
    expect(tool.description).toMatch(/once per file and rule/i);
    expect(tool.description).toMatch(/highest severity/i);
  });
});
