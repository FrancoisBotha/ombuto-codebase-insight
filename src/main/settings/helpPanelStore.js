// The help panel's open state and width (epic 21 HELP-006, FR-144), app-wide
// settings persisted in main with electron-store so they survive a restart.
// `createHelpPanelStore` takes any object with `get`/`set` so unit tests can
// use an in-memory store; `openHelpPanelStore` wires the real electron-store.

import { HELP_PANEL_DEFAULTS, clampHelpPanelWidth, normaliseHelpPanelState } from '../../shared/help/helpPanel.js';

const KEY = 'helpPanel';

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createHelpPanelStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createHelpPanelStore needs a store with get(key, default) and set(key, value)');
  }

  const read = () => normaliseHelpPanelState(store.get(KEY, HELP_PANEL_DEFAULTS));

  return {
    /** `{ open, width }`; the defaults (closed, 340 px) when unset or corrupt. */
    get() {
      return read();
    },

    /**
     * Saves `open` and/or `width` (clamped to 280–560 px) and returns the
     * stored state. Throws a TypeError on a bad value, keeping what is stored.
     * @param {{open?: boolean, width?: number}} patch
     */
    set(patch) {
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new TypeError('help panel settings must be an object { open?, width? }');
      }
      const next = read();
      if ('open' in patch) {
        if (typeof patch.open !== 'boolean') throw new TypeError('help panel open must be true or false');
        next.open = patch.open;
      }
      if ('width' in patch) {
        if (typeof patch.width !== 'number' || !Number.isFinite(patch.width)) {
          throw new TypeError('help panel width must be a number of pixels');
        }
        next.width = clampHelpPanelWidth(patch.width);
      }
      store.set(KEY, next);
      return { ...next };
    },
  };
}

/**
 * Opens the persistent store backed by electron-store. In the Electron main
 * process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'help-panel')
 */
export async function openHelpPanelStore({ cwd, name = 'help-panel' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: { ...HELP_PANEL_DEFAULTS } },
  });
  return createHelpPanelStore({ store });
}
