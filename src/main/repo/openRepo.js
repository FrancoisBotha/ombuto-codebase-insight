// Repo-open orchestration for the main process (epic 1 FR-001, FR-003,
// FR-004, FR-009; epic 15 FR-095). Pure of Electron: main injects the recents
// and exclusions stores, the userData folder and a `startRun` that posts to the
// pipeline worker, so unit tests drive it against a fixture repository.
//
// open(folder):
//   1. validate the folder and resolve the git work-tree root;
//   2. resolve HEAD (sha, branch, commit time) through the safe git runner;
//   3. upsert the repo in recents, then seed its per-repo preferences from
//      the new-repo defaults when it has none (epic 33, before any START_RUN);
//   4. if the saved exclusions differ from those of the last completed run
//      (any commit) → close main's handles, remove the repo's data folder and
//      start a fresh run (rebuild: true);
//   5. else if insight.db holds a completed run for that HEAD with the same
//      exclusions → 'ready', no run (FR-009, NFR-005). Otherwise → start a
//      run → 'indexing'.
// refresh(): a full re-run of the current repo regardless of completed runs,
// rebuilding from empty when the exclusions changed (step 4).
// reanalyse(): the same run, reported as incremental (epic 14 FR-090).
// checkHead(): on window focus, moves the open repo to a new HEAD and says
// whether that commit has a snapshot; never starts a run (FR-091).
// Every startRun message carries the repo's saved exclusions.
import fs from 'node:fs';
import path from 'node:path';
import { validateRepoFolder } from './validateRepoFolder.js';
import { runGit as defaultRunGit, GitError } from '../../shared/git/gitRunner.js';
import { repoId as computeRepoId, insightDbPath, openInsightDb, removeRepoData } from '../../shared/db/insightDb.js';
import { exclusionsKey } from '../../shared/files/pathExclusions.js';
import { findCompletedRun, findLastCompletedRun } from '../queries/repoQueries.js';

/**
 * HEAD of a work tree: `{ sha, branch, committedAt }`; `branch` is null when
 * detached. Returns null for a repository with no commits yet.
 *
 * @param {string} repoRoot
 * @param {{runGit?: typeof defaultRunGit}} [deps]
 */
export async function resolveHead(repoRoot, { runGit = defaultRunGit } = {}) {
  let sha;
  let committedAt;
  try {
    const { stdout } = await runGit(['log', '-1', '--format=%H %ct', 'HEAD'], { cwd: repoRoot, timeoutMs: 15_000 });
    const [h, ct] = String(stdout).trim().split(/\s+/);
    sha = h;
    committedAt = Number.parseInt(ct, 10);
  } catch (err) {
    if (err instanceof GitError && err.code === 'EXIT' && /does not have any commits|unknown revision|ambiguous argument|bad default revision/i.test(err.stderr)) {
      return null;
    }
    throw err;
  }
  if (!/^[0-9a-f]{40,64}$/.test(sha ?? '')) return null;

  const { stdout: ref } = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, timeoutMs: 15_000 });
  const branchName = String(ref).trim();
  return {
    sha,
    branch: branchName === '' || branchName === 'HEAD' ? null : branchName,
    committedAt: Number.isFinite(committedAt) ? committedAt : null,
  };
}

/**
 * Reads the repo's completed runs from its insight.db, opening it readonly
 * only if the file exists: `forHead` is the latest done run for `headSha`,
 * `last` the latest done run of any commit (each with its `exclusions`).
 * Both null when there is no database, it is unreadable, or nothing is done.
 */
export function findCompletedRuns(repoRoot, headSha, { userDataPath, openDb = openInsightDb } = {}) {
  const none = { forHead: null, last: null };
  if (!fs.existsSync(insightDbPath(computeRepoId(repoRoot), { userDataPath }))) return none;
  let db = null;
  try {
    db = openDb(repoRoot, { userDataPath, readonly: true });
    return { forHead: findCompletedRun(db, headSha), last: findLastCompletedRun(db) };
  } catch {
    // A corrupt or mismatched database is treated as "not analysed": the
    // worker's writable open rebuilds an out-of-date file on the next run.
    return none;
  } finally {
    if (db?.open) db.close();
  }
}

/** Latest completed run for `headSha` (with its exclusions), or null. */
export function findCompletedRunFor(repoRoot, headSha, opts = {}) {
  return findCompletedRuns(repoRoot, headSha, opts).forHead;
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./recentsStore.js').createRecentsStore>} deps.recents
 * @param {ReturnType<import('../settings/exclusionsStore.js').createExclusionsStore>} deps.exclusions
 * @param {string} deps.userDataPath
 * @param {(msg: {repoPath: string, repoId: string, headSha: string, branch: string|null, committedAt: number|null,
 *               exclusions: string[]}) => (void|Promise<void>)} deps.startRun
 * @param {(repoId: string) => void} [deps.closeRepoHandles]  closes every insight.db handle main holds for the repo
 * @param {(repoId: string) => unknown} [deps.seedPreferences]  copies the new-repo defaults to a repo with no
 *        stored preferences (epic 33 REPSET-001); called on every open, before any startRun
 * @param {typeof removeRepoData} [deps.removeData]
 * @param {typeof defaultRunGit} [deps.runGit]
 * @param {typeof openInsightDb} [deps.openDb]
 */
export function createRepoOpener({
  recents,
  exclusions,
  userDataPath,
  startRun,
  closeRepoHandles = () => {},
  seedPreferences = () => {},
  removeData = removeRepoData,
  runGit = defaultRunGit,
  openDb = openInsightDb,
}) {
  if (!recents) throw new TypeError('createRepoOpener needs a recents store');
  if (!exclusions || typeof exclusions.get !== 'function') throw new TypeError('createRepoOpener needs the exclusions store');
  if (typeof userDataPath !== 'string' || userDataPath === '') throw new TypeError('createRepoOpener needs userDataPath');
  if (typeof startRun !== 'function') throw new TypeError('createRepoOpener needs startRun(msg)');

  /** The repo currently open in the app, or null. */
  let current = null;

  function describe(root, id, head, entry) {
    return {
      path: root,
      repoId: id,
      name: entry?.displayName ?? path.basename(root),
      headSha: head.sha,
      branch: head.branch,
      committedAt: head.committedAt,
      lastAnalysedAt: entry?.lastAnalysedAt ?? null,
    };
  }

  /** True when the last completed run (any commit) applied a different list (FR-095). */
  const exclusionsChanged = (saved, last) => last !== null && exclusionsKey(saved) !== exclusionsKey(last.exclusions);

  /**
   * Starts a run with the saved exclusions. With `rebuild`, main's handles
   * are closed and the repo's data folder removed first, so the run starts
   * from an empty insight.db.
   */
  async function launchRun(repo, saved, rebuild) {
    if (rebuild) {
      try {
        closeRepoHandles(repo.repoId);
        removeData(repo.repoId, { userDataPath });
      } catch (err) {
        return {
          ok: false,
          reason: 'rebuild-failed',
          message: `Could not clear the previous analysis to re-analyse with the new exclusions: ${err?.message ?? String(err)}`,
          repo,
        };
      }
    }
    try {
      await startRun({
        repoPath: repo.path,
        repoId: repo.repoId,
        headSha: repo.headSha,
        branch: repo.branch,
        committedAt: repo.committedAt,
        exclusions: [...saved],
      });
      return { ok: true, status: 'indexing', repo, run: null, rebuild };
    } catch (err) {
      return {
        ok: false,
        reason: 'run-failed',
        message: `Could not start the analysis: ${err?.message ?? String(err)}`,
        repo,
      };
    }
  }

  /** Re-runs the current repo at its current HEAD (from empty when the exclusions changed). */
  async function rerun() {
    if (!current) return { ok: false, reason: 'no-repo', message: 'No repository is open.' };
    let head;
    try {
      head = await resolveHead(current.path, { runGit });
    } catch (err) {
      return { ok: false, reason: 'git-error', message: `git could not read HEAD of "${current.path}": ${err?.message ?? err}` };
    }
    if (!head) return { ok: false, reason: 'no-commits', message: `"${current.path}" has no commits.` };
    const entry = recents.get(current.repoId);
    current = describe(current.path, current.repoId, head, entry);
    const saved = exclusions.get(current.repoId);
    const { last } = findCompletedRuns(current.path, head.sha, { userDataPath, openDb });
    return launchRun(current, saved, exclusionsChanged(saved, last));
  }

  return {
    /**
     * `rebuild` is true when the run starts from an empty database because
     * the exclusions changed since the last completed run.
     * @returns {Promise<{ok: true, status: 'ready'|'indexing', repo: object, run: object|null, rebuild: boolean} | {ok: false, reason: string, message: string}>}
     */
    async open(folderPath) {
      const valid = await validateRepoFolder(folderPath, { runGit });
      if (!valid.ok) return valid;
      const root = valid.root;

      let head;
      try {
        head = await resolveHead(root, { runGit });
      } catch (err) {
        return { ok: false, reason: 'git-error', message: `git could not read HEAD of "${root}": ${err?.message ?? err}` };
      }
      if (!head) {
        return {
          ok: false,
          reason: 'no-commits',
          message: `"${root}" has no commits yet. Commit something first, then open it again.`,
        };
      }

      const id = computeRepoId(root);
      const entry = recents.upsert({ path: root, repoId: id });
      // A first open copies the new-repo defaults now, so the first run's
      // flags (online lookups, module summaries, …) already follow them.
      seedPreferences(id);
      const repo = describe(root, id, head, entry);
      current = repo;

      const saved = exclusions.get(id);
      const { forHead, last } = findCompletedRuns(root, head.sha, { userDataPath, openDb });
      if (exclusionsChanged(saved, last)) return launchRun(repo, saved, true);
      if (forHead && exclusionsKey(saved) === exclusionsKey(forHead.exclusions)) {
        return { ok: true, status: 'ready', repo, run: forHead, rebuild: false };
      }
      return launchRun(repo, saved, false);
    },

    /** Full re-run of the current repo at its current HEAD (from empty when the exclusions changed). */
    refresh() {
      return rerun();
    },

    /**
     * Incremental re-analysis of the current repo at its current HEAD (epic 14
     * FR-090, ⌘R / sidebar refresh / Analyse Branch). Extraction skips known
     * blobs and commits (FR-087), so this only rebuilds from empty when the
     * exclusions changed (FR-095). Progress arrives as the usual run events.
     * @returns {Promise<{ok: true, status: 'indexing', repo: object, run: null, rebuild: boolean, incremental: boolean}
     *                   | {ok: false, reason: string, message: string}>}
     */
    async reanalyse() {
      const result = await rerun();
      return result.ok ? { ...result, incremental: !result.rebuild } : result;
    },

    /**
     * Compares the work tree's HEAD with the commit the app has open (epic 14
     * FR-091, on window focus). On a change the open repo moves to the new
     * HEAD, so queries read its snapshot (or find none), and the result says
     * whether that commit has a completed run with the saved exclusions.
     * Never starts a run.
     * @returns {Promise<{changed: false, reason?: string, headSha?: string}
     *   | {changed: true, repoId: string, previousSha: string, headSha: string, branch: string|null,
     *      committedAt: number|null, hasSnapshot: boolean}>}
     */
    async checkHead() {
      if (!current) return { changed: false, reason: 'no-repo' };
      const head = await resolveHead(current.path, { runGit });
      if (!head) return { changed: false, reason: 'no-commits' };
      if (head.sha === current.headSha && head.branch === current.branch) return { changed: false, headSha: head.sha };
      const previousSha = current.headSha;
      current = describe(current.path, current.repoId, head, recents.get(current.repoId));
      const saved = exclusions.get(current.repoId);
      const { forHead } = findCompletedRuns(current.path, head.sha, { userDataPath, openDb });
      return {
        changed: true,
        repoId: current.repoId,
        previousSha,
        headSha: head.sha,
        branch: head.branch,
        committedAt: head.committedAt,
        hasSnapshot: forHead !== null && exclusionsKey(saved) === exclusionsKey(forHead.exclusions),
      };
    },

    /** The repo currently open, or null. */
    current() {
      return current ? { ...current } : null;
    },

    /** Forget the current repo (after remove-from-recents, for example). */
    close() {
      current = null;
    },
  };
}
