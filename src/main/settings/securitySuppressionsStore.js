// Per-repo security suppression rules (SECF-008, epic 29 FR-177), the
// Repository Settings "Suppressions" list: a rule id and an optional path glob
// (src/shared/security/suppressionRules.js). Persisted in main with
// electron-store next to the repo's exclusions: the same `exclusions` file,
// under its own `securitySuppressions` key, keyed by repoId. Nothing is
// written into the analysed repository. `createSecuritySuppressionsStore`
// takes any object with `get`/`set` so unit tests can use an in-memory store;
// `openSecuritySuppressionsStore` wires the real electron-store.

import {
  MAX_SUPPRESSION_RULES,
  normaliseSuppressionRule,
  normaliseSuppressionRules,
  sameSuppressionRule,
} from '../../shared/security/suppressionRules.js';

const KEY = 'securitySuppressions';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createSecuritySuppressionsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createSecuritySuppressionsStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  const requireRepo = (repoId, op) => {
    if (typeof repoId !== 'string' || repoId === '') throw new TypeError(`securitySuppressions.${op} requires a repoId`);
  };

  const get = (repoId) => {
    const all = readAll();
    return Object.hasOwn(all, repoId) ? normaliseSuppressionRules(all[repoId]) : [];
  };

  const write = (repoId, list) => {
    const all = readAll();
    if (list.length === 0) delete all[repoId];
    else all[repoId] = list;
    store.set(KEY, all);
    return list.map((r) => ({ ...r }));
  };

  const clear = (repoId) => {
    const all = readAll();
    if (!Object.hasOwn(all, repoId)) return;
    delete all[repoId];
    store.set(KEY, all);
  };

  return {
    /** The repo's normalised rules; [] when unset or corrupt. */
    get,

    /**
     * Validates and adds `rule` (a no-op when the same rule is stored) and
     * returns the stored list. Throws a TypeError for an invalid rule
     * (nothing is stored in that case).
     */
    add(repoId, rule) {
      requireRepo(repoId, 'add');
      const r = normaliseSuppressionRule(rule);
      if (!r.ok) throw new TypeError(`Invalid suppression rule: ${r.message}`);
      const list = get(repoId);
      if (list.some((x) => sameSuppressionRule(x, r.value))) return list;
      if (list.length >= MAX_SUPPRESSION_RULES) throw new TypeError(`At most ${MAX_SUPPRESSION_RULES} suppression rules can be saved.`);
      return write(repoId, [...list, r.value]);
    },

    /**
     * Removes `rule` (a no-op when it is not stored) and returns the stored
     * list. With no `rule` argument at all, deletes the repo's whole entry
     * (Forget repository, epic 37) and returns [].
     */
    remove(repoId, ...args) {
      if (args.length === 0) {
        clear(repoId);
        return [];
      }
      const [rule] = args;
      requireRepo(repoId, 'remove');
      const list = get(repoId);
      const next = list.filter((x) => !sameSuppressionRule(x, rule));
      return next.length === list.length ? list : write(repoId, next);
    },

    /** Deletes the repo's entry (no-op when there is none). */
    clear,
  };
}

/**
 * Opens the persistent store backed by electron-store, in the exclusions file
 * (src/main/settings/exclusionsStore.js) so the two lists sit together. In
 * the Electron main process `cwd` may be omitted (defaults to userData);
 * outside Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'exclusions', shared with the exclusions store)
 */
export async function openSecuritySuppressionsStore({ cwd, name = 'exclusions' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createSecuritySuppressionsStore({ store });
}
