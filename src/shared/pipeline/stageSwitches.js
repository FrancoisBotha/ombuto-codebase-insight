// Per-repo pipeline stage switches (epic 32 §3, §7, §8): the one registry that
// main (analysisStagesStore, START_RUN), the worker (stageRunner,
// deps_secrets) and the renderer (Analysis Pipeline screen) share.
//
// A switch only decides whether a stage runs. Turning it off never removes
// data: the stage is skipped with OFF_FOR_REPO_REASON and its
// delete-then-insert step does not run. Results keyed by commit
// (`carryForward`) are copied unchanged to a new commit from the newest
// commit that ran the stage. Stage ids match src/worker/stages/index.js and
// the pipeline_stage.stage values in docs/Data Model/Schema.ddl;
// tests/unit/shared/pipeline/stageSwitches.test.js checks both.
//
// Independence audit (PIPE-001, 2026-11-22), against the stages' real SQL
// reads in src/worker/stages/*, the modules they import, and
// src/worker/report/providers.js. The three disagreements it raised were
// resolved by PIPE-008:
// - extract_history reads only raw_commit / raw_author / raw_commit_file /
//   raw_snapshot and its own earlier pipeline_run + pipeline_stage rows (the
//   incremental "known tips"). Independent. historyAvailable()
//   (src/worker/transform/churn.js) counts a stage skipped with "Off for
//   this repo" as history available when the analysed commit is in
//   raw_commit, so Transform keeps churn and co-change from the history up
//   to the last run (PIPE-008).
// - extract_blame reads raw_tree_entry, raw_blob, raw_blame_range,
//   raw_commit and this run's extract_history pipeline_stage row. Needs
//   extract_history, as the epic says.
// - deps_secrets reads only raw_* rows (lockfiles, blob content, tree
//   entries, packages, advisories; raw_blame_range optionally for
//   first_seen_sha). Independent. providers.js drops the secrets sub-score
//   and secret risks when ctx.secretScan === false (Settings off); Load
//   reporting passes secretScan true when ctx.secretFindingsCarried, so
//   carried findings reach the report (PIPE-008). scanSecrets also deletes
//   the commit's findings before checking ctx.secretScan (epic §1 already
//   notes this). Dependencies read from metric_dependency(_advisory) in
//   providers.js need no flag.
// - ai_enrichment reads metric_module in the worker; main's summary service
//   (src/main/ai/moduleSummaries.js) also reads metric_file and
//   metric_module_edge. All are Transform output (always runs), so it is
//   still independent; epic §3 now says so (PIPE-008). ai_module_summary is read only by main and the screens.
// - embed_code reads raw_tree_entry, raw_blob, raw_blob_content,
//   raw_symbol, raw_function and raw_code_chunk. Independent, as the epic
//   says. providers.js reads neither its nor ai_enrichment's output.

/** The pipeline_run.stage_switches `state` values (epic 32 §7). */
export const SWITCH_STATE = Object.freeze({
  RAN: 'ran',
  OFF: 'off',
  CARRIED: 'carried', // copied unchanged from `fromCommit`
  OFF_GLOBAL: 'off_global',
});

export const SWITCH_STATES = Object.freeze(Object.values(SWITCH_STATE));

/** pipeline_stage.error for a stage switched off for this repo. */
export const OFF_FOR_REPO_REASON = 'Off for this repo';
/** Shown (and locked) on Extract blame while Extract history is off. */
export const NEEDS_HISTORY_REASON = 'Needs Extract history';
/**
 * Shown when the repo's own Analysis option for the stage is off (epic 33:
 * the option lives in Repository Settings, REPSET-005; was "Off in Settings").
 */
export const OFF_IN_SETTINGS_REASON = 'Off in Repository Settings';

const entry = ({ id, stage, label, needs = null, carryForward = [], globalSetting = null }) =>
  Object.freeze({ id, stage, label, needs, carryForward: Object.freeze([...carryForward]), globalSetting });

/**
 * The switchable stages, in pipeline order. `stage` is the worker stage the
 * switch controls (Dependencies and Secret scan are two parts of
 * deps_secrets); `needs` is the switch that must be on for this one to run;
 * `carryForward` lists the commit-keyed tables to copy to a new commit while
 * off; `globalSetting` is the repo preference key (repoPreferencesStore.js,
 * epic 33; the same name as the settingsStore default) whose `false` wins.
 */
export const STAGE_SWITCHES = Object.freeze([
  entry({ id: 'extract_history', stage: 'extract_history', label: 'Extract history' }),
  entry({ id: 'extract_blame', stage: 'extract_blame', label: 'Extract blame', needs: 'extract_history' }),
  entry({ id: 'dependencies', stage: 'deps_secrets', label: 'Dependencies', carryForward: ['metric_dependency', 'metric_dependency_advisory', 'metric_dependency_skipped_lockfile'] }),
  entry({ id: 'secret_scan', stage: 'deps_secrets', label: 'Secret scan', carryForward: ['metric_secret_finding'], globalSetting: 'secretScan' }),
  entry({ id: 'ai_enrichment', stage: 'ai_enrichment', label: 'AI enrichment', carryForward: ['ai_module_summary'], globalSetting: 'moduleSummaries' }),
  entry({ id: 'embed_code', stage: 'embed_code', label: 'Embed code', globalSetting: 'semanticSearch' }),
]);

export const SWITCH_IDS = Object.freeze(STAGE_SWITCHES.map((s) => s.id));

/** Stages that always run, with the lock tooltip the screen shows. */
export const LOCKED_STAGES = Object.freeze([
  Object.freeze({ stage: 'extract_files', label: 'Extract files', reason: 'Every other stage depends on this' }),
  Object.freeze({ stage: 'transform', label: 'Transform structure & history', reason: 'Reporting and every screen read what it builds' }),
  Object.freeze({ stage: 'load_reporting', label: 'Load reporting', reason: 'Every screen reads the snapshot it builds' }),
]);

/** The registry entry for a switch id, or null. */
export function switchById(id) {
  return STAGE_SWITCHES.find((s) => s.id === id) ?? null;
}

/** Every switch on: what a repo with nothing stored gets. */
export function defaultSwitches() {
  return Object.fromEntries(SWITCH_IDS.map((id) => [id, true]));
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Resolves the stored per-repo switches against the repo's feature switches
 * (secret scan, module summaries, semantic search: the repo's own values
 * since epic 33, see stageGlobalsFromPreferences) for a run. Missing, unknown or non-boolean stored values count as on. A global
 * setting counts as off only when it is exactly `false`, and it wins over
 * the repo switch. A switch whose `needs` does not run is off with
 * NEEDS_HISTORY_REASON.
 *
 * @param {unknown} stored  `{[switchId]: boolean}` from analysisStagesStore
 * @param {Record<string, unknown>} [globalSettings]  e.g. `{secretScan, moduleSummaries, semanticSearch}`
 * @returns {Record<string, {run: boolean, state: 'ran'|'off'|'off_global', reason: string|null}>}
 *          `state` is the planned state; the runner records `carried` once it copies results.
 */
export function resolveSwitches(stored, globalSettings = {}) {
  const repo = isPlainObject(stored) ? stored : {};
  const globals = isPlainObject(globalSettings) ? globalSettings : {};
  const resolved = {};
  for (const s of STAGE_SWITCHES) {
    if (s.globalSetting !== null && globals[s.globalSetting] === false) {
      resolved[s.id] = { run: false, state: SWITCH_STATE.OFF_GLOBAL, reason: OFF_IN_SETTINGS_REASON };
    } else if (s.needs !== null && resolved[s.needs]?.run !== true) {
      resolved[s.id] = { run: false, state: SWITCH_STATE.OFF, reason: NEEDS_HISTORY_REASON };
    } else if (repo[s.id] === false) {
      resolved[s.id] = { run: false, state: SWITCH_STATE.OFF, reason: OFF_FOR_REPO_REASON };
    } else {
      resolved[s.id] = { run: true, state: SWITCH_STATE.RAN, reason: null };
    }
  }
  return resolved;
}

/**
 * The one place a switch's `globalSetting` is resolved against a repo (epic
 * 33, REPSET-002): since epic 33 these are the repo's own Analysis options
 * (repoPreferencesStore.js), not the app-wide settings, which only mean
 * "defaults for new repositories". Picks each `globalSetting` key from the
 * repo's preferences, e.g. `{secretScan, moduleSummaries, semanticSearch}`.
 * main builds START_RUN's matching flags from it, so the worker's
 * resolveSwitches(startRun.stages, {secretScan, moduleSummaries,
 * semanticSearch}) resolves against the repo's values unchanged.
 *
 * @param {unknown} preferences  a repo's preferences (repoPreferences.resolve(repoId))
 * @returns {Record<string, unknown>}
 */
export function stageGlobalsFromPreferences(preferences) {
  if (!isPlainObject(preferences)) return {};
  const globals = {};
  for (const s of STAGE_SWITCHES) {
    if (s.globalSetting !== null && Object.hasOwn(preferences, s.globalSetting)) globals[s.globalSetting] = preferences[s.globalSetting];
  }
  return globals;
}

/**
 * resolveSwitches against a repo's own preferences (stageGlobalsFromPreferences).
 * @param {unknown} stored  `{[switchId]: boolean}` from analysisStagesStore
 * @param {unknown} preferences  the repo's preferences
 */
export function resolveRepoSwitches(stored, preferences) {
  return resolveSwitches(stored, stageGlobalsFromPreferences(preferences));
}
