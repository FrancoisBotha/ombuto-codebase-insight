// Per-repo pipeline stage switches (epic 32 §3, FR-189, PIPE-003), persisted
// in main with electron-store (the user-data settings JSON, never insight.db)
// and keyed by repoId, like ownershipRisksStore.js. The switch ids, defaults
// and "needs" relation come from src/shared/pipeline/stageSwitches.js.
//
// A repo with nothing stored gets every switch on (defaultSwitches), so
// existing repos behave as before. Main reads the repo's switches at each run
// start and passes them to the worker as START_RUN.stages. Nothing is written
// into the analysed repository. `createAnalysisStagesStore` takes any object
// with `get`/`set` so unit tests can use an in-memory store;
// `openAnalysisStagesStore` wires the real electron-store.

import { STAGE_SWITCHES, defaultSwitches, switchById } from '../../shared/pipeline/stageSwitches.js';

const KEY = 'analysisStages';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Every known switch, defaults on; stored `false` wins, anything else reads as on. */
function normalise(stored) {
  const switches = defaultSwitches();
  if (!isPlainObject(stored)) return switches;
  for (const id of Object.keys(switches)) {
    if (stored[id] === false) switches[id] = false;
  }
  return switches;
}

/** A switch whose `needs` is off is off too (Extract history off → Extract blame off). */
function applyNeeds(switches) {
  for (const s of STAGE_SWITCHES) {
    if (s.needs !== null && switches[s.needs] !== true) switches[s.id] = false;
  }
  return switches;
}

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createAnalysisStagesStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createAnalysisStagesStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's switches `{[switchId]: boolean}`; every switch on when nothing is stored. */
    get(repoId) {
      const all = readAll();
      return applyNeeds(normalise(Object.hasOwn(all, repoId) ? all[repoId] : null));
    },

    /**
     * Applies `patch` (`{[switchId]: boolean}`, any subset) to the repo's
     * switches, then the needs relation, and stores every switch. Returns
     * the stored switches. Throws a TypeError for a missing repoId, a patch
     * that is not an object, an unknown switch id or a non-boolean value
     * (nothing stored).
     */
    set(repoId, patch) {
      if (typeof repoId !== 'string' || repoId === '') {
        throw new TypeError('analysisStages.set requires a repoId');
      }
      if (!isPlainObject(patch)) {
        throw new TypeError(`Stage switches must be an object of switch id → boolean, not ${JSON.stringify(patch)}`);
      }
      for (const [id, value] of Object.entries(patch)) {
        if (!switchById(id)) throw new TypeError(`Unknown stage switch ${JSON.stringify(id)}`);
        if (typeof value !== 'boolean') {
          throw new TypeError(`Stage switch ${id} must be true or false, not ${JSON.stringify(value)}`);
        }
      }
      const all = readAll();
      const switches = applyNeeds({ ...normalise(Object.hasOwn(all, repoId) ? all[repoId] : null), ...patch });
      store.set(KEY, { ...all, [repoId]: switches });
      return { ...switches };
    },

    /** Deletes the repo's entry (back to every switch on; no-op when there is none). */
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
 * @param {string} [options.name]  file name without extension (default 'analysis-stages')
 */
export async function openAnalysisStagesStore({ cwd, name = 'analysis-stages' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createAnalysisStagesStore({ store });
}
