// Stage 3, Extract blame (FR-024, NFR-009, Architecture §3). Runs after
// Extract history and before Transform.
//
// For the analysed commit it:
//   1. skips the whole stage, with a recorded reason, when Extract history did
//      not produce history in this run (shallow clone, git error): blame of a
//      partial history would credit lines to the shallow boundary commit;
//   2. lists the text files at the commit from raw_tree_entry / raw_blob, as
//      Extract files classified them, skipping binary, generated/vendored and
//      empty files, and (path, blob) pairs already blamed by an earlier run:
//      blame of an unchanged blob at an unchanged path is reused, so after a
//      pull only files whose blob changed since the previous snapshot are
//      blamed (epic 14 FR-087; the result's stats count blamed and reused);
//   3. runs `git blame --porcelain <commit> -- <path>` for each through the
//      safe git runner, at most BLAME_CONCURRENCY processes at once
//      (src/worker/history/blamePool.js);
//   4. parses each output into contiguous ranges (blamePorcelain.js) and
//      replaces that (blob, path)'s rows in raw_blame_range in one small
//      transaction (the stage is flagged `ownsTransactions`).
//
// One file's blame failing (timeout, git error, malformed output) never fails
// the stage: it is counted, and the stage finishes `done` with a warning in
// pipeline_stage.error. Ranges blamed to a commit missing from raw_commit
// (outside the extracted history) are dropped and counted the same way rather
// than breaking the raw_blame_range → raw_commit foreign key.
import { historyAvailable } from '../transform/churn.js';
import { parseBlamePorcelain } from '../history/blamePorcelain.js';
import {
  BLAME_CONCURRENCY,
  BLAME_TIMEOUT_MS,
  blameArgs,
  runBlamesSync as defaultRunBlames,
} from '../history/blamePool.js';

export { blameArgs };

const SHA_RE = /^[0-9a-f]{40,64}$/;

/** Failing paths named in the warning; the rest are only counted. */
const WARNING_PATH_LIMIT = 5;

function skipReason(db, runId, commitSha) {
  if (historyAvailable(db, commitSha, runId)) return null;
  const stage =
    runId === null || runId === undefined
      ? undefined
      : db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(runId);
  const why = stage?.error ? ` ${stage.error}` : ' The analysed commit is not in the extracted history.';
  return `Blame skipped: history unavailable, so line ownership can't be computed.${why}`;
}

function buildWarning(failures, droppedLines, droppedFiles) {
  const parts = [];
  if (failures.length > 0) {
    const named = failures.slice(0, WARNING_PATH_LIMIT).map((f) => `${f.path} (${f.message})`);
    const more = failures.length > WARNING_PATH_LIMIT ? `, and ${failures.length - WARNING_PATH_LIMIT} more` : '';
    parts.push(`Blame failed for ${failures.length} file${failures.length === 1 ? '' : 's'}: ${named.join('; ')}${more}.`);
  }
  if (droppedLines > 0) {
    parts.push(
      `${droppedLines} line${droppedLines === 1 ? '' : 's'} in ${droppedFiles} file${droppedFiles === 1 ? '' : 's'} ` +
        'blamed to commits not in the extracted history were left out.',
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Runs the Extract blame stage for `ctx.commitSha`. Commits its own small
 * transactions. Returns `{ rowsWritten, warning?, stats: { filesBlamed, filesReused } }`
 * or `{ skipped: reason }`.
 *
 * @param {{db: import('better-sqlite3').Database, runId?: number, repoPath: string, commitSha: string,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{runBlames?: typeof defaultRunBlames, concurrency?: number, timeoutMs?: number}} [deps]
 * @returns {{rowsWritten: number, warning?: string} | {skipped: string}}
 */
export function runExtractBlame(ctx, deps = {}) {
  const { db, repoPath, commitSha, runId } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const runBlames = deps.runBlames ?? defaultRunBlames;
  const concurrency = deps.concurrency ?? BLAME_CONCURRENCY;
  const timeoutMs = deps.timeoutMs ?? BLAME_TIMEOUT_MS;
  if (!SHA_RE.test(commitSha)) throw new Error(`extract_blame: commitSha must be a full object sha (got ${commitSha})`);

  const reason = skipReason(db, runId, commitSha);
  if (reason) return { skipped: reason };

  // Every blameable file at the commit, flagged when an earlier snapshot
  // already blamed the same (blob, path): only changed files are blamed again.
  const files = db
    .prepare(
      `SELECT t.path AS path, t.blob_sha AS blobSha,
              EXISTS (SELECT 1 FROM raw_blame_range r WHERE r.blob_sha = t.blob_sha AND r.path = t.path) AS blamed
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?
          AND b.is_binary = 0
          AND b.is_generated = 0
          AND b.line_count > 0
        ORDER BY t.path`,
    )
    .all(commitSha);
  const jobs = files.filter((f) => f.blamed === 0).map(({ path, blobSha }) => ({ path, blobSha }));
  const stats = { filesBlamed: jobs.length, filesReused: files.length - jobs.length };

  const total = jobs.length;
  progress({ done: 0, total, unit: 'files', message: total === 0 ? 'Nothing to blame' : `Blaming ${total} files` });
  if (total === 0) return { rowsWritten: 0, stats };

  const q = {
    commitExists: db.prepare('SELECT 1 FROM raw_commit WHERE sha = ?'),
    deleteRanges: db.prepare('DELETE FROM raw_blame_range WHERE blob_sha = ? AND path = ?'),
    insertRange: db.prepare(
      'INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)',
    ),
  };
  const known = new Map();
  const commitKnown = (sha) => {
    let ok = known.get(sha);
    if (ok === undefined) {
      ok = q.commitExists.get(sha) !== undefined;
      known.set(sha, ok);
    }
    return ok;
  };
  const writeRanges = db.transaction((job, ranges) => {
    q.deleteRanges.run(job.blobSha, job.path);
    for (const r of ranges) q.insertRange.run(job.blobSha, job.path, r.startLine, r.lineCount, r.commitSha);
  });

  let rowsWritten = 0;
  let done = 0;
  let droppedLines = 0;
  let droppedFiles = 0;
  const failures = [];
  const step = Math.max(1, Math.floor(total / 100));

  runBlames(jobs, {
    repoPath,
    commitSha,
    concurrency,
    timeoutMs,
    onResult: ({ job, stdout, error }) => {
      let ranges = null;
      if (error) {
        failures.push({ path: job.path, message: (error.message || String(error)).split('\n')[0] });
      } else {
        try {
          ranges = parseBlamePorcelain(stdout);
        } catch (err) {
          failures.push({ path: job.path, message: err.message });
        }
      }
      if (ranges) {
        const kept = ranges.filter((r) => commitKnown(r.commitSha));
        if (kept.length < ranges.length) {
          droppedFiles++;
          for (const r of ranges) if (!commitKnown(r.commitSha)) droppedLines += r.lineCount;
        }
        writeRanges(job, kept);
        rowsWritten += kept.length;
      }
      done++;
      if (done % step === 0 || done === total) {
        progress({ done, total, unit: 'files', message: `Blamed ${done} / ${total} files` });
      }
    },
  });

  const warning = buildWarning(failures, droppedLines, droppedFiles);
  return warning ? { rowsWritten, warning, stats } : { rowsWritten, stats };
}

/** Registry entry for src/worker/stages/index.js. */
export const extractBlameStage = Object.freeze({
  id: 'extract_blame',
  label: 'Extract blame',
  ownsTransactions: true,
  run: (ctx) => runExtractBlame(ctx),
});
