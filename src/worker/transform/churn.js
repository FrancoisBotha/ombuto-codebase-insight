// Churn and first/last commit time per file at HEAD, following renames
// (FR-019, epic 3). Fills metric_file.churn_commits, churn_lines,
// first_commit_at and last_commit_at from raw_commit / raw_commit_file.
//
// Rename following: commits are walked newest first, in topological order
// from the analysed commit. A map from "the name this file had at this point
// in history" to its HEAD path starts as the identity over HEAD's paths. Each
// commit's file rows are credited to the HEAD path their name maps to; then,
// looking further back:
//   - R (rename old_path → path): the file was called old_path before, so
//     old_path now maps to the same HEAD path and path stops mapping;
//   - A (added) and C (copied): the file did not exist before this commit, so
//     path stops mapping. An older, unrelated file that once used the same
//     name is not credited. A copy starts a new file: the copy source keeps
//     its own history;
//   - M / D: no change to the map.
// Chains of renames resolve naturally (z ← y ← x), and a name that was
// renamed away and later reused stays with the right file.
//
// churn_lines is lines added + deleted; binary changes (NULL line counts)
// count as commits but add 0. Times are raw_commit.committed_at. Merge
// commits carry no file rows (git log shows no diff for merges), so they do
// not count. Pure apart from `loadFileChurn`, which reads raw_* only.

/**
 * pipeline_stage.error for a stage switched off for this repo. Same text as
 * OFF_FOR_REPO_REASON in src/shared/pipeline/stageSwitches.js (the PIPE-008
 * tests check they match). Not imported: that registry names ai_* tables, and
 * Load reporting's modules must not (NFR-021).
 */
const OFF_FOR_REPO_REASON = 'Off for this repo';

/** Change types that mean "this path did not exist before this commit". */
const STARTS_FILE = new Set(['A', 'C']);

/**
 * Orders the commits reachable from `headSha` newest first: every commit
 * comes before its parents (topological), ties broken by committed_at,
 * newest first. Commits not reachable from HEAD are left out; parents not in
 * `commits` are ignored.
 *
 * @param {string} headSha
 * @param {Iterable<{sha: string, parentShas: string[], committedAt: number}>} commits
 * @returns {string[]}
 */
export function orderNewestFirst(headSha, commits) {
  const bySha = new Map();
  for (const c of commits) bySha.set(c.sha, c);
  if (!bySha.has(headSha)) return [];

  // Reachable set and, within it, how many children each commit has.
  const children = new Map([[headSha, 0]]);
  const stack = [headSha];
  while (stack.length > 0) {
    const sha = stack.pop();
    for (const p of bySha.get(sha).parentShas) {
      if (!bySha.has(p)) continue;
      if (!children.has(p)) {
        children.set(p, 0);
        stack.push(p);
      }
      children.set(p, children.get(p) + 1);
    }
  }

  // Kahn's algorithm: a commit is ready once all its children are emitted.
  // The ready set is about as wide as the number of concurrent branches, so a
  // linear scan for the newest is cheap.
  const order = [];
  const ready = [headSha];
  while (ready.length > 0) {
    let best = 0;
    for (let i = 1; i < ready.length; i++) {
      if (bySha.get(ready[i]).committedAt > bySha.get(ready[best]).committedAt) best = i;
    }
    const sha = ready[best];
    ready[best] = ready[ready.length - 1];
    ready.pop();
    order.push(sha);
    for (const p of bySha.get(sha).parentShas) {
      if (!children.has(p)) continue;
      const left = children.get(p) - 1;
      children.set(p, left);
      if (left === 0) ready.push(p);
    }
  }
  return order;
}

/**
 * Walks history newest first, following renames as described at the top of
 * this file, and calls `onTouch(headPath, commit, file)` for every commit
 * file row credited to a HEAD path. A commit listing the same file twice
 * calls it twice; visitors that count commits dedupe on `commit.sha`.
 *
 * @template {{sha: string, files: Array<{path: string, oldPath: string|null, changeType: string}>}} C
 * @param {Iterable<string>} headPaths  paths at HEAD
 * @param {Iterable<C>} commitsNewestFirst
 * @param {(headPath: string, commit: C, file: C['files'][number]) => void} onTouch
 */
export function followRenames(headPaths, commitsNewestFirst, onTouch) {
  const nameToHead = new Map();
  for (const p of headPaths) nameToHead.set(p, p);

  for (const commit of commitsNewestFirst) {
    if (nameToHead.size === 0) break; // every HEAD file's history is complete
    const renames = [];
    for (const file of commit.files) {
      const head = nameToHead.get(file.path);
      if (head === undefined) continue;
      onTouch(head, commit, file);
      if (file.changeType === 'R' && file.oldPath) renames.push([file.path, file.oldPath, head]);
      else if (STARTS_FILE.has(file.changeType)) nameToHead.delete(file.path);
    }
    // Apply renames after the whole commit so a swap (a → b, b → a) in one
    // commit maps both names correctly.
    for (const [newPath] of renames) nameToHead.delete(newPath);
    for (const [, oldPath, head] of renames) nameToHead.set(oldPath, head);
  }
}

/**
 * Computes churn per HEAD path from history walked newest first. `onTouch`,
 * when given, is called alongside in the same walk (see `followRenames`), so
 * other per-file history metrics need no second pass over raw_commit_file.
 *
 * @param {Iterable<string>} headPaths  paths at HEAD
 * @param {Iterable<{sha: string, committedAt: number, authorId?: number,
 *          files: Array<{path: string, oldPath: string|null, changeType: string,
 *                        linesAdded: number|null, linesDeleted: number|null}>}>} commitsNewestFirst
 * @param {Parameters<typeof followRenames>[2]} [onTouch]
 * @returns {Map<string, {churnCommits: number, churnLines: number, firstCommitAt: number|null, lastCommitAt: number|null}>}
 */
export function computeChurn(headPaths, commitsNewestFirst, onTouch) {
  const churn = new Map();
  const paths = [...headPaths];
  for (const p of paths) {
    churn.set(p, { churnCommits: 0, churnLines: 0, firstCommitAt: null, lastCommitAt: null, lastSha: null });
  }

  followRenames(paths, commitsNewestFirst, (head, commit, file) => {
    const agg = churn.get(head);
    if (agg.lastSha !== commit.sha) {
      agg.lastSha = commit.sha;
      agg.churnCommits++;
      if (agg.lastCommitAt === null || commit.committedAt > agg.lastCommitAt) agg.lastCommitAt = commit.committedAt;
      if (agg.firstCommitAt === null || commit.committedAt < agg.firstCommitAt) agg.firstCommitAt = commit.committedAt;
    }
    agg.churnLines += (file.linesAdded ?? 0) + (file.linesDeleted ?? 0);
    if (onTouch) onTouch(head, commit, file);
  });

  for (const agg of churn.values()) delete agg.lastSha;
  return churn;
}

/**
 * True when Extract history produced usable history for `commitSha`: the
 * commit is in raw_commit and, when the transform runs inside a pipeline run
 * that has an extract_history stage, that stage finished `done` (a skipped or
 * failed stage means shallow or unreadable history, even if an earlier run
 * left raw_commit rows behind).
 *
 * One exception (epic 32 §3, PIPE-008): a stage skipped with "Off for this
 * repo" did not look at git at all, so the commits an earlier run extracted
 * are still the history. It counts as available when the commit is in
 * raw_commit, and churn, co-change and hotspots use the history up to the
 * last time Extract history ran.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {number|null|undefined} runId
 * @returns {boolean}
 */
export function historyAvailable(db, commitSha, runId) {
  if (runId !== null && runId !== undefined) {
    const stage = db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'extract_history'").get(runId);
    const switchedOff = stage?.status === 'skipped' && stage.error === OFF_FOR_REPO_REASON;
    if (stage && stage.status !== 'done' && !switchedOff) return false;
  }
  return db.prepare('SELECT 1 FROM raw_commit WHERE sha = ?').get(commitSha) !== undefined;
}

/**
 * Reads the analysed commit's history from raw_commit / raw_commit_file and
 * returns churn per HEAD path, or `null` when history is not available
 * ("not analysed yet": the caller leaves the columns NULL). Only commits in
 * the history window count: committed at or after raw_snapshot.history_since
 * (NULL = full history), so churn, first/last commit and the `onTouch`
 * visitors (ownership commit counts) all honour the history range. Rename
 * following only needs the window's own commits: renames older than the
 * window can't move a path inside it.
 *
 * `onTouch` is passed through to `computeChurn`; commits carry `authorId`
 * (raw_commit.author_id).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, runId?: number|null, headPaths: Iterable<string>,
 *          onTouch?: Parameters<typeof followRenames>[2]}} args
 * @returns {ReturnType<typeof computeChurn> | null}
 */
export function loadFileChurn(db, { commitSha, runId = null, headPaths, onTouch }) {
  if (!historyAvailable(db, commitSha, runId)) return null;

  const commits = db
    .prepare('SELECT sha, parent_shas, committed_at, author_id FROM raw_commit')
    .all()
    .map((r) => ({
      sha: r.sha,
      parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '),
      committedAt: r.committed_at,
      authorId: r.author_id,
    }));
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  // The history window (epic 14 FR-092): commits before
  // raw_snapshot.history_since are left out; NULL = full history.
  const since = db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').pluck().get(commitSha) ?? null;
  const order = orderNewestFirst(commitSha, commits).filter((sha) => since === null || bySha.get(sha).committedAt >= since);

  const filesOf = db.prepare(`
    SELECT path, old_path, change_type, lines_added, lines_deleted
    FROM raw_commit_file WHERE commit_sha = ?`);
  function* history() {
    for (const sha of order) {
      const c = bySha.get(sha);
      yield {
        sha,
        committedAt: c.committedAt,
        authorId: c.authorId,
        files: filesOf.all(sha).map((r) => ({
          path: r.path,
          oldPath: r.old_path,
          changeType: r.change_type,
          linesAdded: r.lines_added,
          linesDeleted: r.lines_deleted,
        })),
      };
    }
  }
  return computeChurn(headPaths, history(), onTouch);
}
