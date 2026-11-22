// Handlers behind IPC.REPORT_MODEL, REPORT_SETTINGS_GET and
// REPORT_SETTINGS_SET (epic 22 FR-151, FR-152, SHARE-001). Pure of Electron:
// main injects its `query` (runs a function against the open repo's readonly
// insight.db, or returns null without a repo or database), the open repo,
// the report settings store and the settings the model reads (the repo's
// single-owner risks setting and the app's secret scan switch).
//
// model(options?): options `{ sections?, includeNames? }` override the repo's
// stored choice for that call only (the Share Report preview and export send
// the checklist's current state); missing parts take the stored values.
// Without a repo or database the model is unavailable with "Analyse a
// repository first.", never an error. Malformed options throw a TypeError.
//
// The AI narrative section (SHARE-006) comes from the injected
// narrative(db, repo, { sections, includeNames }) (the AI service's
// reportNarrativeHandlers.forModel): the stored text for this commit and
// section choice, or why there is none. Without it the narrative is not
// generated yet.
import { buildReportModel, emptyReportModel, NO_REPO_REASON } from './reportModel.js';
import { validateReportSettingsPatch } from './reportSettingsStore.js';
import { normaliseReportSettings, normaliseReportSections, REPORT_SECTION_KEYS } from '../../shared/report/reportSections.js';

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {(fn: (db: import('better-sqlite3').Database, repo: {repoId: string, headSha: string, name?: string}) => any) => any} deps.query
 * @param {() => ({repoId: string, headSha?: string, name?: string} | null)} deps.currentRepo
 * @param {ReturnType<import('./reportSettingsStore.js').createReportSettingsStore>} deps.reportSettings
 * @param {(repoId: string) => ('auto'|boolean)} [deps.ownershipRisksSetting]
 * @param {(repo: {repoId: string}) => boolean} [deps.secretScan]  the analysed repo's own "Scan for secrets"
 *        (epic 33 REPSET-002: main reads repoPreferences for repo.repoId, not the app-wide default)
 * @param {(db: import('better-sqlite3').Database, repo: object, settings: {sections: string[], includeNames: boolean}) => object|null} [deps.narrative]
 */
export function createReportHandlers({ query, currentRepo, reportSettings, ownershipRisksSetting = () => 'auto', secretScan = () => true, narrative = null } = {}) {
  if (typeof query !== 'function') throw new TypeError('createReportHandlers needs query(fn)');
  if (typeof currentRepo !== 'function') throw new TypeError('createReportHandlers needs currentRepo()');
  if (!reportSettings || typeof reportSettings.get !== 'function' || typeof reportSettings.set !== 'function') {
    throw new TypeError('createReportHandlers needs the report settings store');
  }

  const settingsFor = (repo) => (repo ? reportSettings.get(repo.repoId) : normaliseReportSettings(null));

  return {
    /** The report model for the open repo's analysed commit. */
    model(options = null) {
      if (options !== null && options !== undefined) validateReportSettingsPatch(options);
      const repo = currentRepo();
      const stored = settingsFor(repo);
      const sections = options?.sections ?? stored.sections;
      const includeNames = options?.includeNames ?? stored.includeNames;
      const narrativeFor = (db, open) => {
        if (typeof narrative !== 'function') return null;
        try {
          return narrative(db, open, { sections: normaliseReportSections(sections, REPORT_SECTION_KEYS), includeNames: includeNames === true }) ?? null;
        } catch {
          return null;
        }
      };
      const model = query((db, open) =>
        buildReportModel(db, open.headSha, {
          narrative: narrativeFor(db, open),
          sections,
          includeNames,
          repoName: open.name ?? null,
          ownershipRisksSetting: ownershipRisksSetting(open.repoId),
          secretScan: secretScan(open) !== false,
        }),
      );
      return model ?? emptyReportModel(repo?.headSha ?? null, NO_REPO_REASON, { sections, includeNames, repoName: repo?.name ?? null });
    },

    /** @returns {{sections: string[], includeNames: boolean} | null}  null with no repo open */
    getSettings() {
      const repo = currentRepo();
      return repo ? reportSettings.get(repo.repoId) : null;
    },

    /**
     * Saves the open repo's choice (a `{ sections?, includeNames? }` patch).
     * @returns {{ok: true, settings: {sections: string[], includeNames: boolean}} | {ok: false, message: string}}
     */
    setSettings(patch) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      try {
        return { ok: true, settings: reportSettings.set(repo.repoId, patch) };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },
  };
}
