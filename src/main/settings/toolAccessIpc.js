// Handlers behind IPC.SETTINGS_TOOL_SCOPES_GET / SETTINGS_TOOL_SCOPES_SET
// (TOOLS-002, epic 36 §3.4; the Settings > AI tool access panel, TOOLS-005,
// uses them). Pure of Electron: main injects the store, so unit tests drive
// them without one. The scopes are app-wide, not per repo.

/**
 * @param {object} deps
 * @param {ReturnType<import('./toolAccessStore.js').createToolAccessStore>} deps.toolAccess
 */
export function createToolAccessHandlers({ toolAccess } = {}) {
  if (!toolAccess || typeof toolAccess.getScopes !== 'function' || typeof toolAccess.setScopes !== 'function') {
    throw new TypeError('createToolAccessHandlers needs the tool access store');
  }

  return {
    /** @returns {{metrics: true, raw: boolean, source: boolean, ai: boolean}} */
    getScopes() {
      return toolAccess.getScopes();
    },

    /**
     * Validates and saves a partial patch, e.g. { source: false }.
     * @param {unknown} patch
     * @returns {{ok: true, scopes: object} | {ok: false, message: string}}
     */
    setScopes(patch) {
      try {
        return { ok: true, scopes: toolAccess.setScopes(patch) };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },
  };
}
