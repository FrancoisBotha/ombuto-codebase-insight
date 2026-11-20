// Per-repo Share Report settings (epic 22 FR-151, SHARE-001): the chosen
// sections and "Include contributor names", persisted in main with
// electron-store keyed by repoId (like the exclusions and single-owner risks
// stores). Nothing is written into the analysed repository.
// `createReportSettingsStore` takes any object with `get`/`set` so unit tests
// can use an in-memory store; `openReportSettingsStore` wires electron-store.
import {
  DEFAULT_REPORT_SETTINGS,
  isReportSection,
  normaliseReportSections,
  normaliseReportSettings,
} from '../../shared/report/reportSections.js';

const KEY = 'reportSettings';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const defaults = () => ({ sections: [...DEFAULT_REPORT_SETTINGS.sections], includeNames: DEFAULT_REPORT_SETTINGS.includeNames });

/**
 * Validates a settings patch `{ sections?, includeNames? }`; throws a
 * TypeError for anything malformed.
 */
export function validateReportSettingsPatch(patch) {
  if (!isPlainObject(patch)) throw new TypeError('Report settings must be an object { sections?, includeNames? }');
  if (patch.sections !== undefined) {
    if (!Array.isArray(patch.sections)) throw new TypeError('Report sections must be a list of section keys');
    const bad = patch.sections.find((k) => !isReportSection(k));
    if (bad !== undefined) throw new TypeError(`Unknown report section ${JSON.stringify(bad)}`);
  }
  if (patch.includeNames !== undefined && typeof patch.includeNames !== 'boolean') {
    throw new TypeError('includeNames must be true or false');
  }
  return patch;
}

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createReportSettingsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createReportSettingsStore needs a store with get(key, default) and set(key, value)');
  }

  const readAll = () => {
    const value = store.get(KEY, {});
    return isPlainObject(value) ? { ...value } : {};
  };

  return {
    /** The repo's `{ sections, includeNames }`: the defaults when unset, normalised when corrupt. */
    get(repoId) {
      const all = readAll();
      return Object.hasOwn(all, repoId) ? normaliseReportSettings(all[repoId]) : defaults();
    },

    /**
     * Merges `patch` ({ sections?, includeNames? }) into the repo's settings
     * and stores them. Returns the stored settings. Throws a TypeError for a
     * missing repoId or a malformed patch (nothing stored).
     */
    set(repoId, patch) {
      if (typeof repoId !== 'string' || repoId === '') throw new TypeError('reportSettings.set requires a repoId');
      validateReportSettingsPatch(patch);
      const all = readAll();
      const current = Object.hasOwn(all, repoId) ? normaliseReportSettings(all[repoId]) : defaults();
      const next = {
        sections: patch.sections === undefined ? current.sections : normaliseReportSections(patch.sections),
        includeNames: patch.includeNames === undefined ? current.includeNames : patch.includeNames,
      };
      store.set(KEY, { ...all, [repoId]: next });
      return { sections: [...next.sections], includeNames: next.includeNames };
    },

    /** Deletes the repo's entry (back to the defaults; no-op when there is none). */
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
 * @param {string} [options.name]  file name without extension (default 'report-settings')
 */
export async function openReportSettingsStore({ cwd, name = 'report-settings' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: {} },
  });
  return createReportSettingsStore({ store });
}
