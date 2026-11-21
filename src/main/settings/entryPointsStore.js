// Per-repo user-defined entry points (FLOW-002, epic 27 FR-167), the
// Repository Settings "Entry points" list, persisted in main with
// electron-store and keyed by repoId, like the exclusions store. Nothing is
// written into the analysed repository or into insight.db. Each entry is a
// file path or `path#symbol` (src/shared/files/userEntryPoints.js); entries
// whose file or symbol does not exist are kept (Transform reports them as
// unresolved). `createEntryPointsStore` takes any object with `get`/`set` so
// unit tests can use an in-memory store; `openEntryPointsStore` wires the
// real electron-store.

import { MAX_USER_ENTRY_POINTS, normaliseUserEntryPoint, normaliseUserEntryPoints } from '../../shared/files/userEntryPoints.js';

const KEY = 'entryPoints';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createEntryPointsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createEntryPointsStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's normalised entries; [] when unset or corrupt. */
    get(repoId) {
      const all = readAll();
      return Object.hasOwn(all, repoId) ? normaliseUserEntryPoints(all[repoId]) : [];
    },

    /**
     * Validates and normalises `entries`, stores them for `repoId` and returns
     * the stored list. Throws a TypeError naming the first invalid entry
     * (nothing is stored in that case).
     */
    set(repoId, entries) {
      if (typeof repoId !== 'string' || repoId === '') throw new TypeError('entryPoints.set requires a repoId');
      if (!Array.isArray(entries)) throw new TypeError('entryPoints.set requires an array of entry points');
      for (const spec of entries) {
        const r = normaliseUserEntryPoint(spec);
        if (!r.ok) throw new TypeError(`Invalid entry point ${JSON.stringify(spec)}: ${r.message}`);
      }
      const list = normaliseUserEntryPoints(entries);
      if (new Set(entries.map((e) => normaliseUserEntryPoint(e).value)).size > MAX_USER_ENTRY_POINTS) {
        throw new TypeError(`At most ${MAX_USER_ENTRY_POINTS} entry points can be saved.`);
      }
      const all = readAll();
      if (list.length === 0) delete all[repoId];
      else all[repoId] = list;
      store.set(KEY, all);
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
 * Opens the persistent store backed by electron-store. In the Electron main
 * process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'entry-points')
 */
export async function openEntryPointsStore({ cwd, name = 'entry-points' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createEntryPointsStore({ store });
}
