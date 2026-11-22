// Handlers behind IPC.SETTINGS_ANALYSIS_STAGES_GET / SETTINGS_ANALYSIS_STAGES_SET
// (epic 32 FR-189, PIPE-003). Pure of Electron: main injects the store and the
// open repo, so unit tests drive them without one.
//
// SET only saves. It never starts a run: the switches apply from the next
// analysis (main passes them to the worker as START_RUN.stages at each run start).

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./analysisStagesStore.js').createAnalysisStagesStore>} deps.analysisStages
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 */
export function createAnalysisStagesHandlers({ analysisStages, currentRepo } = {}) {
  if (!analysisStages || typeof analysisStages.get !== 'function' || typeof analysisStages.set !== 'function') {
    throw new TypeError('createAnalysisStagesHandlers needs the analysis stages store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createAnalysisStagesHandlers needs currentRepo()');

  return {
    /** @returns {Record<string, boolean>|null}  the open repo's switches; null with no repo open */
    get() {
      const repo = currentRepo();
      return repo ? analysisStages.get(repo.repoId) : null;
    },

    /**
     * Validates and saves switches for the open repo. Does not start a run.
     * @param {unknown} patch  `{[switchId]: boolean}`, any subset of the switch ids
     * @returns {{ok: true, switches: Record<string, boolean>} | {ok: false, message: string}}
     */
    set(patch) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      try {
        return { ok: true, switches: analysisStages.set(repo.repoId, patch) };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },
  };
}
