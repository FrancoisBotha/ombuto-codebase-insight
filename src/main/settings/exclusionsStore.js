// Per-repo analysis exclusions (epic 15 FR-093), persisted in main with
// electron-store and keyed by repoId. Nothing is written into the analysed
// repository. Lists hold normalised patterns (see shared/files/pathExclusions)
// and are empty by default. `createExclusionsStore` takes any object with
// `get`/`set` so unit tests can use an in-memory store; `openExclusionsStore`
// wires the real electron-store.

import { normalisePattern, normalisePatterns } from '../../shared/files/pathExclusions.js';

const KEY = 'exclusions';

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createExclusionsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createExclusionsStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's normalised patterns; [] when unset or corrupt. */
    get(repoId) {
      const all = readAll();
      if (!Object.hasOwn(all, repoId)) return [];
      return normalisePatterns(all[repoId]);
    },

    /**
     * Validates and normalises `patterns`, stores them for `repoId` and
     * returns the stored list. Throws a TypeError naming the first invalid
     * pattern (nothing is stored in that case).
     */
    set(repoId, patterns) {
      if (typeof repoId !== 'string' || repoId === '') {
        throw new TypeError('exclusions.set requires a repoId');
      }
      if (!Array.isArray(patterns)) {
        throw new TypeError('exclusions.set requires an array of patterns');
      }
      for (const pattern of patterns) {
        const result = normalisePattern(pattern);
        if (!result.ok) {
          throw new TypeError(`Invalid exclusion pattern ${JSON.stringify(pattern)}: ${result.message}`);
        }
      }
      const list = normalisePatterns(patterns);
      store.set(KEY, { ...readAll(), [repoId]: list });
      return [...list];
    },

    /** Deletes the repo's entry (no-op when there is none). */
    remove(repoId) {
      const all = readAll();
      if (!Object.hasOwn(all, repoId)) return;
      delete all[repoId];
      store.set(KEY, all);
    },
  };
}

/**
 * Opens the persistent exclusions store backed by electron-store. In the
 * Electron main process `cwd` may be omitted (defaults to userData); outside
 * Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'exclusions')
 */
export async function openExclusionsStore({ cwd, name = 'exclusions' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createExclusionsStore({ store });
}
