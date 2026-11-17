// Stage 3, Transform (FR-012, Architecture §3). First increment: the function
// and file metrics epic 2 needs. Later epics add history, structure and
// quality metrics to this stage.
//
// For the analysed commit it:
//   1. writes one metric_function row per raw_function whose blob is in the
//      commit's tree: cyclomatic = decision_points + 1, cognitive copied from
//      raw_function.cognitive, band from the cut-offs in
//      src/worker/transform/complexityBands.js;
//   2. writes one metric_file row per analysed file (every non-binary
//      raw_tree_entry of the commit): module_path, language, loc (no blank or
//      comment lines, from raw_blob_content), function_count, complexity_sum
//      and complexity_max over the file's cyclomatic values, and is_test from
//      path conventions (src/worker/transform/fileMetrics.js);
//   3. fills the history columns churn_commits, churn_lines, first_commit_at
//      and last_commit_at from raw_commit / raw_commit_file, following renames
//      (src/worker/transform/churn.js). When Extract history was skipped
//      (shallow or unreadable history) they stay NULL. The columns epics 4
//      and 7 fill (author_count, bus_factor, todo_count, undocumented_exports,
//      has_test, ownership) are left NULL: "not analysed yet", never a
//      misleading zero.
//
// Reads raw_* only; never re-parses. Writes are idempotent: metric_file rows
// for the commit are replaced wholesale and metric_function rows are upserted
// by symbol id (Extract files replaces a blob's symbols, which cascades its old
// metric_function rows away), so a re-run for the same commit leaves the same
// rows. The stage runner wraps `run` in one transaction.
import { bandOf, cyclomaticOf } from '../transform/complexityBands.js';
import { countLoc, isTestPath, modulePathOf } from '../transform/fileMetrics.js';
import { loadFileChurn } from '../transform/churn.js';

const NO_HISTORY = Object.freeze({ churnCommits: null, churnLines: null, firstCommitAt: null, lastCommitAt: null });

/**
 * Runs the Transform stage for `ctx.commitSha` inside the transaction the
 * stage runner opened. Returns the number of rows written (metric_function +
 * metric_file).
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string,
 *          runId?: number|null,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @returns {number}
 */
export function runTransform(ctx) {
  const { db, commitSha } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  if (typeof commitSha !== 'string' || commitSha === '') throw new Error('transform: commitSha is required');

  const q = {
    functionsInCommit: db.prepare(`
      SELECT DISTINCT f.symbol_id, f.blob_sha, f.decision_points, f.cognitive
      FROM raw_function f
      JOIN raw_tree_entry t ON t.blob_sha = f.blob_sha
      WHERE t.commit_sha = ?
      ORDER BY f.symbol_id`),
    upsertFunction: db.prepare(`
      INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band)
      VALUES (@symbolId, @cyclomatic, @cognitive, @band)
      ON CONFLICT(symbol_id) DO UPDATE SET
        cyclomatic = excluded.cyclomatic,
        cognitive = excluded.cognitive,
        band = excluded.band`),
    filesInCommit: db.prepare(`
      SELECT t.path, t.blob_sha, b.language, c.content
      FROM raw_tree_entry t
      JOIN raw_blob b ON b.blob_sha = t.blob_sha
      LEFT JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? AND b.is_binary = 0
      ORDER BY t.path`),
    deleteFiles: db.prepare('DELETE FROM metric_file WHERE commit_sha = ?'),
    insertFile: db.prepare(`
      INSERT INTO metric_file (
        commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max,
        churn_commits, churn_lines, first_commit_at, last_commit_at, author_count, bus_factor,
        top_owner_id, top_owner_share, todo_count, undocumented_exports, is_test, has_test)
      VALUES (
        @commitSha, @path, @modulePath, @language, @loc, @functionCount, @complexitySum, @complexityMax,
        @churnCommits, @churnLines, @firstCommitAt, @lastCommitAt, NULL, NULL,
        NULL, NULL, NULL, NULL, @isTest, NULL)`),
  };

  let rows = 0;

  // 1. metric_function, remembering per-blob totals for metric_file.
  progress({ done: 0, total: null, unit: 'functions', message: 'Computing function complexity' });
  const perBlob = new Map(); // blob_sha -> { count, sum, max }
  for (const f of q.functionsInCommit.all(commitSha)) {
    const cyclomatic = cyclomaticOf(f.decision_points);
    q.upsertFunction.run({ symbolId: f.symbol_id, cyclomatic, cognitive: f.cognitive, band: bandOf(cyclomatic) });
    rows++;
    const agg = perBlob.get(f.blob_sha) ?? { count: 0, sum: 0, max: 0 };
    agg.count++;
    agg.sum += cyclomatic;
    if (cyclomatic > agg.max) agg.max = cyclomatic;
    perBlob.set(f.blob_sha, agg);
  }

  // 2. metric_file, replaced wholesale for the commit.
  const files = q.filesInCommit.all(commitSha);
  const total = files.length;
  progress({ done: 0, total, unit: 'files', message: `Computing file metrics for ${total} files` });
  q.deleteFiles.run(commitSha);
  progress({ done: 0, total, unit: 'files', message: 'Computing churn from history' });
  const churn = loadFileChurn(db, { commitSha, runId: ctx.runId ?? null, headPaths: files.map((f) => f.path) });
  progress({ done: 0, total, unit: 'files', message: `Computing file metrics for ${total} files` });
  const progressStep = Math.max(1, Math.floor(total / 100));
  let done = 0;
  for (const file of files) {
    const agg = perBlob.get(file.blob_sha) ?? { count: 0, sum: 0, max: 0 };
    const history = churn?.get(file.path) ?? NO_HISTORY;
    q.insertFile.run({
      commitSha,
      path: file.path,
      modulePath: modulePathOf(file.path),
      language: file.language,
      loc: countLoc(file.content ?? '', file.language),
      functionCount: agg.count,
      complexitySum: agg.sum,
      complexityMax: agg.max,
      isTest: isTestPath(file.path) ? 1 : 0,
      churnCommits: history.churnCommits,
      churnLines: history.churnLines,
      firstCommitAt: history.firstCommitAt,
      lastCommitAt: history.lastCommitAt,
    });
    rows++;
    done++;
    if (done % progressStep === 0 && done < total) {
      progress({ done, total, unit: 'files', message: `File metrics ${done} / ${total}` });
    }
  }
  progress({ done: total, total, unit: 'files', message: `Computed metrics for ${total} files` });
  return rows;
}

/** Registry entry for src/worker/stages/index.js. */
export const transformStage = Object.freeze({
  id: 'transform',
  label: 'Transform structure & history',
  run: (ctx) => runTransform(ctx),
});
