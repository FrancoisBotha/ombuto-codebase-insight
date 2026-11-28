// Per-repo author aliases (epic 46 FR-228, AUTHID-009): the Repository
// Settings Contributors section's merges, splits and kind overrides, a list of
// { authors: [{ name, email }], kind?, standalone? } entries
// (src/shared/history/authorAliases.js). Persisted in main with electron-store
// in its own author-aliases file, keyed by repoId; nothing is written into the
// analysed repository. `createAuthorAliasesStore` takes any object with
// `get`/`set` so unit tests can use an in-memory store; `openAuthorAliasesStore`
// wires the real electron-store.

import { normaliseAuthorAliases, validateAuthorAliases } from '../../shared/history/authorAliases.js';

const KEY = 'authorAliases';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createAuthorAliasesStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createAuthorAliasesStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's normalised alias list; [] when unset or corrupt. */
    get(repoId) {
      const all = readAll();
      return Object.hasOwn(all, repoId) ? normaliseAuthorAliases(all[repoId]) : [];
    },

    /**
     * Validates and replaces the repo's list (an empty list removes the
     * entry) and returns what was stored. Throws a TypeError for an invalid
     * list or repoId (nothing stored in that case).
     */
    set(repoId, list) {
      if (typeof repoId !== 'string' || repoId === '') throw new TypeError('authorAliases.set requires a repoId');
      const r = validateAuthorAliases(list);
      if (!r.ok) throw new TypeError(r.message);
      const all = readAll();
      if (r.value.length === 0) {
        if (!Object.hasOwn(all, repoId)) return [];
        delete all[repoId];
      } else {
        all[repoId] = r.value;
      }
      store.set(KEY, all);
      return normaliseAuthorAliases(r.value);
    },

    /** Deletes the repo's entry (Forget repository; no-op when there is none). */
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
 * @param {string} [options.name]  file name without extension (default 'author-aliases')
 */
export async function openAuthorAliasesStore({ cwd, name = 'author-aliases' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createAuthorAliasesStore({ store });
}
