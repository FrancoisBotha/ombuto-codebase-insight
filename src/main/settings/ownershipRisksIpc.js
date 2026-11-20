// Handlers behind IPC.SETTINGS_OWNERSHIP_RISKS_GET / SETTINGS_OWNERSHIP_RISKS_SET
// (epic 5 FR-150, OVHS-006). Pure of Electron: main injects the store and the
// open repo, so unit tests drive them without one.
//
// SET only saves. It never starts a run: the setting applies from the next
// analysis (main passes it to the worker at each run start).

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./ownershipRisksStore.js').createOwnershipRisksStore>} deps.ownershipRisks
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 */
export function createOwnershipRisksHandlers({ ownershipRisks, currentRepo } = {}) {
  if (!ownershipRisks || typeof ownershipRisks.get !== 'function' || typeof ownershipRisks.set !== 'function') {
    throw new TypeError('createOwnershipRisksHandlers needs the ownership risks store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createOwnershipRisksHandlers needs currentRepo()');

  return {
    /** @returns {'auto'|boolean|null}  the open repo's setting; null with no repo open */
    get() {
      const repo = currentRepo();
      return repo ? ownershipRisks.get(repo.repoId) : null;
    },

    /**
     * Validates and saves the open repo's setting. Does not start a run.
     * @param {unknown} value  'auto' | true | false
     * @returns {{ok: true, setting: 'auto'|boolean} | {ok: false, message: string}}
     */
    set(value) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      try {
        return { ok: true, setting: ownershipRisks.set(repo.repoId, value) };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },
  };
}
