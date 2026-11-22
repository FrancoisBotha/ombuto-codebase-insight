// Handlers behind IPC.SETTINGS_REPO_PREFERENCES_GET / _SET / _CURRENT (epic 33
// §7, REPSET-001). Pure of Electron: main injects the store and the open repo,
// so unit tests drive them without one.
//
// SET only saves. It never starts a run: the Analysis options apply from the
// next analysis, and the title bar colour is applied by the renderer.

/**
 * @param {object} deps
 * @param {ReturnType<import('./repoPreferencesStore.js').createRepoPreferencesStore>} deps.repoPreferences
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 */
export function createRepoPreferencesHandlers({ repoPreferences, currentRepo } = {}) {
  if (!repoPreferences || typeof repoPreferences.resolve !== 'function' || typeof repoPreferences.set !== 'function') {
    throw new TypeError('createRepoPreferencesHandlers needs the repo preferences store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createRepoPreferencesHandlers needs currentRepo()');

  const isRepoId = (value) => typeof value === 'string' && value !== '';

  return {
    /**
     * A repo's preferences: its stored values, or the new-repo defaults it would
     * copy when nothing is stored yet. Null for a missing repoId.
     */
    get(repoId) {
      return isRepoId(repoId) ? repoPreferences.resolve(repoId) : null;
    },

    /**
     * Validates and saves a partial patch for the repo. Does not start a run.
     * @returns {{ok: true, preferences: object} | {ok: false, message: string}}
     */
    set(repoId, patch) {
      try {
        return { ok: true, preferences: repoPreferences.set(repoId, patch) };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },

    /** The open repo's preferences, or null with no repo open. */
    current() {
      const repo = currentRepo();
      return repo && isRepoId(repo.repoId) ? repoPreferences.resolve(repo.repoId) : null;
    },
  };
}
