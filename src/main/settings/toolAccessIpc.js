// Handlers behind Settings > AI tool access (epic 36 §3.4 / §3.5, FR-201).
// Pure of Electron: main injects the store, the open repo and the resolved
// paths, so unit tests drive them without one. Everything is app-wide, not
// per repo, except the snippets, which are for the open repo.
//
//   getScopes / setScopes   IPC.SETTINGS_TOOL_SCOPES_GET / _SET (TOOLS-002)
//   get / set               IPC.TOOL_ACCESS_GET / _SET (TOOLS-005): the on/off
//                           switch and the scopes together
//   snippets                IPC.TOOL_ACCESS_SNIPPETS: the Claude Code, Codex and
//                           Cursor setup for the open repo (toolAccessSnippets.js)
//   recentCalls             IPC.TOOL_ACCESS_RECENT_CALLS: the last 50 calls of
//                           userData/tool-calls.jsonl (src/mcp/callLog.js)
//   tools                   IPC.TOOL_ACCESS_TOOLS: every registry tool with its
//                           scope and input schema, for Settings > MCP (TOOLS-009)
import { buildAgentSnippets } from './toolAccessSnippets.js';
import { readRecentCalls, RECENT_CALLS_LIMIT } from '../../mcp/callLog.js';
import { TOOL_SCOPES } from '../../shared/settings/toolScopes.js';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const SET_KEYS = new Set(['enabled', 'scopes']);

/**
 * @param {object} deps
 * @param {ReturnType<import('./toolAccessStore.js').createToolAccessStore>} deps.toolAccess
 * @param {() => ({path: string, name?: string}|null)} [deps.currentRepo]  the open repo
 * @param {() => {platform: string, electronPath: string, serverPath: string, userDataPath: string}} [deps.paths]
 * @param {() => string|null} [deps.userDataPath]  where tool-calls.jsonl lives
 * @param {(scopes?: Iterable<string>) => object[]} [deps.listTools]  the registry's listTools (src/main/ai/tools/registry.js)
 */
export function createToolAccessHandlers({ toolAccess, currentRepo = () => null, paths = null, userDataPath = () => null, listTools = null } = {}) {
  if (!toolAccess || typeof toolAccess.getScopes !== 'function' || typeof toolAccess.setScopes !== 'function') {
    throw new TypeError('createToolAccessHandlers needs the tool access store');
  }

  const state = () => ({ enabled: toolAccess.isEnabled(), scopes: toolAccess.getScopes() });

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

    /** @returns {{enabled: boolean, scopes: {metrics: true, raw: boolean, source: boolean, ai: boolean}}} */
    get: state,

    /**
     * Saves { enabled?: boolean, scopes?: { raw?, source?, ai? } }. The whole
     * patch is checked first, so a bad part saves nothing.
     * @param {unknown} patch
     * @returns {{ok: true, enabled: boolean, scopes: object} | {ok: false, message: string}}
     */
    set(patch) {
      if (!isPlainObject(patch)) return { ok: false, message: 'Tool access settings must be an object such as { enabled: true }' };
      const unknown = Object.keys(patch).find((k) => !SET_KEYS.has(k));
      if (unknown !== undefined) return { ok: false, message: `Unknown tool access setting ${JSON.stringify(unknown)}` };
      if (Object.hasOwn(patch, 'enabled') && typeof patch.enabled !== 'boolean') {
        return { ok: false, message: `Tool access must be on (true) or off (false), not ${JSON.stringify(patch.enabled)}` };
      }
      try {
        // setScopes throws before storing anything, and `enabled` is checked
        // above, so a rejected patch leaves both unchanged.
        if (Object.hasOwn(patch, 'scopes')) toolAccess.setScopes(patch.scopes);
        if (Object.hasOwn(patch, 'enabled')) toolAccess.setEnabled(patch.enabled);
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
      return { ok: true, ...state() };
    },

    /** The setup snippets for the open repo, or null when none is open. */
    snippets() {
      const repo = currentRepo();
      if (!repo?.path || typeof paths !== 'function') return null;
      return buildAgentSnippets({ ...paths(), repoPath: repo.path, repoName: repo.name });
    },

    /** @returns {{entries: ReturnType<typeof readRecentCalls>, limit: number}} */
    recentCalls() {
      return { entries: readRecentCalls({ userDataPath: userDataPath(), limit: RECENT_CALLS_LIMIT }), limit: RECENT_CALLS_LIMIT };
    },
    /**
     * Every tool the MCP server can offer, in registry order, whatever the
     * scopes: Settings marks the ones whose scope is off.
     * @returns {{tools: Array<{name: string, description: string, scope: string, rowCap: number, inputSchema: object}>}}
     */
    tools() {
      if (typeof listTools !== 'function') return { tools: [] };
      return {
        tools: listTools(TOOL_SCOPES).map((t) => ({
          name: t.name,
          description: t.description,
          scope: t.scope,
          rowCap: t.rowCap,
          inputSchema: t.inputSchema,
        })),
      };
    },
  };
}
