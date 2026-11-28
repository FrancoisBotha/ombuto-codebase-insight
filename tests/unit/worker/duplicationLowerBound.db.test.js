// DUPHL-004 (epic 49 FR-242): the duplication risk detail, the quality
// sub-score detail, the help screen context and the Ask context all present
// an incomplete analysis with the same plain-language wording
// (duplicationIncompleteText), never with a raw reason code.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { getDuplicationCoverage } from '../../../src/main/queries/duplicationQueries.js';
import { buildScreenContext } from '../../../src/main/help/screenContext.js';
import { gatherAskContext, isDuplicationQuestion, DUPLICATION_SOURCE_ID } from '../../../src/main/ai/askContextSources.js';
import { DUPLICATION_VERSION } from '../../../src/shared/duplication/contract.js';
import { REASON_TEXT, duplicationIncompleteText } from '../../../src/shared/report/duplicationText.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const T = 1_700_000_000;
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `const ${tag}${i} = ${i};`).join('\n') + '\n';
const FILES = [
  { path: 'src/app.js', content: lines(60, 'a') },
  { path: 'src/b.js', content: lines(50, 'b') },
];
const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
const CODES = /candidate_budget|grouping_budget/;

describe('incomplete duplication as a lower bound · backend consumers (DUPHL-004)', () => {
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
    for (const table of ['metric_duplication_evidence', 'metric_duplication_instance', 'metric_duplication_cluster', 'metric_duplication_analysis']) {
      db.prepare(`DELETE FROM ${table} WHERE commit_sha = ?`).run(COMMIT_A);
    }
  });
  afterEach(() => t.cleanup());

  function seed({ status = 'incomplete', reason = 'candidate_budget', candidates = 40, skipped = 60 } = {}) {
    db.prepare(`INSERT OR REPLACE INTO metric_duplication_analysis
      (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
      VALUES (?, ?, ?, ?, 2, ?, 0, 0, ?)`).run(COMMIT_A, DUPLICATION_VERSION, status, candidates, skipped, reason);
    db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
      VALUES (?, 1, ?, 300, 30, 2)`).run(COMMIT_A, DUPLICATION_VERSION);
    for (const p of ['src/app.js', 'src/b.js']) {
      db.prepare(`INSERT INTO metric_duplication_instance
        (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, 1, ?, 1, 30, 0, 300, 0, 1)`)
        .run(COMMIT_A, p);
    }
    db.prepare(`INSERT INTO metric_duplication_evidence
      (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob,
       anchor_start, member_start, shared_tokens, match_kind) VALUES (?, 1, 1, ?, 'src/app.js', 'src/b.js', ?, ?, 0, 0, 300, 'exact')`)
      .run(COMMIT_A, DUPLICATION_VERSION, blob('src/app.js'), blob('src/b.js'));
  }
  const runLoad = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
  const expected = () => duplicationIncompleteText({ reason: 'candidate_budget', candidates: 40, skipped: 60 });

  it('the coverage carries the analysis counters the wording needs', () => {
    seed();
    expect(getDuplicationCoverage(db, COMMIT_A)).toMatchObject({ candidates: 40, verified: 2, skipped: 60 });
  });

  it('the risk detail uses the shared wording', () => {
    seed();
    runLoad();
    const [r] = db.prepare("SELECT detail FROM report_risk WHERE commit_sha = ? AND category = 'quality' AND title LIKE '%duplicated%'").all(COMMIT_A);
    expect(r.detail).toContain(expected());
    expect(r.detail).toContain('40 of 100 candidate matches checked');
    expect(r.detail).not.toMatch(CODES);
  });

  it('the quality sub-score detail is a lower bound when incomplete', () => {
    seed();
    runLoad();
    const row = db.prepare("SELECT detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'quality'").get(COMMIT_A);
    expect(JSON.parse(row.detail).duplication).toMatchObject({ status: 'incomplete', lower_bound: true });
  });

  it('the help screen context says "at least" with the shared wording', () => {
    seed({ reason: 'grouping_budget' });
    const words = duplicationIncompleteText({ reason: 'grouping_budget', candidates: 40, skipped: 60 });
    for (const tab of ['dup', 'tests']) {
      const { text } = buildScreenContext(db, { screen: 'quality', tab }, { commitSha: COMMIT_A });
      expect(text).toMatch(/at least \d+%/);
      expect(text).toContain(REASON_TEXT.grouping_budget);
      expect(text).toContain(words);
      expect(text).not.toMatch(CODES);
    }
  });

  it('the Ask context gives a duplication question the same wording', () => {
    seed();
    expect(isDuplicationQuestion('How much duplicated code is there?')).toBe(true);
    expect(isDuplicationQuestion('What does the parser do?')).toBe(false);
    const ctx = gatherAskContext(db, { question: 'How much duplicated code is there?', commitSha: COMMIT_A, tokenBudget: 4000 });
    const src = ctx.sources.find((s) => s.id === DUPLICATION_SOURCE_ID);
    expect(src).toBeDefined();
    expect(src.text).toMatch(/at least \d+%/);
    expect(src.text).toContain(expected());
    expect(src.text).not.toMatch(CODES);
  });

  it('a complete analysis is not called a lower bound', () => {
    seed({ status: 'complete', reason: null, skipped: 0 });
    runLoad();
    const ctx = gatherAskContext(db, { question: 'Is there duplicated code?', commitSha: COMMIT_A, tokenBudget: 4000 });
    expect(ctx.sources.find((s) => s.id === DUPLICATION_SOURCE_ID).text).not.toMatch(/at least|lower bound/);
    const { text } = buildScreenContext(db, { screen: 'quality', tab: 'dup' }, { commitSha: COMMIT_A });
    expect(text).not.toMatch(/lower bound/);
  });
});
