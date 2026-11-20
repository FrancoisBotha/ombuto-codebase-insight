// Per-repo "single-owner risks" setting (epic 5 FR-150, OVHS-006), persisted
// in main with electron-store and keyed by repoId, like the exclusions store.
// Values: 'auto' (the default: nothing is stored), true or false. Nothing is
// written into the analysed repository. `createOwnershipRisksStore` takes any
// object with `get`/`set` so unit tests can use an in-memory store;
// `openOwnershipRisksStore` wires the real electron-store.

import {
  OWNERSHIP_RISKS_AUTO,
  isOwnershipRisksSetting,
  normaliseOwnershipRisksSetting,
} from '../../shared/report/ownershipRisks.js';

const KEY = 'ownershipRisks';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createOwnershipRisksStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createOwnershipRisksStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's setting: 'auto' (unset or corrupt), true or false. */
    get(repoId) {
      const all = readAll();
      return Object.hasOwn(all, repoId) ? normaliseOwnershipRisksSetting(all[repoId]) : OWNERSHIP_RISKS_AUTO;
    },

    /**
     * Stores true / false for `repoId`; 'auto' removes the entry. Returns the
     * stored setting. Throws a TypeError for anything else (nothing stored).
     */
    set(repoId, value) {
      if (typeof repoId !== 'string' || repoId === '') {
        throw new TypeError('ownershipRisks.set requires a repoId');
      }
      if (!isOwnershipRisksSetting(value)) {
        throw new TypeError(`Single-owner risks must be 'auto', true or false, not ${JSON.stringify(value)}`);
      }
      const all = readAll();
      if (value === OWNERSHIP_RISKS_AUTO) {
        if (Object.hasOwn(all, repoId)) {
          delete all[repoId];
          store.set(KEY, all);
        }
        return OWNERSHIP_RISKS_AUTO;
      }
      store.set(KEY, { ...all, [repoId]: value });
      return value;
    },

    /** Deletes the repo's entry (back to 'auto'; no-op when there is none). */
    remove(repoId) {
      const all = readAll();
      if (!Object.hasOwn(all, repoId)) return;
      delete all[repoId];
      store.set(KEY, all);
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
 * @param {string} [options.name]  file name without extension (default 'ownership-risks')
 */
export async function openOwnershipRisksStore({ cwd, name = 'ownership-risks' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createOwnershipRisksStore({ store });
}
