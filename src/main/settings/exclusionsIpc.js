// Handlers behind IPC.SETTINGS_EXCLUSIONS_GET / SETTINGS_EXCLUSIONS_SET (epic
// 15 FR-093, FR-095). Pure of Electron: main injects the exclusions store, the
// open repo and a reader for the repo's last completed run, so unit tests
// drive them without an insight.db.
//
// SET only saves. It never starts a run: re-analysis goes through the
// existing REPO_REFRESH, which rebuilds when the saved list differs from the
// one the last completed run applied (EXCL-003).

import { exclusionsKey } from '../../shared/files/pathExclusions.js';

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./exclusionsStore.js').createExclusionsStore>} deps.exclusions
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 * @param {(repo: object) => ({exclusions: string[], excludedFiles?: number|null} | null)} deps.readLastRun
 *        the repo's last completed run (any commit), or null when none / no database yet
 */
export function createExclusionsHandlers({ exclusions, currentRepo, readLastRun } = {}) {
  if (!exclusions || typeof exclusions.get !== 'function' || typeof exclusions.set !== 'function') {
    throw new TypeError('createExclusionsHandlers needs the exclusions store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createExclusionsHandlers needs currentRepo()');
  if (typeof readLastRun !== 'function') throw new TypeError('createExclusionsHandlers needs readLastRun(repo)');

  /** The last completed run's applied list and count, or nulls before any completed run. */
  function applied(repo) {
    const run = readLastRun(repo);
    if (!run) return { applied: null, excludedFiles: null };
    return {
      applied: Array.isArray(run.exclusions) ? [...run.exclusions] : [],
      excludedFiles: Number.isInteger(run.excludedFiles) ? run.excludedFiles : null,
    };
  }

  // Same rule as the repo opener (FR-095): only a completed run can be out of
  // date; before one exists the next run applies the saved list anyway.
  const isPending = (saved, appliedList) => appliedList !== null && exclusionsKey(saved) !== exclusionsKey(appliedList);

  return {
    /**
     * @returns {{patterns: string[], applied: string[]|null, excludedFiles: number|null, pending: boolean} | null}
     */
    get() {
      const repo = currentRepo();
      if (!repo) return null;
      const patterns = exclusions.get(repo.repoId);
      const last = applied(repo);
      return { patterns, ...last, pending: isPending(patterns, last.applied) };
    },

    /**
     * Validates through the exclusions store and saves. Does not start a run.
     * @param {unknown} patterns
     * @returns {{ok: true, patterns: string[], pending: boolean} | {ok: false, message: string}}
     */
    set(patterns) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      let stored;
      try {
        stored = exclusions.set(repo.repoId, patterns);
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
      return { ok: true, patterns: stored, pending: isPending(stored, applied(repo).applied) };
    },
  };
}
