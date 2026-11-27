// App settings persisted in main with electron-store (Architecture §3: the
// renderer never touches disk). It holds the Complexity screen's
// warn/critical thresholds preset (epic 2 FR-014) and the "Online dependency
// lookups" switch (epic 8 FR-054) and the "Secret scan" switch (epic 9
// FR-060) and the "Module summaries (LLM)" switch (epic 12 FR-079) and the
// Settings → Analysis git history range (epic 14 FR-092) and the "Auto
// re-analyse on branch switch" switch (epic 14 FR-091) and the "Semantic
// search" switch (epic 16 FR-101) and the default Ask retrieval mode (epic 16
// FR-100, SEMRET-006) and the "Show unverified findings" developer switch
// (epic 41 FR-213, XLAP-024), so all survive an app restart. Since epic 33 (REPSET-001)
// the Analysis keys mean "defaults for new repositories": each repo keeps its
// own copy in repoPreferencesStore.js, seeded from these values when it is first
// opened, and validated by this store's setters and getters. `createSettingsStore` takes any object with
// `get`/`set` so unit tests can use an in-memory store; `openSettingsStore`
// wires the real electron-store.

/** The two threshold presets the Complexity screen offers, as 'warn/critical'. */
export const THRESHOLD_PRESETS = Object.freeze(['10/20', '15/30']);
export const DEFAULT_THRESHOLD_PRESET = '10/20';

/** Online dependency lookups are on unless the user turns them off (FR-054). */
export const DEFAULT_ONLINE_DEPENDENCY_LOOKUPS = true;

/** The secret scan runs unless the user turns it off (FR-060). */
export const DEFAULT_SECRET_SCAN = true;

/** The Settings → Analysis label of the optional AI enrichment stage's switch (FR-079). */
export const MODULE_SUMMARIES_LABEL = 'Module summaries (LLM)';

/** Module summaries are off unless the user turns them on (FR-079): they cost requests, and may leave the machine. */
export const DEFAULT_MODULE_SUMMARIES = false;

/**
 * The git history range choices (FR-092): full history, or the last N months
 * measured back from the analysed commit. The pipeline records the window start
 * in raw_snapshot.history_since.
 */
export const HISTORY_RANGES = Object.freeze(['all', '24', '12', '6', '3']);

/** Full history unless the user picks a shorter range. */
export const DEFAULT_HISTORY_RANGE = 'all';

/** Months of history a range covers, or null for full history (and for anything unknown). */
export function historyRangeMonths(range) {
  if (range === 'all' || !HISTORY_RANGES.includes(range)) return null;
  return Number.parseInt(range, 10);
}

/** The Settings label of the branch-switch switch (FR-091). */
export const AUTO_REANALYSE_LABEL = 'Auto re-analyse on branch switch';

/** Off unless the user turns it on (FR-091): a new HEAD is only analysed when asked. */
export const DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH = false;

/** The Settings label of the switch that turns the optional Embed code stage on (FR-101). */
export const SEMANTIC_SEARCH_LABEL = 'Semantic search';

/** Off unless the user turns it on (FR-101): embedding a repository takes time and a downloaded model. */
export const DEFAULT_SEMANTIC_SEARCH = false;

/** The Ask retrieval modes (FR-102): words only, meaning only, or both fused. */
export const RETRIEVAL_MODES = Object.freeze(['lexical', 'semantic', 'hybrid']);

/**
 * No saved default retrieval mode (FR-100): the effective default is then
 * Hybrid when the embedding model and vectors are present, else Lexical (aiIpc).
 */
export const DEFAULT_RETRIEVAL_MODE_SETTING = null;

/** The Settings label of the developer switch that reveals `audit` anti-pattern findings (FR-213). */
export const SHOW_AUDIT_FINDINGS_LABEL = 'Show unverified anti-pattern findings (developer)';

/** Off unless the user turns it on (FR-213): `audit` findings are unverified, shown for labelling only. */
export const DEFAULT_SHOW_AUDIT_FINDINGS = false;

const THRESHOLDS_KEY = 'complexityThresholds';
const ONLINE_LOOKUPS_KEY = 'onlineDependencyLookups';
const SECRET_SCAN_KEY = 'secretScan';
const MODULE_SUMMARIES_KEY = 'moduleSummaries';
const HISTORY_RANGE_KEY = 'historyRange';
const AUTO_REANALYSE_KEY = 'autoReanalyseOnBranchSwitch';
const SEMANTIC_SEARCH_KEY = 'semanticSearch';
const RETRIEVAL_MODE_KEY = 'defaultRetrievalMode';
const SHOW_AUDIT_FINDINGS_KEY = 'showAuditFindings';

const isPreset = (value) => typeof value === 'string' && THRESHOLD_PRESETS.includes(value);

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createSettingsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createSettingsStore needs a store with get(key, default) and set(key, value)');
  }

  return {
    /** The stored thresholds preset; the default when unset or corrupt. */
    getComplexityThresholds() {
      const value = store.get(THRESHOLDS_KEY, DEFAULT_THRESHOLD_PRESET);
      return isPreset(value) ? value : DEFAULT_THRESHOLD_PRESET;
    },

    /** Stores a preset ('10/20' or '15/30') and returns it; throws on anything else. */
    setComplexityThresholds(value) {
      if (!isPreset(value)) {
        throw new TypeError(`thresholds must be one of ${THRESHOLD_PRESETS.join(', ')}`);
      }
      store.set(THRESHOLDS_KEY, value);
      return value;
    },

    /** Whether the worker may send package names and versions online; the default when unset or corrupt. */
    getOnlineDependencyLookups() {
      const value = store.get(ONLINE_LOOKUPS_KEY, DEFAULT_ONLINE_DEPENDENCY_LOOKUPS);
      return typeof value === 'boolean' ? value : DEFAULT_ONLINE_DEPENDENCY_LOOKUPS;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setOnlineDependencyLookups(value) {
      if (typeof value !== 'boolean') throw new TypeError('online dependency lookups must be true or false');
      store.set(ONLINE_LOOKUPS_KEY, value);
      return value;
    },

    /** Whether the worker scans tracked files for secrets; the default when unset or corrupt. */
    getSecretScan() {
      const value = store.get(SECRET_SCAN_KEY, DEFAULT_SECRET_SCAN);
      return typeof value === 'boolean' ? value : DEFAULT_SECRET_SCAN;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setSecretScan(value) {
      if (typeof value !== 'boolean') throw new TypeError('secret scan must be true or false');
      store.set(SECRET_SCAN_KEY, value);
      return value;
    },

    /** Whether the AI enrichment stage writes module summaries; off when unset or corrupt. */
    getModuleSummaries() {
      const value = store.get(MODULE_SUMMARIES_KEY, DEFAULT_MODULE_SUMMARIES);
      return typeof value === 'boolean' ? value : DEFAULT_MODULE_SUMMARIES;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setModuleSummaries(value) {
      if (typeof value !== 'boolean') throw new TypeError('module summaries must be true or false');
      store.set(MODULE_SUMMARIES_KEY, value);
      return value;
    },

    /** The stored git history range ('all', '24', '12', '6' or '3'); full history when unset or corrupt. */
    getHistoryRange() {
      const value = store.get(HISTORY_RANGE_KEY, DEFAULT_HISTORY_RANGE);
      return HISTORY_RANGES.includes(value) ? value : DEFAULT_HISTORY_RANGE;
    },

    /** Stores a history range and returns it; throws on anything else, keeping the stored value. */
    setHistoryRange(value) {
      if (!HISTORY_RANGES.includes(value)) {
        throw new TypeError(`history range must be one of ${HISTORY_RANGES.join(', ')}`);
      }
      store.set(HISTORY_RANGE_KEY, value);
      return value;
    },

    /** The stored range as months for the pipeline's startRun.historyMonths; null = full history. */
    getHistoryMonths() {
      return historyRangeMonths(store.get(HISTORY_RANGE_KEY, DEFAULT_HISTORY_RANGE));
    },

    /** Whether a new HEAD found on window focus is analysed on its own; off when unset or corrupt. */
    getAutoReanalyseOnBranchSwitch() {
      const value = store.get(AUTO_REANALYSE_KEY, DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH);
      return typeof value === 'boolean' ? value : DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setAutoReanalyseOnBranchSwitch(value) {
      if (typeof value !== 'boolean') throw new TypeError('auto re-analyse on branch switch must be true or false');
      store.set(AUTO_REANALYSE_KEY, value);
      return value;
    },

    /** Whether the pipeline's Embed code stage runs (semantic search enabled); off when unset or corrupt. */
    getSemanticSearch() {
      const value = store.get(SEMANTIC_SEARCH_KEY, DEFAULT_SEMANTIC_SEARCH);
      return typeof value === 'boolean' ? value : DEFAULT_SEMANTIC_SEARCH;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setSemanticSearch(value) {
      if (typeof value !== 'boolean') throw new TypeError('semantic search must be true or false');
      store.set(SEMANTIC_SEARCH_KEY, value);
      return value;
    },

    /** The saved default Ask retrieval mode, or null (automatic) when unset or corrupt. */
    getDefaultRetrievalMode() {
      const value = store.get(RETRIEVAL_MODE_KEY, DEFAULT_RETRIEVAL_MODE_SETTING);
      return RETRIEVAL_MODES.includes(value) ? value : DEFAULT_RETRIEVAL_MODE_SETTING;
    },

    /** Stores a mode (or null to go back to automatic) and returns it; throws on anything else, keeping the stored value. */
    setDefaultRetrievalMode(value) {
      if (value !== null && !RETRIEVAL_MODES.includes(value)) {
        throw new TypeError(`default retrieval mode must be one of ${RETRIEVAL_MODES.join(', ')}, or null`);
      }
      store.set(RETRIEVAL_MODE_KEY, value);
      return value;
    },

    /** Whether the anti-pattern queries include `audit` findings, marked unverified; off when unset or corrupt. */
    getShowAuditFindings() {
      const value = store.get(SHOW_AUDIT_FINDINGS_KEY, DEFAULT_SHOW_AUDIT_FINDINGS);
      return typeof value === 'boolean' ? value : DEFAULT_SHOW_AUDIT_FINDINGS;
    },

    /** Stores the switch and returns it; throws on anything but a boolean, keeping the stored value. */
    setShowAuditFindings(value) {
      if (typeof value !== 'boolean') throw new TypeError('show unverified findings must be true or false');
      store.set(SHOW_AUDIT_FINDINGS_KEY, value);
      return value;
    },
  };
}

/**
 * Opens the persistent settings store backed by electron-store. In the
 * Electron main process `cwd` may be omitted (defaults to userData); outside
 * Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'settings')
 */
export async function openSettingsStore({ cwd, name = 'settings' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: {
      [THRESHOLDS_KEY]: DEFAULT_THRESHOLD_PRESET,
      [ONLINE_LOOKUPS_KEY]: DEFAULT_ONLINE_DEPENDENCY_LOOKUPS,
      [SECRET_SCAN_KEY]: DEFAULT_SECRET_SCAN,
      [MODULE_SUMMARIES_KEY]: DEFAULT_MODULE_SUMMARIES,
      [HISTORY_RANGE_KEY]: DEFAULT_HISTORY_RANGE,
      [AUTO_REANALYSE_KEY]: DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH,
      [SEMANTIC_SEARCH_KEY]: DEFAULT_SEMANTIC_SEARCH,
      [SHOW_AUDIT_FINDINGS_KEY]: DEFAULT_SHOW_AUDIT_FINDINGS,
    },
  });
  return createSettingsStore({ store });
}
