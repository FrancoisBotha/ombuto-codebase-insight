// XLAP-026 (epic 41 §3.6, FR-212): the antipatterns part of the quality
// sub-score replaces the smells part. Load reporting reads
// metric_antipattern_finding through the shared dismissal helper and scores
// only `default`, high-confidence, unsuppressed, undismissed findings, once per
// distinct (path, rule) at its highest severity (epic 40's per-file-rule
// formula). The part is null, and left out, when no rule × language for the
// repo's languages is at `default`. Smells are listed but no longer scored.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { SUBSCORE_PROVIDERS, antipatternScoreInput } from '../../../src/worker/report/providers.js';
import { dismissFinding } from '../../../src/main/queries/antipatternDismissals.js';
import { QUALITY_LIMITS, QUALITY_PARTS, SMELL_POINTS, WEIGHTS_VERSION } from '../../../src/shared/report/healthScore.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const T = 1_700_000_000;
const FILES = [
  { path: 'src/a.js', lines: 50 },
  { path: 'src/b.js', lines: 50 },
  { path: 'app/c.py', lines: 50 },
  { path: 'README.md', lines: 4 },
];
const RULE_A = 'logic/self-assign-or-compare';
const RULE_B = 'logic/duplicate-condition';

/** A catalogue stand-in: `defaults` lists the rule × language pairs at default. */
const catalogueWith = (defaults) => ({
  rules: [{ id: RULE_A }, { id: RULE_B }],
  maturityOf: (ruleId, language) => (defaults.includes(`${ruleId}@${language}`) ? 'default' : 'audit'),
});

const round1 = (x) => Math.round(x * 10) / 10;
const partOf = (rate) => round1(Math.min(100, Math.max(0, 100 * (1 - rate / QUALITY_LIMITS.antipatterns))));

describe('quality · antipatterns part replaces smells (XLAP-026)', () => {
  let t;
  let db;
  let files;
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
    db.prepare('DELETE FROM metric_antipattern_finding WHERE commit_sha = ?').run(COMMIT_A);
    db.prepare('DELETE FROM metric_smell WHERE commit_sha = ?').run(COMMIT_A);
    files = db
      .prepare('SELECT path, language, loc, is_test, has_test, todo_count FROM metric_file WHERE commit_sha = ?')
      .all(COMMIT_A)
      .map((r) => ({ path: r.path, language: r.language, loc: r.loc, isTest: r.is_test === 1, hasTest: r.has_test, todoCount: r.todo_count }));
  });
  afterEach(() => t.cleanup());

  let seq = 0;
  const finding = (f) =>
    db
      .prepare(
        `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
           severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
         VALUES (@commitSha, @path, @line, @line, @rule, 'logic', 'correctness', @language, @severity, @maturity, @confidence,
           '[]', 0, 'none', NULL, @fp, @suppressed, @suppression)`,
      )
      .run({
        commitSha: COMMIT_A,
        line: 1,
        language: f.path.endsWith('.py') ? 'python' : 'javascript',
        severity: 'warning',
        maturity: 'default',
        confidence: 'high',
        suppressed: 0,
        suppression: null,
        fp: `fp-${++seq}`,
        ...f,
      });
  const quality = (catalogue) => SUBSCORE_PROVIDERS.find((p) => p.key === 'quality').compute({ db, commitSha: COMMIT_A, files, antipatternCatalogue: catalogue });

  it('counts default, high-confidence, unsuppressed, undismissed findings once per (path, rule), at the highest severity', () => {
    finding({ path: 'src/a.js', rule: RULE_A, line: 1 });
    finding({ path: 'src/a.js', rule: RULE_A, line: 2, severity: 'error' }); // same pair, counted once as error
    finding({ path: 'src/a.js', rule: RULE_A, line: 3 });
    finding({ path: 'src/b.js', rule: RULE_A }); // same rule, another file: its own pair
    finding({ path: 'src/b.js', rule: RULE_B, maturity: 'warning' }); // not default: not scored
    finding({ path: 'src/b.js', rule: RULE_B, maturity: 'audit' }); // not default
    finding({ path: 'app/c.py', rule: RULE_B, confidence: 'medium' }); // medium confidence: not scored
    finding({ path: 'app/c.py', rule: RULE_A, suppressed: 1, suppression: 'inline' }); // suppressed
    finding({ path: 'src/b.js', rule: RULE_B, fp: 'fp-dismissed', severity: 'error' }); // dismissed below
    expect(dismissFinding(db, { commitSha: COMMIT_A, fingerprint: 'fp-dismissed', reason: 'not_a_problem', now: T })).not.toBeNull();

    const catalogue = catalogueWith([`${RULE_A}@javascript`]);
    const input = antipatternScoreInput(db, COMMIT_A, files, catalogue);
    expect(input).toEqual({ pairs: { error: 1, warning: 1 }, findings: 4 });

    const r = quality(catalogue);
    const sourceFiles = r.detail.source_files;
    expect(sourceFiles).toBeGreaterThan(0);
    expect(r.detail.antipatterns).toEqual({ error: 1, warning: 1 });
    expect(r.detail.antipattern_pairs).toBe(2);
    expect(r.detail.antipattern_findings).toBe(4);
    expect(r.detail.parts.antipatterns).toBe(partOf((SMELL_POINTS.error + SMELL_POINTS.warning) / sourceFiles));
    expect(r.detail.part_weights.antipatterns).toBeDefined();
  });

  it('a dismissal changes the part at once, on the next read', () => {
    finding({ path: 'src/a.js', rule: RULE_A, severity: 'error', fp: 'fp-x' });
    const catalogue = catalogueWith([`${RULE_A}@javascript`]);
    expect(antipatternScoreInput(db, COMMIT_A, files, catalogue).pairs).toEqual({ error: 1, warning: 0 });
    dismissFinding(db, { commitSha: COMMIT_A, fingerprint: 'fp-x', reason: 'intended', now: T });
    expect(antipatternScoreInput(db, COMMIT_A, files, catalogue)).toEqual({ pairs: { error: 0, warning: 0 }, findings: 0 });
    expect(quality(catalogue).detail.parts.antipatterns).toBe(100);
  });

  it("is null (left out, weights renormalised) when no rule × language for the repo's languages is at default", () => {
    finding({ path: 'src/a.js', rule: RULE_A, severity: 'error' });
    // Only a language the repo doesn't have is at default.
    for (const catalogue of [catalogueWith([]), catalogueWith([`${RULE_A}@ruby`])]) {
      expect(antipatternScoreInput(db, COMMIT_A, files, catalogue)).toBeNull();
      const r = quality(catalogue);
      expect(r.detail.parts.antipatterns).toBeNull();
      expect(r.detail.part_weights).not.toHaveProperty('antipatterns');
      const present = Object.keys(r.detail.part_weights);
      const total = present.reduce((n, k) => n + QUALITY_PARTS[k], 0);
      for (const k of present) expect(r.detail.part_weights[k]).toBeCloseTo(QUALITY_PARTS[k] / total, 3);
    }
    // A rule at default for one of the repo's languages: the part is scored
    // (over the stored default findings).
    const scored = quality(catalogueWith([`${RULE_B}@python`]));
    expect(scored.detail.parts.antipatterns).toBe(partOf(SMELL_POINTS.error / scored.detail.source_files));
    expect(scored.detail.part_weights).toHaveProperty('antipatterns');
  });

  it('smells are no longer a score input', () => {
    const catalogue = catalogueWith([`${RULE_A}@javascript`]);
    const before = quality(catalogue);
    for (let i = 1; i <= 30; i++) {
      db.prepare('INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(COMMIT_A, 'src/a.js', i, 'javascript', `js/rule-${i}`, 'error', 'm');
    }
    const after = quality(catalogue);
    expect(after.score).toBe(before.score);
    expect(after.detail.parts).toEqual(before.detail.parts);
    expect(after.detail.parts).not.toHaveProperty('smells');
    expect(after.detail.smell_pairs).toBe(30);
    expect(after.detail.smell_counting).toBe('not_scored');
  });

  it('Load reporting with the bundled catalogue writes the bumped weights_version and the part', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-10');
    db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
    expect(db.prepare('SELECT weights_version FROM report_snapshot WHERE commit_sha = ?').pluck().get(COMMIT_A)).toBe('provisional-10');
    const detail = JSON.parse(db.prepare("SELECT detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'quality'").pluck().get(COMMIT_A));
    expect(detail.parts).toHaveProperty('antipatterns');
    expect(detail.parts).not.toHaveProperty('smells');
  });

  it('providers.js reads findings through the dismissal helper', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/worker/report/providers.js'), 'utf8');
    expect(src).toMatch(/import \{[^}]*\bnotDismissed\b[^}]*\} from '\.\.\/\.\.\/main\/queries\/antipatternDismissals\.js'/);
    expect(src).toMatch(/notDismissed\('f'\)/);
  });
});
