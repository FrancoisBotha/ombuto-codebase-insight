// Handlers behind IPC.SETTINGS_SECURITY_SUPPRESSIONS_LIST / _ADD / _REMOVE
// (SECF-008, epic 29 FR-177). Pure of Electron: main injects the suppressions
// store and the open repo, so unit tests drive them without an insight.db.
//
// ADD and REMOVE only save. They never start a run: the rules apply from the
// next analysis (main passes them to the worker as
// START_RUN.securitySuppressions and Transform marks matching findings
// suppressed, reason repo). They are not part of the rebuild keys
// (exclusions, extractor version), so a refresh re-matches no blob and only
// metric_security_finding changes.

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./securitySuppressionsStore.js').createSecuritySuppressionsStore>} deps.suppressions
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 */
export function createSecuritySuppressionsHandlers({ suppressions, currentRepo } = {}) {
  if (!suppressions || typeof suppressions.get !== 'function' || typeof suppressions.add !== 'function' || typeof suppressions.remove !== 'function') {
    throw new TypeError('createSecuritySuppressionsHandlers needs the security suppressions store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createSecuritySuppressionsHandlers needs currentRepo()');

  /** Runs a store change for the open repo; a change applies from the next analysis. */
  const change = (op) => {
    const repo = currentRepo();
    if (!repo) return { ok: false, message: NO_REPO };
    try {
      return { ok: true, rules: op(repo.repoId), pending: true };
    } catch (err) {
      return { ok: false, message: err?.message ?? String(err) };
    }
  };

  return {
    /** @returns {{rules: Array<{ruleId: string, path: string|null}>} | null} null with no repo open */
    list() {
      const repo = currentRepo();
      if (!repo) return null;
      return { rules: suppressions.get(repo.repoId) };
    },

    /**
     * @param {unknown} rule  `{ ruleId, path? }`
     * @returns {{ok: true, rules: Array<{ruleId: string, path: string|null}>, pending: true} | {ok: false, message: string}}
     */
    add: (rule) => change((repoId) => suppressions.add(repoId, rule)),

    /**
     * @param {unknown} rule  `{ ruleId, path? }`
     * @returns {{ok: true, rules: Array<{ruleId: string, path: string|null}>, pending: true} | {ok: false, message: string}}
     */
    remove: (rule) => change((repoId) => suppressions.remove(repoId, rule)),
  };
}
