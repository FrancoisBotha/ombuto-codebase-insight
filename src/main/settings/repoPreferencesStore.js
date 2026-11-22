// Per-repo preferences (epic 33 §7, FR-191, FR-192, REPSET-001): the title bar
// colour and the Analysis options, persisted in main with electron-store (the
// user-data settings JSON, never insight.db) and keyed by repoId, beside
// exclusionsStore, ownershipRisksStore, entryPointsStore and analysisStagesStore.
//
// settingsStore.js keeps its keys, which now mean "defaults for new
// repositories". A repo copies them the first time it is opened (`seed`, before
// its first START_RUN); after that, changing a default never changes the repo.
// `migrateRepoPreferences` is the one-time start-up migration that gives every
// recent repo the old global values, so nothing changes for anyone on upgrade
// (NFR-064).
//
// Validation is settingsStore's own: each value is checked by the matching
// settingsStore setter and read back through the matching getter, so invalid
// values are rejected (TypeError, same message, nothing stored) and corrupt
// stored values are coerced exactly as settingsStore does. `titleBarColor` is
// one of SETTINGS_SWATCHES or null (no colour).
//
// `createRepoPreferencesStore` takes any object with `get`/`set` so unit tests
// can use an in-memory store; `openRepoPreferencesStore` wires the real
// electron-store.

import { createSettingsStore } from './settingsStore.js';
import { SETTINGS_SWATCHES } from '../../shared/settings/titleBarSwatches.js';

/** The keys each repo stores. */
export const REPO_PREFERENCE_KEYS = Object.freeze([
  'titleBarColor',
  'historyRange',
  'onlineDependencyLookups',
  'secretScan',
  'moduleSummaries',
  'autoReanalyseOnBranchSwitch',
  'semanticSearch',
  'defaultRetrievalMode',
]);

/** No title bar colour: the default title bar. */
export const DEFAULT_TITLE_BAR_COLOR = null;

const KEY = 'repoPreferences';
/** Set once the start-up migration has seeded the recent repos. */
const MIGRATION_KEY = 'repoPreferencesMigration';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSwatch = (value) => typeof value === 'string' && SETTINGS_SWATCHES.includes(value);

/** Each settings-backed key's settingsStore getter and setter. */
const SETTINGS_ACCESSORS = Object.freeze({
  historyRange: ['getHistoryRange', 'setHistoryRange'],
  onlineDependencyLookups: ['getOnlineDependencyLookups', 'setOnlineDependencyLookups'],
  secretScan: ['getSecretScan', 'setSecretScan'],
  moduleSummaries: ['getModuleSummaries', 'setModuleSummaries'],
  autoReanalyseOnBranchSwitch: ['getAutoReanalyseOnBranchSwitch', 'setAutoReanalyseOnBranchSwitch'],
  semanticSearch: ['getSemanticSearch', 'setSemanticSearch'],
  defaultRetrievalMode: ['getDefaultRetrievalMode', 'setDefaultRetrievalMode'],
});

/** A settingsStore over a plain record (writes go to the record). */
const settingsView = (record) =>
  createSettingsStore({
    store: {
      get: (k, d) => (Object.hasOwn(record, k) ? record[k] : d),
      set: (k, v) => {
        record[k] = v;
      },
    },
  });

/** Every key, read through settingsStore's getters: corrupt or missing values become its defaults. */
function normalise(stored) {
  const record = isPlainObject(stored) ? stored : {};
  const view = settingsView(record);
  const out = { titleBarColor: isSwatch(record.titleBarColor) ? record.titleBarColor : DEFAULT_TITLE_BAR_COLOR };
  for (const [key, [getter]] of Object.entries(SETTINGS_ACCESSORS)) out[key] = view[getter]();
  return out;
}

/** Throws a TypeError (settingsStore's message) for an unknown key or an invalid value. */
function validatePatch(patch) {
  if (!isPlainObject(patch)) {
    throw new TypeError(`Repository preferences must be an object of key → value, not ${JSON.stringify(patch)}`);
  }
  const scratch = settingsView({});
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'titleBarColor') {
      if (value !== null && !isSwatch(value)) {
        throw new TypeError(`title bar colour must be one of ${SETTINGS_SWATCHES.join(', ')}, or null`);
      }
    } else if (Object.hasOwn(SETTINGS_ACCESSORS, key)) {
      scratch[SETTINGS_ACCESSORS[key][1]](value);
    } else {
      throw new TypeError(`Unknown repository preference ${JSON.stringify(key)}`);
    }
  }
}

function requireRepoId(repoId, where) {
  if (typeof repoId !== 'string' || repoId === '') throw new TypeError(`repoPreferences.${where} requires a repoId`);
}

/**
 * The values a newly opened repo copies: settingsStore's current values (the
 * "defaults for new repositories") and no title bar colour.
 * @param {ReturnType<typeof createSettingsStore>} settings
 */
export function newRepoDefaults(settings) {
  const out = { titleBarColor: DEFAULT_TITLE_BAR_COLOR };
  for (const [key, [getter]] of Object.entries(SETTINGS_ACCESSORS)) out[key] = settings[getter]();
  return out;
}

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 * @param {() => object} options.defaults  the new-repo defaults, read when needed (newRepoDefaults(settings))
 */
export function createRepoPreferencesStore({ store, defaults } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createRepoPreferencesStore needs a store with get(key, default) and set(key, value)');
  }
  if (typeof defaults !== 'function') throw new TypeError('createRepoPreferencesStore needs defaults()');

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };
  const storedFor = (all, repoId) => (Object.hasOwn(all, repoId) && isPlainObject(all[repoId]) ? all[repoId] : null);

  return {
    /** Whether the repo has stored preferences (it was seeded or set). */
    has(repoId) {
      return storedFor(readAll(), repoId) !== null;
    },

    /** The repo's stored preferences (every key), or null when nothing is stored. */
    get(repoId) {
      const stored = storedFor(readAll(), repoId);
      return stored ? normalise(stored) : null;
    },

    /** The repo's stored preferences, or the current new-repo defaults when nothing is stored. */
    resolve(repoId) {
      const stored = storedFor(readAll(), repoId);
      return normalise(stored ?? defaults());
    },

    /**
     * Applies `patch` (any subset of REPO_PREFERENCE_KEYS) to the repo's
     * values (the new-repo defaults when nothing is stored yet) and stores
     * every key. Returns the stored values. Throws a TypeError for a missing
     * repoId, a patch that is not an object, an unknown key or an invalid
     * value (nothing stored).
     */
    set(repoId, patch) {
      requireRepoId(repoId, 'set');
      validatePatch(patch);
      const all = readAll();
      const values = normalise({ ...(storedFor(all, repoId) ?? normalise(defaults())), ...patch });
      store.set(KEY, { ...all, [repoId]: values });
      return { ...values };
    },

    /**
     * Copies the current new-repo defaults to a repo with nothing stored. A
     * repo that already has values keeps them.
     * @returns {{seeded: boolean, preferences: object}}
     */
    seed(repoId) {
      requireRepoId(repoId, 'seed');
      const all = readAll();
      const stored = storedFor(all, repoId);
      if (stored) return { seeded: false, preferences: normalise(stored) };
      const values = normalise(defaults());
      store.set(KEY, { ...all, [repoId]: values });
      return { seeded: true, preferences: { ...values } };
    },

    /** Deletes the repo's entry (no-op when there is none). */
    remove(repoId) {
      const all = readAll();
      if (!Object.hasOwn(all, repoId)) return;
      delete all[repoId];
      store.set(KEY, all);
    },

    /** Whether the one-time start-up migration has run. */
    isMigrated() {
      return isPlainObject(store.get(MIGRATION_KEY, null));
    },

    /** Records that the start-up migration has run. */
    markMigrated({ at = new Date().toISOString(), seeded = [] } = {}) {
      store.set(MIGRATION_KEY, { at, seeded: [...seeded] });
    },
  };
}

/**
 * The one-time start-up migration (epic 33 §3, NFR-064): every repo in the
 * recents list without stored preferences gets the current global settings
 * values as its own, then the marker is written. Once the marker is there it
 * does nothing, so edited repo values are never overwritten and repos are
 * never re-seeded.
 *
 * @param {object} deps
 * @param {ReturnType<typeof createRepoPreferencesStore>} deps.repoPreferences
 * @param {{list: () => Array<{repoId: string}>}} deps.recents
 * @param {() => string} [deps.now]
 * @returns {{migrated: boolean, seeded: string[]}}
 */
export function migrateRepoPreferences({ repoPreferences, recents, now = () => new Date().toISOString() } = {}) {
  if (!repoPreferences || !recents) throw new TypeError('migrateRepoPreferences needs repoPreferences and recents');
  if (repoPreferences.isMigrated()) return { migrated: false, seeded: [] };
  const seeded = [];
  for (const entry of recents.list()) {
    if (typeof entry?.repoId !== 'string' || entry.repoId === '') continue;
    if (repoPreferences.seed(entry.repoId).seeded) seeded.push(entry.repoId);
  }
  repoPreferences.markMigrated({ at: now(), seeded });
  return { migrated: true, seeded };
}

/**
 * Opens the persistent store backed by electron-store. In the Electron main
 * process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests) pass an absolute `cwd`.
 *
 * @param {object} options
 * @param {() => object} options.defaults  the new-repo defaults (newRepoDefaults(settings))
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'repo-preferences')
 */
export async function openRepoPreferencesStore({ cwd, name = 'repo-preferences', defaults } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createRepoPreferencesStore({ store, defaults });
}
