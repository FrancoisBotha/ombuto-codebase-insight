// App settings persisted in main with electron-store (Architecture §3: the
// renderer never touches disk). Today it holds one value: the Complexity
// screen's warn/critical thresholds preset (epic 2 FR-014), so the choice
// survives an app restart. `createSettingsStore` takes any object with
// `get`/`set` so unit tests can use an in-memory store; `openSettingsStore`
// wires the real electron-store.

/** The two threshold presets the Complexity screen offers, as 'warn/critical'. */
export const THRESHOLD_PRESETS = Object.freeze(['10/20', '15/30']);
export const DEFAULT_THRESHOLD_PRESET = '10/20';

const THRESHOLDS_KEY = 'complexityThresholds';

const isPreset = (value) => typeof value === 'string' && THRESHOLD_PRESETS.includes(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createSettingsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createSettingsStore needs a store with get(key, default) and set(key, value)');
  }

  return {
    /** The stored thresholds preset; the default when unset or corrupt. */
    getComplexityThresholds() {
      const value = store.get(THRESHOLDS_KEY, DEFAULT_THRESHOLD_PRESET);
      return isPreset(value) ? value : DEFAULT_THRESHOLD_PRESET;
    },

    /** Stores a preset ('10/20' or '15/30') and returns it; throws on anything else. */
    setComplexityThresholds(value) {
      if (!isPreset(value)) {
        throw new TypeError(`thresholds must be one of ${THRESHOLD_PRESETS.join(', ')}`);
      }
      store.set(THRESHOLDS_KEY, value);
      return value;
    },
  };
}

/**
 * Opens the persistent settings store backed by electron-store. In the
 * Electron main process `cwd` may be omitted (defaults to userData); outside
 * Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'settings')
 */
export async function openSettingsStore({ cwd, name = 'settings' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [THRESHOLDS_KEY]: DEFAULT_THRESHOLD_PRESET },
  });
  return createSettingsStore({ store });
}
