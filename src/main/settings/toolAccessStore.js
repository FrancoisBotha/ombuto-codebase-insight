// Settings > AI tool access scopes (TOOLS-002, epic 36 §3.4, FR-199),
// persisted in main with electron-store under toolAccess.scopes as
// { raw, source, ai } booleans. Nothing stored means every scope on; metrics
// is always on and is never stored. The scopes apply to both tool callers
// (the MCP server and Investigate). The on/off switch is toolAccess.enabled
// (off unless true; saved by setEnabled, TOOLS-005); each setter keeps the
// other keys. `createToolAccessStore` takes any
// object with `get`/`set` so unit tests can use an in-memory store;
// `openToolAccessStore` wires the real electron-store.
import { TOOL_SCOPES, TOGGLEABLE_TOOL_SCOPES, ALWAYS_ON_TOOL_SCOPE } from '../../shared/settings/toolScopes.js';

const KEY = 'toolAccess';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createToolAccessStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createToolAccessStore needs a store with get(key, default) and set(key, value)');
  }

  const readAccess = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? value : {};
  };

  /** The stored toggles, a corrupt or missing value read as on. */
  const readToggles = () => {
    const stored = readAccess().scopes;
    const scopes = isPlainObject(stored) ? stored : {};
    return Object.fromEntries(TOGGLEABLE_TOOL_SCOPES.map((s) => [s, scopes[s] !== false]));
  };

  const getScopes = () => ({ [ALWAYS_ON_TOOL_SCOPE]: true, ...readToggles() });

  return {
    /**
     * Settings > AI tool access on/off (toolAccess.enabled, TOOLS-004). Off
     * by default: anything but a stored `true` is off.
     */
    isEnabled() {
      return readAccess().enabled === true;
    },

    /**
     * Saves the on/off switch (TOOLS-005), keeping the scopes. Throws a
     * TypeError (nothing stored) for a non-boolean.
     * @param {boolean} enabled
     * @returns {boolean}
     */
    setEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new TypeError(`Tool access must be on (true) or off (false), not ${JSON.stringify(enabled)}`);
      store.set(KEY, { ...readAccess(), enabled });
      return enabled;
    },

    /** @returns {{metrics: true, raw: boolean, source: boolean, ai: boolean}} */
    getScopes,

    /** The scopes that are on, in TOOL_SCOPES order (what listTools / callTool take). */
    enabledScopes() {
      const scopes = getScopes();
      return TOOL_SCOPES.filter((s) => scopes[s]);
    },

    /**
     * Saves a partial patch such as { source: false } and returns every scope.
     * Throws a TypeError (nothing stored) for an unknown scope, a non-boolean
     * value or metrics: false.
     */
    setScopes(patch) {
      if (!isPlainObject(patch)) throw new TypeError('Tool scopes must be an object such as { source: false }');
      for (const [scope, value] of Object.entries(patch)) {
        if (scope === ALWAYS_ON_TOOL_SCOPE) {
          if (value !== true) throw new TypeError(`The ${ALWAYS_ON_TOOL_SCOPE} scope is always on`);
          continue;
        }
        if (!TOGGLEABLE_TOOL_SCOPES.includes(scope)) throw new TypeError(`Unknown tool scope ${JSON.stringify(scope)}`);
        if (typeof value !== 'boolean') throw new TypeError(`The ${scope} scope must be true or false, not ${JSON.stringify(value)}`);
      }
      const next = readToggles();
      for (const scope of TOGGLEABLE_TOOL_SCOPES) if (Object.hasOwn(patch, scope)) next[scope] = patch[scope];
      store.set(KEY, { ...readAccess(), scopes: next });
      return getScopes();
    },
  };
}

/**
 * Opens the persistent store backed by electron-store. In the Electron main
 * process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests, and the MCP server, TOOLS-004) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'tool-access')
 */
export async function openToolAccessStore({ cwd, name = 'tool-access' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createToolAccessStore({ store });
}
