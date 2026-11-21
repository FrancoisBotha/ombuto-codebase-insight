// Handlers behind IPC.SETTINGS_ENTRY_POINTS_GET / SETTINGS_ENTRY_POINTS_SET
// (FLOW-002, epic 27 FR-167). Pure of Electron: main injects the entry points
// store, the open repo and a reader for how the head commit's Transform
// resolved the user entry points (metric_entry_point_user), so unit tests
// drive them without an insight.db.
//
// SET only saves. It never starts a run: the list applies from the next
// analysis (main passes it to the worker as START_RUN.userEntryPoints).
// It is not part of the rebuild keys (exclusions, extractor version), so a
// refresh reuses every extracted blob and only Transform's output changes.

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./entryPointsStore.js').createEntryPointsStore>} deps.entryPoints
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 * @param {(repo: object) => (Array<{spec: string, status: string, entryId: string|null}> | null)} deps.readApplied
 *        the head commit's metric_entry_point_user rows in setting order, or null when it has no analysis yet
 */
export function createEntryPointsHandlers({ entryPoints, currentRepo, readApplied } = {}) {
  if (!entryPoints || typeof entryPoints.get !== 'function' || typeof entryPoints.set !== 'function') {
    throw new TypeError('createEntryPointsHandlers needs the entry points store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createEntryPointsHandlers needs currentRepo()');
  if (typeof readApplied !== 'function') throw new TypeError('createEntryPointsHandlers needs readApplied(repo)');

  const appliedOf = (repo) => {
    const rows = readApplied(repo);
    return Array.isArray(rows) ? rows : [];
  };

  /** True when the saved list is not the one the head commit's Transform applied. */
  const isPending = (saved, applied) =>
    saved.length !== applied.length || saved.some((spec, i) => applied[i]?.spec !== spec);

  return {
    /**
     * @returns {{entries: Array<{spec: string, status: string, resolved: boolean|null}>, pending: boolean} | null}
     *          status: resolved | unknown_path | unknown_symbol | ambiguous_symbol | excluded, or pending when the
     *          head commit has not applied the entry yet (resolved null)
     */
    get() {
      const repo = currentRepo();
      if (!repo) return null;
      const saved = entryPoints.get(repo.repoId);
      const applied = appliedOf(repo);
      const bySpec = new Map(applied.map((r) => [r.spec, r]));
      const entries = saved.map((spec) => {
        const row = bySpec.get(spec);
        if (!row) return { spec, status: 'pending', resolved: null };
        return { spec, status: row.status, resolved: row.status === 'resolved' };
      });
      return { entries, pending: isPending(saved, applied) };
    },

    /**
     * Validates through the store and saves. Does not start a run.
     * @param {unknown} entries
     * @returns {{ok: true, entries: string[], pending: boolean} | {ok: false, message: string}}
     */
    set(entries) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      let stored;
      try {
        stored = entryPoints.set(repo.repoId, entries);
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
      return { ok: true, entries: stored, pending: isPending(stored, appliedOf(repo)) };
    },
  };
}

/**
 * The head commit's metric_entry_point_user rows, in setting order (the
 * readApplied reader main passes to the handlers). [] for a commit analysed
 * with no user entry points.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Array<{spec: string, status: string, entryId: string|null}>}
 */
export function readAppliedUserEntryPoints(db, commitSha) {
  return db
    .prepare('SELECT spec, status, entry_id AS entryId FROM metric_entry_point_user WHERE commit_sha = ? ORDER BY position')
    .all(commitSha);
}
