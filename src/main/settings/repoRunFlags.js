// START_RUN's Analysis flags from the repo being analysed (epic 33 §3 "Main
// reads per-repo values", FR-192, REPSET-002). Since epic 33 the app-wide
// settings only mean "defaults for new repositories"; every run carries the
// repo's own onlineLookups, secretScan, moduleSummaries, historyMonths and
// semanticSearch from repoPreferencesStore.js. A repo with nothing stored
// resolves to the new-repo defaults, and openRepo seeds a first-opened repo
// before its first START_RUN (REPSET-001), so the flags are the same either way.
//
// The stage-switch feature flags (secretScan, moduleSummaries, semanticSearch)
// go through stageGlobalsFromPreferences, the one place that resolves a stage
// switch's globalSetting against the repo (src/shared/pipeline/stageSwitches.js).

import { historyRangeMonths } from './settingsStore.js';
import { stageGlobalsFromPreferences } from '../../shared/pipeline/stageSwitches.js';

/**
 * The five START_RUN Analysis flags for a repo's preferences.
 * @param {object} preferences  repoPreferences.resolve(repoId)
 * @returns {{onlineLookups: boolean, secretScan: boolean, moduleSummaries: boolean,
 *            historyMonths: number|null, semanticSearch: boolean}}
 */
export function repoRunFlags(preferences) {
  const prefs = preferences && typeof preferences === 'object' ? preferences : {};
  const globals = stageGlobalsFromPreferences(prefs);
  return {
    onlineLookups: prefs.onlineDependencyLookups,
    secretScan: globals.secretScan,
    moduleSummaries: globals.moduleSummaries,
    historyMonths: historyRangeMonths(prefs.historyRange),
    semanticSearch: globals.semanticSearch,
  };
}

/**
 * The START_RUN Analysis flags for the repo being analysed, read at run start.
 * main.js spreads this into the one workerManager.startRun every run goes
 * through (first analysis, refresh, re-analyse, the head-change monitor's
 * automatic re-analysis).
 *
 * @param {{resolve: (repoId: string) => object}} repoPreferences
 * @param {string} repoId
 */
export function runFlagsFor(repoPreferences, repoId) {
  if (!repoPreferences || typeof repoPreferences.resolve !== 'function') {
    throw new TypeError('runFlagsFor needs the repo preferences store');
  }
  return repoRunFlags(repoPreferences.resolve(repoId));
}
