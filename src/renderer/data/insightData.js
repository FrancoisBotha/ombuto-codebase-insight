// The renderer's single data seam. Every view reads its data from here and
// nowhere else. Welcome and Indexing (epic 1 FR-001..FR-004, FR-006) and Size &
// Inventory / Files (FR-007, FR-008, FR-015), the health score pill and chips
// (epic 5 FR-032), Complexity (epic 2 FR-013, FR-014),
// Hotspots (epic 3 FR-020, FR-021) and the git history status and Files History
// tab (epic 3 FR-022, FR-023), Commit History (epic 4 FR-027) and ownership /
// blame (epic 4 FR-026, FR-028), Overview (epic 5 FR-030, FR-031) and the
// Architecture Module Graph (epic 6 FR-037), Files Dependencies tab /
// Hotspots co-change (epic 6 FR-038, FR-040), Code Quality (epic 7 FR-047),
// Dependencies (epic 8 FR-053), secret findings (epic 9 FR-058, FR-059)
// the per-repo analysis exclusions (epic 15 FR-093) and the models, providers
// and Ask calls (epic 10, ASK-007), and the remote providers, guard settings,
// guard decisions and "What was sent" log (epic 11, GUARD-005), and the local
// CLI providers and local-LLM guard tier (epic 13, LCLI-005) are real: their exports call the preload
// bridge (window.insight.*, read-only IPC against main and the per-repo
// insight.db). The other screens still re-export sample data from
// src/renderer/mock/ until their tickets wire them. See
// docs/Architecture/prototype-port.md.

// Every helper tolerates a missing bridge (unit tests, a plain browser tab in
// dev, no repository open) by resolving to an empty/"not available" value
// instead of throwing.
import { HISTORY_RANGE_OPTIONS } from '../../shared/history/historyWindow.js';
import { HELP_PANEL_DEFAULTS, normaliseHelpPanelState } from '../../shared/help/helpPanel.js';
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS, normaliseReportSettings } from '../../shared/report/reportSections.js';

const bridge = () => (typeof window !== 'undefined' && window.insight) || null;

// --- Welcome + Indexing: IPC through the preload bridge ------------------------

const NO_BRIDGE = 'The application bridge is not available in this window.';

// Prompts retain main's validation messages for inline display in Settings.
async function promptCall(method, ...args) {
  const fn = bridge()?.prompts?.[method];
  if (!fn) throw new Error(NO_BRIDGE);
  return fn(...args);
}
export const listPrompts = () => promptCall('list');
export const getPrompt = (id) => promptCall('get', id);
export const savePrompt = (payload) => promptCall('save', payload);
export const resetPrompt = (id) => promptCall('reset', id);

/** FR-002: is the system git CLI available? */
export const checkGit = () =>
  bridge()?.git?.check() ?? Promise.resolve({ available: false, version: null, raw: null, message: NO_BRIDGE });

/** FR-001: native folder dialog, then open the pick. */
export const openRepoDialog = () =>
  bridge()?.repo?.openDialog() ?? Promise.resolve({ ok: false, reason: 'no-bridge', message: NO_BRIDGE });

/** FR-001/FR-003: open a folder path (a recent, or a resolved drop). */
export const openRepoPath = (folderPath) =>
  bridge()?.repo?.openPath(folderPath) ?? Promise.resolve({ ok: false, reason: 'no-bridge', message: NO_BRIDGE });

/** FR-001: open a folder dropped on the Welcome drop zone (a DOM File). */
export const openDroppedFolder = (file) =>
  bridge()?.repo?.openDropped(file) ?? Promise.resolve({ ok: false, reason: 'no-bridge', message: NO_BRIDGE });

/** Full re-run of the current repo (sidebar footer refresh, ⌘R). */
export const refreshRepo = () =>
  bridge()?.repo?.refresh() ?? Promise.resolve({ ok: false, reason: 'no-bridge', message: NO_BRIDGE });

// Incremental re-analysis of the open repo at its current HEAD (epic 14
// FR-090: ⌘R, the sidebar refresh; FR-091: Analyse Branch) is reanalyseRepo,
// below with the branch switch. Progress arrives on onRunEvent.

/**
 * FR-090: what changed at a repo's last analysis (Welcome recent rows, e.g.
 * "1 new critical"). No argument: the open repo; a repoId: that recent. Null
 * without a snapshot, a bridge, or on an IPC error.
 */
export const getChangeSummary = (repoId) => {
  const fn = bridge()?.repo?.changeSummary;
  if (typeof fn !== 'function') return Promise.resolve(null);
  return Promise.resolve(repoId === undefined ? fn() : fn(repoId)).then((r) => r ?? null, () => null);
};

/** Title bar / sidebar / status bar facts for the open repo, or null. */
export const getRepoInfo = () => bridge()?.repo?.info() ?? Promise.resolve(null);

/**
 * FR-032: the health score (score, tone, label) for the sidebar pill and the
 * Welcome recent rows. No argument: the open repo; a repoId: that recent's
 * latest snapshot. Null when the repo has no report_snapshot (never analysed,
 * load stage not run) or there is no bridge.
 */
export const getHealthScore = (repoId) => {
  const score = bridge()?.repo?.score;
  if (typeof score !== 'function') return Promise.resolve(null);
  return Promise.resolve(repoId === undefined ? score() : score(repoId)).then((r) => r ?? null, () => null);
};

/** FR-003: recent repositories, most recently opened first. */
export const listRecents = () => bridge()?.recents?.list() ?? Promise.resolve([]);

/** FR-003: remove a recent and delete its insight.db folder. */
export const removeRecent = (repoId) =>
  bridge()?.recents?.remove(repoId) ?? Promise.resolve({ ok: false, message: NO_BRIDGE, recents: [] });

/** FR-006: the current repo's latest pipeline run with its stages, or null. */
export const getRunStatus = () => bridge()?.run?.status() ?? Promise.resolve(null);

/**
 * Epic 32 PIPE-006: the open commit's run stage_switches with the origin
 * commits' dates and, while Embed code was off, the index coverage (the
 * screens' origin notes). Null with no repo, no bridge or an IPC error.
 */
export async function getRunOrigin() {
  const api = bridge()?.run;
  if (typeof api?.origin !== 'function') return null;
  try {
    const value = await api.origin();
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Epic 31 §6 (RAILS-009): the open commit's Rails detection record, one entry
 * per detected app ({ root, routeCount, skippedRouteCount,
 * unresolvedConstantCount, ... }). [] for a non-Rails repo, with no repo, no
 * bridge or on an IPC error.
 */
export async function getRailsApps() {
  const api = bridge()?.run;
  if (typeof api?.railsApps !== 'function') return [];
  try {
    const value = await api.railsApps();
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/**
 * Epic 53 D2 (CCPP-002): the open commit's parse summary,
 * { partialCFamilyFiles }, for the Pipeline partial-parse note. null with no
 * repo, no bridge or on an IPC error.
 */
export async function getParseSummary() {
  const api = bridge()?.run;
  if (typeof api?.parseSummary !== 'function') return null;
  try {
    const value = await api.parseSummary();
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** FR-006: subscribe to worker run events; returns an unsubscribe function. */
export const onRunEvent = (callback) => bridge()?.run?.onEvent(callback) ?? (() => {});

// --- Ask the Codebase: models, providers and Ask (epic 10 FR-061..FR-067, FR-098, FR-099) ---
// Models are downloaded by registry id only. Download progress and Ask events
// are pushed to this window only; subscribe with onModelDownloadEvent /
// onAskEvent (each returns an unsubscribe). Failures resolve to
// { ok: false, code, message } (or null / false / []) instead of throwing.

const failed = (message = NO_BRIDGE, code = 'no-bridge') => ({ ok: false, code, message });

async function aiCall(group, name, args, fallback) {
  const fn = bridge()?.[group]?.[name];
  if (typeof fn !== 'function') return typeof fallback === 'function' ? fallback() : fallback;
  try {
    return (await fn(...args)) ?? (typeof fallback === 'function' ? fallback() : fallback);
  } catch (err) {
    return typeof fallback === 'function' ? fallback(err) : fallback;
  }
}

const failure = (err) => (err ? failed(err?.message ?? String(err), 'ipc-error') : failed());

/** FR-061: registry models with state, active and recommended, plus the model folder; or null. */
export const fetchModels = () => aiCall('models', 'list', [], null);

/** FR-061: starts downloading a registry model; progress follows on onModelDownloadEvent. */
export const downloadModel = (modelId) => aiCall('models', 'download', [modelId], failure);

/** FR-061: cancels a running download (the partial file is kept for resume). */
export const cancelModelDownload = (modelId) => aiCall('models', 'cancel', [modelId], false);

/** FR-061: deletes a downloaded model. */
export const deleteModel = (modelId) => aiCall('models', 'delete', [modelId], failure);

/** FR-061: makes a model the active embedded model. */
export const selectModel = (modelId) => aiCall('models', 'select', [modelId], failure);

/** FR-061: subscribe to download events for this window; returns an unsubscribe function. */
export const onModelDownloadEvent = (callback) => bridge()?.models?.onDownloadEvent?.(callback) ?? (() => {});

// The local AI runtime, node-llama-cpp (epic 44 NPX-005, NPX-006): installed on
// demand in npx installs; source builds have it bundled.

/** { status: 'bundled'|'installed'|'missing', version, pinnedVersion, installing }, or null. */
export const fetchLocalRuntimeStatus = () => aiCall('localRuntime', 'status', [], null);

/** Starts (or joins) the install: { ok: true, started, runtime? }; npm's lines follow on onLocalRuntimeInstallEvent. */
export const installLocalRuntime = () => aiCall('localRuntime', 'install', [], failure);

/** Cancels a running install: true when one was running. */
export const cancelLocalRuntimeInstall = () => aiCall('localRuntime', 'cancel', [], false);

/** Subscribe to install events ({ type: 'line'|'done'|'cancelled'|'error', … }); returns an unsubscribe function. */
export const onLocalRuntimeInstallEvent = (callback) => bridge()?.localRuntime?.onInstallEvent?.(callback) ?? (() => {});

/** FR-067 / FR-098 / FR-099: { activeProvider, badge, ollama: { endpoint, model }, cpuOnly }, or null. */
export const fetchProviderSettings = () => aiCall('providers', 'settings', [], null);

/** Saves provider settings ({ activeProvider?, ollama?: { endpoint?, model? }, cpuOnly? }); all or nothing. */
export const saveProviderSettings = (patch) => aiCall('providers', 'setSettings', [patch], failure);

/** FR-098: tests the Ollama connection with the saved settings, or a candidate { endpoint, model }. */
export const testOllamaConnection = (candidate) =>
  aiCall('providers', 'test', candidate === undefined ? [] : [candidate], failure);

/** FR-099: the active provider and the embedded runtime (backend in use, cpuOnly), or null. */
export const fetchRuntimeStatus = () => aiCall('providers', 'runtimeStatus', [], null);

/**
 * FR-063 / FR-066: asks a question, optionally scoped to one file
 * ({ question, scope?: { path, mode? }, retrievalMode? }). Resolves { ok: true, requestId, retrievalMode };
 * events tagged with that requestId follow on onAskEvent.
 */
export const startAsk = (request) => aiCall('ask', 'start', [request], failure);

/**
 * FR-104: "Ask again with…" — re-runs a stored answer's question in another mode
 * ({ answerId, retrievalMode }) as a new answer. Resolves { ok: true, requestId, retrievalMode };
 * events follow on onAskEvent.
 */
export const askAgain = (request) => aiCall('ask', 'again', [request], failure);

/** FR-063: Stop. True when the Ask was running. */
export const cancelAsk = (requestId) => aiCall('ask', 'cancel', [requestId], false);

/** FR-064: previous answers for the open repo, newest first ([] when unavailable). */
export const fetchAskHistory = (options) => aiCall('ask', 'history', options === undefined ? [] : [options], []);

/**
 * FR-203 (epic 36 TOOLS-008): whether the active provider and model take tool calls, for the
 * Investigate with tools switch: { supported, reason }. Unknown (no bridge, a failed call) reads unsupported.
 */
export const fetchInvestigateSupport = () =>
  aiCall('ask', 'investigateSupport', [], (err) => ({ supported: false, reason: err?.message ?? 'Investigate with tools is not available here.' }));

/** FR-063 / FR-065: subscribe to Ask events for this window; returns an unsubscribe function. */
export const onAskEvent = (callback) => bridge()?.ask?.onEvent?.(callback) ?? (() => {});

// --- Remote AI with the outbound guard (epic 11 FR-068..FR-075) ----------------
// API keys go to main and never come back: key status is booleans only
// (NFR-020). The provider settings above also carry the OpenRouter and Direct
// API config (saveProviderSettings takes openRouter / direct patches).

/** FR-070: { openrouter, anthropic, openai } — true when a key is stored; or null. */
export const fetchApiKeyStatus = () => aiCall('providers', 'keyStatus', [], null);

/** FR-070: stores or replaces a key → { ok: true, keys } (booleans) or { ok: false, code, message }. */
export const setApiKey = (provider, key) => aiCall('providers', 'setKey', [provider, key], failure);

/** FR-070: removes a key → { ok: true, keys } or { ok: false, code, message }. */
export const removeApiKey = (provider) => aiCall('providers', 'removeKey', [provider], failure);

/** FR-068: OpenRouter's models for the model picker → { ok: true, models } or { ok: false, code, message }. */
export const fetchOpenRouterModels = () => aiCall('providers', 'openRouterModels', [], failure);

/** FR-075: { mode, label, remote, provider, model } for the privacy badge, or null. */
export const fetchPrivacyMode = () => aiCall('providers', 'privacyMode', [], null);

/** FR-075: calls back with the new privacy mode whenever it changes; returns an unsubscribe. */
export const onPrivacyModeChange = (callback) => bridge()?.providers?.onPrivacyMode?.(callback) ?? (() => {});

/** FR-072 / FR-073: { actions: { secrets, pii, denyList }, denyTerms, denyPaths, keepFullSentText }, or null. */
export const fetchGuardSettings = () => aiCall('guard', 'settings', [], null);

/** Saves guard settings ({ actions?, denyTerms?, denyPaths?, keepFullSentText? }); all or nothing. */
export const saveGuardSettings = (patch) => aiCall('guard', 'setSettings', [patch], failure);

/**
 * FR-072: guard decision events for this window — { type: 'request', requestId, provider, model, findings
 * (with context), redactedPreview, payload, ... } then { type: 'closed', requestId, choice, reason }.
 * Returns an unsubscribe.
 */
export const onGuardDecision = (callback) => bridge()?.guard?.onDecision?.(callback) ?? (() => {});

/** Answers a decision request: 'send_redacted' | 'send_anyway' | 'cancel'. True when it was still pending. */
export const respondGuardDecision = (requestId, choice) => aiCall('guard', 'respond', [requestId, choice], false);

/** FR-074 "What was sent": { total, offset, limit, hasMore, entries } newest first, or null. */
export const fetchGuardLog = (options) => aiCall('guard', 'log', options === undefined ? [] : [options], null);

/** FR-074: one log entry with findings and the exact sent text (when kept), or null. */
export const fetchGuardLogEntry = (id) => aiCall('guard', 'logEntry', [id], null);

/** FR-074: the log entry id of a stored answer (null for local answers), or null. */
export const fetchGuardLogIdForAnswer = (answerId) => aiCall('guard', 'logIdForAnswer', [answerId], null);

// --- Local CLI providers and the local-LLM guard tier (epic 13 FR-082..FR-086) ---
// CLI ids are 'cli:claude' | 'cli:codex' | 'cli:gemini' (the bare names work
// too). Templates are argument arrays, never shell strings; a bypass template
// may enable read-only tools only (main refuses anything else). Activating a
// CLI is the existing "Use this provider" flow (saveProviderSettings), which
// updates the active provider badge and the privacy mode.

const cliProviderId = (id) => (typeof id === 'string' && !id.startsWith('cli:') ? `cli:${id}` : id);

/** FR-082: the detected CLIs ({ refresh: true } re-detects) → { ok: true, clis, detectedAt } or a failure. */
export const fetchDetectedClis = (options) => aiCall('cli', 'detect', options === undefined ? [] : [options], failure);

/** FR-083 / FR-084: { selected, active, activeProvider, bypass, timeoutMs, templates }, or null. */
export const fetchCliSettings = () => aiCall('cli', 'settings', [], null);

/** Selects the CLI the Local CLI pane shows and tests (switches the active one while a CLI is active). */
export const selectCli = (id) => aiCall('cli', 'select', [id], failure);

/** FR-083: saves a CLI's command template (an argument array); { bypass: true } saves its bypass template. */
export const saveCliTemplate = (id, args, { bypass = false } = {}) =>
  aiCall('cli', 'setTemplate', [{ id, args, bypass: bypass === true }], failure);

/** FR-083: resets a CLI's command template (or, with { bypass: true }, its bypass template) to the default. */
export const resetCliTemplate = (id, { bypass = false } = {}) => aiCall('cli', 'resetTemplate', [{ id, bypass: bypass === true }], failure);

/** FR-084: { bypass } — "Let the CLI read the repo directly (bypasses guardrails)", or null. */
export const fetchCliBypass = () => aiCall('cli', 'bypass', [], null);

/** FR-084: turns the bypass setting on or off → { ok: true, bypass } or a failure. */
export const saveCliBypass = (enabled) => aiCall('cli', 'setBypass', [enabled], failure);

/** Runs the given (default: the selected) CLI once with a trivial prompt and guardrails on. */
export const testCli = (id) => aiCall('cli', 'test', id === undefined ? [] : [id], failure);

/** Makes a CLI the active LLM provider through the existing provider flow → { ok: true, settings } or a failure. */
export const activateCliProvider = (id) => saveProviderSettings({ activeProvider: cliProviderId(id) });

/** FR-085: { llmTierEnabled, llmTierAction, llmTierProvider, llmTierModel, llmTierLastLatencyMs }, or null. */
export const fetchLlmGuardSettings = () => aiCall('guard', 'llmSettings', [], null);

/** FR-085: saves the LLM guard tier settings (all or nothing) → { ok: true, settings } or a failure. */
export const saveLlmGuardSettings = (patch) => aiCall('guard', 'setLlmSettings', [patch], failure);

/** FR-085 / UI note: { latencyMs } — the last measured guard check latency (null before the first), or null. */
export const fetchLlmGuardLatency = () => aiCall('guard', 'llmLatency', [], null);

// --- AI explanations and module summaries (epic 12 FR-076..FR-081) -------------
// Results carry the text (bodyMd / summaryMd), provider, model, commitSha,
// createdAt and guardLogId. Generation failures (guard block, cancel, provider
// failure) resolve to { ok: false, code, message, guardLogId } from main.
// Without a bridge (browser / prototype mode) or on an IPC error each call
// resolves to a "no bridge" empty result: { ok: false, code: 'no-bridge' |
// 'ipc-error', message, explanation: null } (or summary: null).

const ACTIVITY_WINDOW = '14d';
const noExplanation = (err) => ({ ...failure(err), explanation: null });
const noSummary = (err) => ({ ...failure(err), summary: null });
const emptyEstimate = () => ({ commitSha: null, modules: 0, cached: 0, toSummarise: 0, estimatedPromptTokens: 0, estimatedOutputTokens: 0 });
const explanationTarget = (kind, target) => (target === undefined && kind === 'activity' ? ACTIVITY_WINDOW : target);

/** FR-081: the cached explanation ('hotspot' path, 'commit' sha, 'activity' window, default '14d'); no AI request. */
export const fetchExplanation = (kind, target) =>
  aiCall('explanations', 'get', [{ kind, target: explanationTarget(kind, target) }], noExplanation);

/** FR-076 / FR-077 / FR-078: the cached explanation, or a new one ({ regenerate: true } always makes a new one). */
export const generateExplanation = (kind, target, { regenerate = false } = {}) =>
  aiCall('explanations', 'generate', [{ kind, target: explanationTarget(kind, target), regenerate: regenerate === true }], noExplanation);

/** FR-081: Regenerate: a new explanation replacing the cached one. */
export const regenerateExplanation = (kind, target) => generateExplanation(kind, target, { regenerate: true });

/** FR-080: the module's stored summary for the open commit → { ok: true, summary | null }. */
export const fetchModuleSummary = (modulePath) => aiCall('moduleSummaries', 'get', [modulePath], noSummary);

/** FR-080: Regenerate a module summary → { ok: true, summary } or a structured failure. */
export const regenerateModuleSummary = (modulePath) => aiCall('moduleSummaries', 'regenerate', [modulePath], noSummary);

/** FR-079: how many modules a run would summarise and a rough token estimate (zeros when unavailable). */
export const fetchModuleSummaryEstimate = () => aiCall('moduleSummaries', 'estimate', [], emptyEstimate);

/** FR-079: the "Module summaries (LLM)" switch; off by default, without a bridge and on an IPC error. */
export async function getModuleSummaries() {
  const value = await aiCall('settings', 'moduleSummaries', [], false);
  return value === true;
}

/** Saves the switch in main; resolves to the stored boolean, or null when it could not be saved. */
export async function saveModuleSummaries(enabled) {
  const value = await aiCall('settings', 'setModuleSummaries', [enabled], null);
  return typeof value === 'boolean' ? value : null;
}

// --- In-app help: screen context (epic 21 HELP-007) ----------------------------
// IPC arguments are structured-cloned, and Vue reactive proxies can't be (the
// epic 17 fix), so help arguments go over as plain copies (ipcPlain).

/**
 * A deep plain copy of `value` for IPC: arrays and objects are rebuilt from
 * their own enumerable entries (unwrapping reactive proxies), primitives are
 * kept, and functions, symbols and undefined values are dropped.
 */
export function ipcPlain(value) {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  }
  if (Array.isArray(value)) return value.map((v) => ipcPlain(v) ?? null);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const copy = ipcPlain(v);
    if (copy !== undefined) out[k] = copy;
  }
  return out;
}

const emptyScreenContext = (descriptor) => ({
  screen: typeof descriptor?.screen === 'string' ? descriptor.screen : null,
  text: '',
  facts: {},
  truncated: false,
});

/**
 * NFR-042: the bounded summary main builds of what a screen shows, for the
 * help chatbot. `descriptor` is { screen, selection?, tab?, filters? } (sent
 * as a plain copy). Resolves to { screen, text, facts, truncated }; an empty
 * context without a bridge or on an IPC error. Sends nothing to a provider.
 */
export const fetchScreenContext = (descriptor) =>
  aiCall('help', 'context', [ipcPlain(descriptor)], () => emptyScreenContext(descriptor));

// --- In-app help: the help chatbot (epic 21 HELP-008, FR-146) -------------------

/**
 * FR-146: asks about the current screen. `request` is { screen, question,
 * descriptor? } (sent as a plain copy). Resolves { ok: true, requestId, screen }
 * (events tagged with that requestId follow on onHelpEvent), { ok: true,
 * handoff: { target: 'ask', question, message } } for a question about the
 * code, or { ok: false, code, message } ('no-provider' when none is set up).
 */
export const askHelp = (request) => aiCall('help', 'ask', [ipcPlain(request)], failure);

/** FR-146: Stop. True when the question was being answered. */
export const cancelHelp = (requestId) => aiCall('help', 'cancel', [requestId], false);

/** FR-146: subscribe to help chatbot events for this window; returns an unsubscribe function. */
export const onHelpEvent = (callback) => bridge()?.help?.onEvent?.(callback) ?? (() => {});

// --- Share Report: the report model and per-repo settings (epic 22 SHARE-001) ---
// Arguments go over as plain copies (ipcPlain): the section checklist is
// reactive state.

const NO_REPORT_REASON = 'Analyse a repository first.';

/** An unavailable report model (no bridge, no repo open, or an IPC error). */
function emptyReportModel(reason = NO_REPORT_REASON) {
  return {
    version: 1,
    commitSha: null,
    shortSha: null,
    available: false,
    reason,
    repo: { name: null, branch: null },
    analysedAt: null,
    generatedAt: null,
    options: { sections: [], includeNames: false },
    contributors: { hidden: true, count: 0 },
    availability: REPORT_SECTION_KEYS.map((key) => ({ key, label: REPORT_SECTION_LABELS[key], available: false, reason, selected: false })),
    sections: {},
  };
}

/**
 * FR-151 / FR-152: the report model for the open repo's HEAD. `options`
 * { sections?, includeNames? } overrides the repo's stored choice for this
 * call (missing parts take the stored values); sent as a plain copy. An
 * unavailable model without a bridge or on an IPC error.
 */
export async function fetchReportModel(options = null) {
  const api = bridge()?.report;
  if (typeof api?.model !== 'function') return emptyReportModel();
  try {
    return (await api.model(options === null || options === undefined ? null : ipcPlain(options))) ?? emptyReportModel();
  } catch (err) {
    return emptyReportModel(`Could not build the report: ${err?.message ?? err}`);
  }
}

/** The open repo's { sections, includeNames } (normalised); the defaults without a bridge, a repo or on an error. */
export async function getReportSettings() {
  const api = bridge()?.report;
  if (typeof api?.settings !== 'function') return normaliseReportSettings(null);
  try {
    return normaliseReportSettings(await api.settings());
  } catch {
    return normaliseReportSettings(null);
  }
}

/**
 * Saves the open repo's section choice / names option (a { sections?,
 * includeNames? } patch, sent as a plain copy). Resolves to { ok: true,
 * settings } or { ok: false, message }.
 */
export async function saveReportSettings(patch) {
  const api = bridge()?.report;
  if (typeof api?.setSettings !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setSettings(ipcPlain(patch))) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the report settings: ${err?.message ?? err}` };
  }
}

/**
 * FR-153 (SHARE-004): "Export → HTML / PDF / Markdown". `{ format: 'html'|'pdf'|'md',
 * sections?, includeNames? }`, sent as a plain copy; main builds the report,
 * asks where to save it and writes it. Resolves to { ok: true, path },
 * { ok: false, canceled: true } or { ok: false, error }.
 */
export async function exportReport(request) {
  const api = bridge()?.report;
  if (typeof api?.export !== 'function') return { ok: false, error: NO_BRIDGE };
  try {
    return (await api.export(ipcPlain(request))) ?? { ok: false, error: 'No response from the application.' };
  } catch (err) {
    return { ok: false, error: `Could not export the report: ${err?.message ?? err}` };
  }
}

// The report's AI narrative (epic 22 SHARE-006, FR-154): its state for a
// section choice, generate / regenerate, cancel and the run's events.

/** The narrative's state for `{ sections, includeNames }`: { ok: true, state, code, reason, narrative, requestId } or { ok: false, code, message }. */
export async function fetchReportNarrative(options = null) {
  const api = bridge()?.report?.narrative;
  if (typeof api?.get !== 'function') return { ok: false, code: 'no_bridge', message: NO_BRIDGE };
  try {
    return (await api.get(options === null || options === undefined ? null : ipcPlain(options))) ?? { ok: false, code: 'no_response', message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, code: 'ipc-error', message: `Could not read the AI narrative: ${err?.message ?? err}` };
  }
}

/** Generate (or with `regenerate: true` Regenerate): { ok: true, requestId } | { ok: true, reused: true, narrative } | { ok: false, code, message }. */
export async function generateReportNarrative(options) {
  const api = bridge()?.report?.narrative;
  if (typeof api?.generate !== 'function') return { ok: false, code: 'no_bridge', message: NO_BRIDGE };
  try {
    return (await api.generate(ipcPlain(options))) ?? { ok: false, code: 'no_response', message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, code: 'ipc-error', message: `Could not start the AI narrative: ${err?.message ?? err}` };
  }
}

/** Cancels a running narrative generation; resolves to a boolean. */
export async function cancelReportNarrative(requestId) {
  const api = bridge()?.report?.narrative;
  if (typeof api?.cancel !== 'function') return false;
  try {
    return (await api.cancel(requestId)) === true;
  } catch {
    return false;
  }
}

/** Subscribes to the narrative run events for this window; returns an unsubscribe function. */
export const onReportNarrativeEvent = (callback) => bridge()?.report?.narrative?.onEvent?.(callback) ?? (() => {});

// README badges (epic 22 SHARE-005, FR-155): rendered in main from the open
// snapshot. Only saveReportBadges writes, to the folder picked in main's
// dialog; requests go over as plain copies (ipcPlain).

/** FR-155: the badges for the open snapshot in `style`; unavailable without a bridge or on an IPC error. */
export async function fetchReportBadges(style = null) {
  const empty = (reason) => ({ available: false, reason, commitSha: null, shortSha: null, style: style ?? 'flat', styles: [], folder: null, note: '', badges: [] });
  const api = bridge()?.report;
  if (typeof api?.badges !== 'function') return empty(NO_REPORT_REASON);
  try {
    return (await api.badges(style ? { style } : null)) ?? empty(NO_REPORT_REASON);
  } catch (err) {
    return empty(`Could not build the badges: ${err?.message ?? err}`);
  }
}

/** Copy SVG / Copy Markdown: `{ id, format: 'svg'|'markdown', style? }`. Resolves to { ok, format } or { ok: false, message }. */
export async function copyReportBadge(request) {
  const api = bridge()?.report;
  if (typeof api?.copy !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.copy(ipcPlain(request))) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not copy the badge: ${err?.message ?? err}` };
  }
}

/** "Save badges...": `{ ids, style }`; main asks for the folder. Resolves to { ok: true, folder, files } or { ok: false, canceled, ... }. */
export async function saveReportBadges(request) {
  const api = bridge()?.report;
  if (typeof api?.saveBadges !== 'function') return { ok: false, canceled: false, message: NO_BRIDGE };
  try {
    return (await api.saveBadges(ipcPlain(request))) ?? { ok: false, canceled: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, canceled: false, message: `Could not save the badges: ${err?.message ?? err}` };
  }
}

// --- Screens still on sample data ---------------------------------------------
export * from '../mock/harborApi.js';
export * from '../mock/screens/architecture.js';
export * from '../mock/screens/diagrams.js';
export * from '../mock/screens/settings.js';

// --- Size & Inventory and Files: read-only IPC (FR-007, FR-008) ----------------
// Each call degrades to an empty result when the bridge is absent, so the views
// render their empty states instead of throwing.

/**
 * Size & Inventory aggregates for the open repository's HEAD, or null.
 * @param {{largestLimit?: number, folderDepth?: number, folderLimit?: number}} [options]
 */
export async function fetchInventory(options) {
  const api = bridge()?.inventory;
  if (!api) return null;
  return (await api.summary(options)) ?? null;
}

/**
 * FR-015: the parser-derived half of Size & Inventory (comment/blank line
 * split, symbol counts, largest functions, per-language units), or null.
 * Line split fields are null until the Transform stage has run.
 * @param {{largestLimit?: number}} [options]
 */
export async function fetchInventorySymbols(options) {
  const api = bridge()?.inventory;
  if (!api?.symbols) return null;
  return (await api.symbols(options)) ?? null;
}

/** The explorer tree ({ commitSha, fileCount, children }) for HEAD, or null. */
export async function fetchFileTree() {
  const api = bridge()?.files;
  if (!api) return null;
  return (await api.tree()) ?? null;
}

/**
 * Opens an http, https or mailto URL in the system browser through the
 * allow-listed shell:openExternal IPC (epic 28 FR-172, MDPRV-005). Main
 * rejects anything else. Returns { ok: true, url } or { ok: false, code, message }.
 */
export async function openExternalLink(url) {
  const api = bridge()?.shell;
  if (!api?.openExternal) return { ok: false, code: 'unavailable', message: 'Opening links is not available.' };
  try {
    return (await api.openExternal(url)) ?? { ok: false, code: 'failed', message: 'Could not open the link.' };
  } catch {
    return { ok: false, code: 'failed', message: 'Could not open the link.' };
  }
}

/** One tracked file with its content (null content for binary files), or null. */
export async function fetchFileContent(filePath) {
  const api = bridge()?.files;
  if (!api) return null;
  return (await api.content(filePath)) ?? null;
}

/**
 * FR-016: one file's metric_file tiles and its functions in line order, for
 * the Files Metrics tab and heat gutter. `file` is null and `functions` empty
 * until the Transform stage has run; null when the path is not tracked.
 */
export async function fetchFileMetrics(filePath) {
  const api = bridge()?.files;
  if (!api?.metrics) return null;
  return (await api.metrics(filePath)) ?? null;
}

// --- Git history: Files History tab and "History unavailable" (FR-022, FR-023)

/**
 * FR-022: the Files History tab for one path (monthly change counts and the
 * commits that touched it, following renames), or null. Empty lists when
 * history is unavailable.
 */
export async function fetchFileHistory(filePath) {
  const api = bridge()?.files;
  if (!api?.history) return null;
  try {
    return (await api.history(filePath)) ?? null;
  } catch {
    return null;
  }
}

/**
 * FR-023: whether git history is available for the analysed commit and, if
 * not, why ({ available, reason, message }), or null when unknown.
 */
export async function fetchHistoryStatus() {
  const api = bridge()?.history;
  if (!api?.status) return null;
  try {
    return (await api.status()) ?? null;
  } catch {
    return null;
  }
}

/** Path search for the command palette's Files group. */
export async function searchFiles(query, limit = 5) {
  const api = bridge()?.files;
  if (!api) return [];
  return (await api.search(query, limit)) ?? [];
}

// --- Complexity: read-only IPC plus the persisted thresholds (FR-013, FR-014) --

/**
 * FR-013: everything the Complexity screen shows for HEAD (stat strip,
 * histogram, long tail, modules, most-complex functions) under a warn/critical
 * pair, or null when no repository or database is available.
 * @param {{warn?: number, critical?: number, limit?: number, moduleLimit?: number, tailLimit?: number}} [options]
 */
export async function fetchComplexity(options) {
  const api = bridge()?.complexity;
  if (!api?.summary) return null;
  return (await api.summary(options)) ?? null;
}

/** FR-014: the thresholds preset ('10/20' | '15/30') persisted in main, or null. */
export async function loadThresholds() {
  const api = bridge()?.settings;
  if (!api?.thresholds) return null;
  try {
    return (await api.thresholds()) ?? null;
  } catch {
    return null;
  }
}

/** FR-014: persist the thresholds preset in main; resolves to the stored value, or null. */
export async function saveThresholds(preset) {
  const api = bridge()?.settings;
  if (!api?.setThresholds) return null;
  try {
    return (await api.setThresholds(preset)) ?? null;
  } catch {
    return null;
  }
}

// --- Repository Settings: per-repo exclusions (epic 15 FR-093, FR-095) ---------

// The shared pattern rules, for inline validation as the user types. Main
// validates again on save through the exclusions store.
export { normalisePattern, normalisePatterns, createPathMatcher } from '../../shared/files/pathExclusions.js';

/**
 * The open repo's exclusions: { patterns (saved), applied (the last completed
 * run's list, or null), excludedFiles (that run's count, or null), pending
 * (saved ≠ applied) }, or null with no repo open, no bridge or an IPC error.
 */
export async function getExclusions() {
  const api = bridge()?.settings;
  if (!api?.exclusions) return null;
  try {
    return (await api.exclusions()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Validates and saves the open repo's exclusions in main. Resolves to
 * { ok: true, patterns, pending } or { ok: false, message }. Does not start a
 * run: re-analyse with refreshRepo().
 * @param {string[]} patterns
 */
export async function setExclusions(patterns) {
  const api = bridge()?.settings;
  if (!api?.setExclusions) return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setExclusions(patterns)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the exclusions: ${err?.message ?? err}` };
  }
}

// --- Settings → Analysis: online dependency lookups (epic 8 FR-054) ------------

/** On unless main says otherwise (default true; no bridge or an IPC error also reads as on). */
export async function getOnlineLookups() {
  const api = bridge()?.settings;
  if (!api?.onlineLookups) return true;
  try {
    const value = await api.onlineLookups();
    return typeof value === 'boolean' ? value : true;
  } catch {
    return true;
  }
}

/** Saves the switch in main; resolves to the stored boolean, or null when it could not be saved. */
export async function saveOnlineLookups(enabled) {
  const api = bridge()?.settings;
  if (!api?.setOnlineLookups) return null;
  try {
    const value = await api.setOnlineLookups(enabled);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

// --- Repository Settings: single-owner risks (epic 5 FR-150, OVHS-006) --------

const OWNERSHIP_RISKS_VALUES = Object.freeze(['auto', true, false]);

/**
 * The open repo's single-owner risks setting: 'auto' (default), true or
 * false. 'auto' without a bridge, with no repo open, on a bad value or an
 * IPC error.
 */
export async function getOwnershipRisks() {
  const api = bridge()?.settings;
  if (typeof api?.ownershipRisks !== 'function') return 'auto';
  try {
    const value = await api.ownershipRisks();
    return OWNERSHIP_RISKS_VALUES.includes(value) ? value : 'auto';
  } catch {
    return 'auto';
  }
}

/**
 * Saves the open repo's single-owner risks setting in main ('auto', true or
 * false). Resolves to { ok: true, setting } or { ok: false, message }. Does
 * not start a run: it applies from the next analysis.
 * @param {'auto'|boolean} value
 */
export async function saveOwnershipRisks(value) {
  const api = bridge()?.settings;
  if (typeof api?.setOwnershipRisks !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setOwnershipRisks(value)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the single-owner risks setting: ${err?.message ?? err}` };
  }
}

// --- Repository Settings: per-repo preferences (epic 33 FR-191, REPSET-004) ---

/**
 * A repo's preferences (REPSET-001 IPC): `{ titleBarColor, historyRange, … }`,
 * or null without a bridge, a repoId or on an IPC error.
 * @param {string} repoId
 */
export async function getRepoPreferences(repoId) {
  const api = bridge()?.settings;
  if (typeof api?.repoPreferences !== 'function' || typeof repoId !== 'string' || !repoId) return null;
  try {
    const value = await api.repoPreferences(repoId);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Saves a partial patch of a repo's preferences in main. Resolves to
 * { ok: true, preferences } or { ok: false, message }. Never starts a run.
 * @param {string} repoId
 * @param {object} patch  e.g. { titleBarColor: '#d32f2f' | null }
 */
export async function saveRepoPreferences(repoId, patch) {
  const api = bridge()?.settings;
  if (typeof api?.setRepoPreferences !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setRepoPreferences(repoId, patch)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the repository settings: ${err?.message ?? err}` };
  }
}

// --- Analysis Pipeline: per-repo stage switches (epic 32 FR-189, PIPE-005) ----

/**
 * The open repo's stage switches `{ [switchId]: boolean }` (PIPE-003 IPC), or
 * null with no repo open, no bridge or an IPC error.
 */
export async function getAnalysisStages() {
  const api = bridge()?.settings;
  if (typeof api?.analysisStages !== 'function') return null;
  try {
    const value = await api.analysisStages();
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The Analysis options that can switch a stage off (the registry's
 * `globalSetting` keys): { secretScan, moduleSummaries, semanticSearch }, each
 * a boolean, or null when main can't say (no bridge, an IPC error). Only
 * `false` means "Off in Repository Settings". They are the open repo's own
 * values (epic 33 FR-192, REPSET-005: SETTINGS_REPO_PREFERENCES_CURRENT);
 * without that IPC, or with no repo open, the app-wide values.
 */
export async function getStageGlobals() {
  const api = bridge()?.settings;
  if (typeof api?.currentRepoPreferences === 'function') {
    try {
      const prefs = await api.currentRepoPreferences();
      if (prefs !== null && typeof prefs === 'object' && !Array.isArray(prefs)) {
        const flag = (v) => (typeof v === 'boolean' ? v : null);
        return { secretScan: flag(prefs.secretScan), moduleSummaries: flag(prefs.moduleSummaries), semanticSearch: flag(prefs.semanticSearch) };
      }
    } catch {
      // Fall through to the app-wide values.
    }
  }
  const read = async (name) => {
    if (typeof api?.[name] !== 'function') return null;
    try {
      const value = await api[name]();
      return typeof value === 'boolean' ? value : null;
    } catch {
      return null;
    }
  };
  const [secretScan, moduleSummaries, semanticSearch] = await Promise.all([read('secretScan'), read('moduleSummaries'), read('semanticSearch')]);
  return { secretScan, moduleSummaries, semanticSearch };
}

/**
 * Saves a patch of the open repo's stage switches. Resolves to
 * { ok: true, switches } or { ok: false, message }. Does not start a run: it
 * applies from the next analysis.
 * @param {Record<string, boolean>} patch
 */
export async function saveAnalysisStages(patch) {
  const api = bridge()?.settings;
  if (typeof api?.setAnalysisStages !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setAnalysisStages(ipcPlain(patch))) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the stage switches: ${err?.message ?? err}` };
  }
}

// --- Repository Settings: user entry points (epic 27 FR-167, FLOW-005) --------

// The shared entry rules (file path or path#symbol), for inline validation.
// Main validates again on save through the entry points store.
export { normaliseUserEntryPoint } from '../../shared/files/userEntryPoints.js';

/**
 * The open repo's user entry points: { entries: [{ spec, status, resolved }],
 * pending }, or null with no repo open, no bridge or an IPC error. status is
 * resolved | unknown_path | unknown_symbol | ambiguous_symbol | excluded |
 * pending (not applied by the head commit yet).
 */
export async function getUserEntryPoints() {
  const api = bridge()?.settings;
  if (typeof api?.entryPoints !== 'function') return null;
  try {
    return (await api.entryPoints()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Validates and saves the open repo's user entry points in main. Resolves to
 * { ok: true, entries, pending } or { ok: false, message }. Does not start a
 * run: the list applies from the next analysis (re-analyse with refreshRepo()).
 * @param {string[]} entries
 */
export async function saveUserEntryPoints(entries) {
  const api = bridge()?.settings;
  if (typeof api?.setEntryPoints !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setEntryPoints(entries)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the entry points: ${err?.message ?? err}` };
  }
}

// --- Repository Settings: security suppression rules (epic 29 FR-177, SECF-008) --

// The shared rule checks (rule id, optional path glob), for inline validation.
// Main validates again on save through the suppressions store.
export { normaliseSuppressionRule } from '../../shared/security/suppressionRules.js';

/**
 * The open repo's security suppression rules: { rules: [{ ruleId, path }] }
 * (path null = every file), or null with no repo open, no bridge or an IPC
 * error.
 */
export async function getSecuritySuppressions() {
  const api = bridge()?.settings;
  if (typeof api?.securitySuppressions !== 'function') return null;
  try {
    return (await api.securitySuppressions()) ?? null;
  } catch {
    return null;
  }
}

/** Calls one of the suppression-changing bridge functions; never throws. */
async function changeSuppression(fn, rule, verb) {
  const api = bridge()?.settings;
  if (typeof api?.[fn] !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api[fn](rule)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not ${verb} the suppression rule: ${err?.message ?? err}` };
  }
}

/**
 * Validates and adds a suppression rule ({ ruleId, path? }) for the open repo
 * in main. Resolves to { ok: true, rules, pending } or { ok: false, message }.
 * Does not start a run: it applies from the next analysis.
 * @param {{ruleId: string, path?: string|null}} rule
 */
export const addSecuritySuppression = (rule) => changeSuppression('addSecuritySuppression', rule, 'add');

/**
 * Removes a suppression rule for the open repo in main. Resolves to
 * { ok: true, rules, pending } or { ok: false, message }. Applies from the
 * next analysis.
 * @param {{ruleId: string, path?: string|null}} rule
 */
export const removeSecuritySuppression = (rule) => changeSuppression('removeSecuritySuppression', rule, 'remove');

// --- Repository Settings: author aliases (epic 46 FR-228, AUTHID-009) ---------

/**
 * The open repo's saved author aliases: { aliases: [{ authors: [{ name, email }],
 * kind?, standalone? }] }, or null with no repo open, no bridge or an IPC error.
 */
export async function getAuthorAliases() {
  const api = bridge()?.settings;
  if (typeof api?.authorAliases !== 'function') return null;
  try {
    return (await api.authorAliases()) ?? null;
  } catch {
    return null;
  }
}

/**
 * Validates and replaces the open repo's author aliases in main. Resolves to
 * { ok: true, aliases, pending: true } or { ok: false, message }. Does not
 * start a run or rebuild: it applies from the next analysis.
 * @param {Array<{authors: Array<{name: string, email: string}>, kind?: string, standalone?: boolean}>} aliases
 */
export async function saveAuthorAliases(aliases) {
  const api = bridge()?.settings;
  if (typeof api?.setAuthorAliases !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await api.setAuthorAliases(aliases)) ?? { ok: false, message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, message: `Could not save the author aliases: ${err?.message ?? err}` };
  }
}

/**
 * The Contributors section data for the open repo: { aliases, identities:
 * [{ identityId, displayName, kind, commitCount, members: [{ authorId, name,
 * email, mailmapName, mailmapEmail, commitCount, mergeRule }] }], suggestions:
 * [{ name, identityIds }] }, or null with no repo open, no bridge or an IPC error.
 */
export async function getAuthorIdentities() {
  const api = bridge()?.settings;
  if (typeof api?.authorIdentities !== 'function') return null;
  try {
    return (await api.authorIdentities()) ?? null;
  } catch {
    return null;
  }
}

// --- Help panel: open state and width (epic 21 FR-144, HELP-006) --------------

/**
 * The help panel's saved { open, width } from main's app settings. Closed at
 * 340 px without a bridge or on an IPC error; a bad value is normalised
 * (width clamped to 280–560 px).
 */
export async function getHelpPanel() {
  const api = bridge()?.settings;
  if (typeof api?.helpPanel !== 'function') return { ...HELP_PANEL_DEFAULTS };
  try {
    return normaliseHelpPanelState(await api.helpPanel());
  } catch {
    return { ...HELP_PANEL_DEFAULTS };
  }
}

/**
 * Saves `{ open?, width? }` in main (sent as a plain copy). Resolves to the
 * stored { open, width }, or null when it could not be saved.
 */
export async function saveHelpPanel(patch) {
  const api = bridge()?.settings;
  if (typeof api?.setHelpPanel !== 'function') return null;
  try {
    const value = await api.setHelpPanel(ipcPlain(patch));
    return value && typeof value === 'object' ? normaliseHelpPanelState(value) : null;
  } catch {
    return null;
  }
}

// --- Settings → Analysis: secret scan (epic 9 FR-060) --------------------------

/** On unless main says otherwise (default true; no bridge or an IPC error also reads as on). */
export async function getSecretScan() {
  const api = bridge()?.settings;
  if (!api?.secretScan) return true;
  try {
    const value = await api.secretScan();
    return typeof value === 'boolean' ? value : true;
  } catch {
    return true;
  }
}

/** Saves the switch in main; resolves to the stored boolean, or null when it could not be saved. */
export async function saveSecretScan(enabled) {
  const api = bridge()?.settings;
  if (!api?.setSecretScan) return null;
  try {
    const value = await api.setSecretScan(enabled);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

// --- Branch switch and Settings → Analysis history range (epic 14 FR-091, FR-092) ---

/**
 * FR-091: Analyse Branch, and FR-090's ⌘R / sidebar refresh — incremental
 * re-analysis of the open repo at its current HEAD; progress arrives on
 * onRunEvent. Resolves to the open result ({ ok: true, repo, incremental, … })
 * or { ok: false, reason, message } (busy, no repo, no bridge).
 */
export async function reanalyseRepo() {
  const fn = bridge()?.repo?.reanalyse;
  if (typeof fn !== 'function') return { ok: false, reason: 'no-bridge', message: NO_BRIDGE };
  try {
    return (await fn()) ?? { ok: false, reason: 'no-response', message: 'No response from the application.' };
  } catch (err) {
    return { ok: false, reason: 'error', message: `Could not re-analyse the repository: ${err?.message ?? err}` };
  }
}

/**
 * NPX-002: main opens a repository path from the command line (first launch or
 * a second launch) through openRepo and returns the OpenResult; null when no
 * path is waiting, without a bridge or on an IPC error.
 */
export async function takeLaunchOpen() {
  const fn = bridge()?.repo?.takeLaunchOpen;
  if (typeof fn !== 'function') return null;
  try {
    return (await fn()) ?? null;
  } catch (err) {
    return { ok: false, reason: 'error', message: `Could not open the repository: ${err?.message ?? err}` };
  }
}

/** NPX-002: main has a command-line path waiting; returns an unsubscribe function. */
export const onLaunchOpen = (callback) => bridge()?.repo?.onLaunchOpen?.(callback) ?? (() => {});

/** FR-091: HEAD moved while the app was in the background; returns an unsubscribe function. */
export const onHeadChanged = (callback) => bridge()?.repo?.onHeadChanged?.(callback) ?? (() => {});

/** FR-091: "Auto re-analyse on branch switch"; off unless main says on (no bridge or an IPC error also reads as off). */
export async function getAutoReanalyse() {
  const api = bridge()?.settings;
  if (typeof api?.autoReanalyse !== 'function') return false;
  try {
    return (await api.autoReanalyse()) === true;
  } catch {
    return false;
  }
}

/** Saves the switch in main; resolves to the stored boolean, or null when it could not be saved. */
export async function saveAutoReanalyse(enabled) {
  const api = bridge()?.settings;
  if (typeof api?.setAutoReanalyse !== 'function') return null;
  try {
    const value = await api.setAutoReanalyse(enabled);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

export { HISTORY_RANGE_OPTIONS };
const HISTORY_RANGE_VALUES = HISTORY_RANGE_OPTIONS.map((o) => o.value);

/** FR-092: the git history range ('all' | '24' | '12' | '6' | '3'); 'all' without a bridge or on an error. */
export async function getHistoryRange() {
  const api = bridge()?.settings;
  if (typeof api?.historyRange !== 'function') return 'all';
  try {
    const value = await api.historyRange();
    return HISTORY_RANGE_VALUES.includes(value) ? value : 'all';
  } catch {
    return 'all';
  }
}

/** Saves the range in main (the pipeline applies it from the next run); the stored value, or null. */
export async function saveHistoryRange(range) {
  const api = bridge()?.settings;
  if (typeof api?.setHistoryRange !== 'function') return null;
  try {
    const value = await api.setHistoryRange(range);
    return HISTORY_RANGE_VALUES.includes(value) ? value : null;
  } catch {
    return null;
  }
}

// --- Settings → Analysis → Semantic search (epic 16 FR-100, SEMRET-007) -------
// The switch and the default retrieval mode are app-wide settings in main; the
// embedding model is downloaded through the models seam above (MODELS_LIST
// answers it under embeddingModels). Mode availability is ASK_RETRIEVAL_MODES.

const RETRIEVAL_MODE_VALUES = ['lexical', 'semantic', 'hybrid'];

/** FR-100: "Semantic search"; off unless main says on (no bridge or an IPC error also reads as off). */
export async function getSemanticSearch() {
  const api = bridge()?.settings;
  if (typeof api?.semanticSearch !== 'function') return false;
  try {
    return (await api.semanticSearch()) === true;
  } catch {
    return false;
  }
}

/** Saves the switch in main (the next run's Embed code stage and the next Ask use it); the stored boolean, or null. */
export async function saveSemanticSearch(enabled) {
  const api = bridge()?.settings;
  if (typeof api?.setSemanticSearch !== 'function') return null;
  try {
    const value = await api.setSemanticSearch(enabled);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

/** FR-100: the saved default retrieval mode, or null (automatic) when unset, without a bridge or on an error. */
export async function getRetrievalMode() {
  const api = bridge()?.settings;
  if (typeof api?.retrievalMode !== 'function') return null;
  try {
    const value = await api.retrievalMode();
    return RETRIEVAL_MODE_VALUES.includes(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Saves the default retrieval mode ('lexical' | 'semantic' | 'hybrid', or null
 * for automatic). Resolves { ok: true, mode } with the stored value, or
 * { ok: false, message } when it could not be saved.
 */
export async function saveRetrievalMode(mode) {
  const api = bridge()?.settings;
  if (typeof api?.setRetrievalMode !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    const value = await api.setRetrievalMode(mode);
    if (value === null || RETRIEVAL_MODE_VALUES.includes(value)) return { ok: true, mode: value };
    return { ok: false, message: value?.message || 'Could not save the default retrieval mode.' };
  } catch (err) {
    return { ok: false, message: err?.message || 'Could not save the default retrieval mode.' };
  }
}

/**
 * FR-104: retrieval mode availability for the open repo ({ semanticSearchEnabled,
 * embeddingModel, modelDownloaded, vectorsPresent, savedDefaultMode, defaultMode,
 * modes: { lexical|semantic|hybrid: { available, reason } } }), or null.
 */
export const fetchRetrievalModes = () => aiCall('ask', 'retrievalModes', [], null);

// --- Hotspots: read-only IPC (epic 3 FR-020, FR-021) ---------------------------

/**
 * FR-020: every analysed file at HEAD with its size, churn, complexity, code
 * age, fix commits and per-metric values, ranked by `metric`, or null.
 * @param {{metric?: string, limit?: number}} [options]
 */
export async function fetchHotspots(options) {
  const api = bridge()?.hotspots;
  if (!api?.summary) return null;
  return (await (options === undefined ? api.summary() : api.summary(options))) ?? null;
}

/**
 * FR-021: the Hotspots inspector for one file (churn, complexity, lines, code
 * age, fix commits, fix ratio and the 26-week timeline), or null.
 */
export async function fetchFileTimeline(filePath) {
  const api = bridge()?.hotspots;
  if (!api?.fileTimeline) return null;
  return (await api.fileTimeline(filePath)) ?? null;
}

// --- Ownership: Hotspots inspector authors and the Files blame strip (epic 4) --

/** Authors listed in the Hotspots inspector's Top Authors bars. */
export const TOP_AUTHORS_LIMIT = 5;

/**
 * FR-026: one file's line ownership (author count, bus factor, top owner and
 * the top authors), or null. `blamed` is false without history or blame.
 */
export async function fetchFileOwnership(filePath) {
  const api = bridge()?.hotspots;
  if (!api?.fileOwnership) return null;
  return (await api.fileOwnership(filePath, { limit: TOP_AUTHORS_LIMIT })) ?? null;
}

/**
 * FR-028: the Files blame-age strip for one file (blamed line ranges with
 * commit, authored time and author), or null. `blamed` is false without
 * history or blame.
 */
export async function fetchBlameStrip(filePath) {
  const api = bridge()?.files;
  if (!api?.blame) return null;
  return (await api.blame(filePath)) ?? null;
}

// --- Module structure: Files Dependencies and Hotspots co-change (epic 6) -----

/** Partners listed in the Hotspots inspector's "Changes Together With". */
export const COCHANGE_LIMIT = 5;

/**
 * FR-038: one file's imports and importers with their modules' cycle flags,
 * and whether the file's own module is in a cycle, or null (no bridge, or the
 * query failed). modulePath is null before Transform wrote a module graph.
 */
export async function fetchFileDependencies(filePath) {
  const api = bridge()?.files;
  if (typeof api?.dependencies !== 'function') return null;
  try {
    return (await api.dependencies(filePath)) ?? null;
  } catch {
    return null;
  }
}

/**
 * FR-040: the files that change together with one file (confidence and
 * has_import_edge per partner), or null (no bridge, or the query failed).
 */
export async function fetchCochange(filePath) {
  const api = bridge()?.hotspots;
  if (typeof api?.cochange !== 'function') return null;
  try {
    return (await api.cochange(filePath, { limit: COCHANGE_LIMIT })) ?? null;
  } catch {
    return null;
  }
}

// --- Commit History: read-only IPC (epic 4 FR-027) -----------------------------
// Each call resolves to null when the bridge is absent or the query fails, so
// the screen shows dashes / "History unavailable" instead of throwing.

async function historyCall(name, ...args) {
  const fn = bridge()?.history?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

const tzOptions = () => ({ tzOffsetMinutes: new Date().getTimezoneOffset() });

/** FR-027: the stat strip (commits 90d, authors, merged PRs estimate, reverts, avg size, off-hours), or null. */
export const fetchCommitStats = () => historyCall('stats', tzOptions());

/** FR-027: the 26-week activity heatmap in local days, or null. */
export const fetchCommitHeatmap = () => historyCall('heatmap', tzOptions());

/** FR-027: the reverts and review-concentration insight cards, or null. */
export const fetchCommitInsights = () => historyCall('insights');

/**
 * FR-027: one page of the commit list behind the git graph, or null.
 * @param {{offset?: number, limit?: number, firstParent?: boolean}} options
 */
export const fetchCommitPage = (options) => historyCall('commits', options);

/** FR-027: the commit inspector for one sha, or null. */
export const fetchCommitDetail = (sha) => historyCall('commit', sha);

// --- Overview: read-only report IPC (epic 5 FR-030, FR-031) --------------------
// Over the report_* layer written by the Load reporting stage. Each call
// resolves to null when the bridge is absent or the query fails; before the
// stage has run the queries answer `available: false` / empty lists.

async function overviewCall(name, ...args) {
  const fn = bridge()?.overview?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/** FR-031: summary strip, health score + tone, weights_version and sub-scores, or null. */
export const fetchOverview = () => overviewCall('summary');

/**
 * FR-031: the Key Risks in rank order (each with its shared severity level and target), or null.
 * @param {{limit?: number}} [options]
 */
export const fetchRisks = (options) => (options === undefined ? overviewCall('risks') : overviewCall('risks', options));

/**
 * FR-031: the Top Hotspots (with reasons) and the mini treemap rows, or null.
 * @param {{limit?: number, treemapLimit?: number}} [options]
 */
export const fetchTopHotspots = (options) =>
  options === undefined ? overviewCall('topHotspots') : overviewCall('topHotspots', options);

// --- Trends versus the previous snapshot: read-only IPC (epic 14 FR-089) -------
// Shapes in src/main/queries/trendQueries.js. Without a previous snapshot the
// queries answer hasTrend: false; null when the bridge is absent or a query fails.

async function trendCall(name, ...args) {
  const fn = bridge()?.trends?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/** FR-089: health score and sub-score deltas, or null. */
export const fetchHealthTrend = () => trendCall('health');

/** FR-089: new and resolved risks, or null. */
export const fetchRiskChanges = () => trendCall('risks');

/**
 * FR-089: per-function complexity deltas (Complexity Δ and Rising), or null.
 * @param {{risingOnly?: boolean, limit?: number}} [options]
 */
export const fetchComplexityDeltas = (options) =>
  options === undefined ? trendCall('complexity') : trendCall('complexity', options);

// --- Code Quality: read-only IPC (epic 7 FR-047) -------------------------------
// The stat strip / tab count pills and the Duplication, Dead Code, Type Safety,
// TODOs and Tests tabs. Each call resolves to null when the bridge is
// absent or the query fails; before Transform has run the queries answer empty
// lists. Every finding has path, startLine and endLine for opening Files.

async function qualityCall(name, options) {
  const fn = bridge()?.quality?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await (options === undefined ? fn() : fn(options))) ?? null;
  } catch {
    return null;
  }
}

/** FR-047: stat strip counts (duplication, dead code, smells, TODOs, untested files; `counts` = tab pills), or null. */
export const fetchQualityStats = () => qualityCall('stats');

/**
 * FR-043: verified duplication groups (stored match kind, shared tokens, spans, completeness,
 * total / returned / capped and definitions), or null. AD_HOC-001: `minSimilarity` (percent;
 * 0 or absent = no filter) filters by similarity to each group's reference in main, before the limit.
 * @param {{limit?: number, minSimilarity?: number}} [options]
 */
export const fetchDuplication = (options) => qualityCall('duplication', options);

/**
 * DUPACC-005: one anchor/member pair of a duplication group from stored source at the
 * analysed commit (bounded tokens and text), or null.
 * @param {{clusterId: number, evidenceId?: number, maxTokens?: number, maxChars?: number}} request
 */
export const fetchDuplicationEvidence = (request) => qualityCall('duplicationEvidence', request);

/**
 * FR-044: likely dead code (reason, symbol name / lines, possible dynamic use), or null.
 * @param {{limit?: number}} [options]
 */
export const fetchDeadCode = (options) => qualityCall('deadCode', options);

/**
 * FR-045: Type Safety smells with rule / language facets, or null.
 * @param {{rule?: string|string[], language?: string|string[], limit?: number}} [options]
 */
export const fetchSmells = (options) => qualityCall('smells', options);

/**
 * FR-046: TODO rows with blame age and tag counts, or null.
 * @param {{limit?: number}} [options]
 */
export const fetchDocsTodos = (options) => qualityCall('docsTodos', options);

/**
 * FR-046 / FR-047: source files without tests, churn descending, or null.
 * @param {{limit?: number}} [options]
 */
export const fetchUntestedFiles = (options) => qualityCall('untested', options);

// --- Secret findings: read-only IPC (epic 9 FR-058, FR-059) ---------------------
// The Secrets tab list and the Files gutter lines. Payloads carry masked
// previews only (NFR-015). Each call resolves to null when the bridge is absent
// or the query fails; with the scan off or nothing found, main answers empty
// lists.

async function secretsCall(name, ...args) {
  const fn = bridge()?.secrets?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/**
 * FR-058: every finding at HEAD (rule id / label, severity tone, path, line,
 * masked preview, entropy, first-seen commit) with counts by tone, or null.
 * @param {{limit?: number}} [options]
 */
export const fetchSecretFindings = (options) =>
  options === undefined ? secretsCall('list') : secretsCall('list', options);

/**
 * FR-059: the finding lines (line, rule, severity tone, masked preview) for one
 * file, or null (also for an empty path).
 * @param {string} filePath
 */
export const fetchFileSecretLines = (filePath) =>
  typeof filePath === 'string' && filePath !== '' ? secretsCall('fileLines', filePath) : Promise.resolve(null);

// Dismiss / restore a secret finding (QFP-008 over the QFP-007 bridge, epic 51
// FR-255). They write only the per-repo database's user_ layer, never the
// analysed repository; null when the bridge is absent or the call fails. The
// Secrets sub-score follows when the reporting stage next runs.

/**
 * Dismisses a secret finding by fingerprint; the dismissal record, or null when nothing was saved.
 * @param {string} fingerprint
 * @param {'not_a_problem'|'intended'} reason
 */
export const dismissSecretFinding = (fingerprint, reason) => secretsCall('dismiss', fingerprint, reason);

/** Restores a dismissed secret finding: { fingerprint, restored }, or null. @param {string} fingerprint */
export const restoreSecretFinding = (fingerprint) => secretsCall('restore', fingerprint);

// --- Security findings: read-only IPC (epic 29) ---------------------------------
// The Security screen (stat strip, findings table, detail panel) and the Files
// security gutter. Each call resolves to null when the bridge is absent or the
// query fails; before Transform has run, main answers zero counts and empty
// lists.

async function securityCall(name, ...args) {
  const fn = bridge()?.security?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/** Unsuppressed counts by severity, confidence, CWE and language, plus the suppressed count, or null. */
export const fetchSecurityStats = () => securityCall('stats');

/**
 * The findings table, by confidence then severity, or null. Suppressed
 * findings are hidden unless `suppressed` is true (only them) or 'all'.
 * @param {{severity?: string|string[], confidence?: string|string[], cwe?: string|string[],
 *          language?: string|string[], rule?: string|string[], suppressed?: boolean|'all', limit?: number}} [options]
 */
export const fetchSecurityFindings = (options) =>
  options === undefined ? securityCall('findings') : securityCall('findings', options);

/**
 * One finding's detail (rule message, fix, CWE, OWASP, evidence, symbol and
 * reaching entry points), or null (also for an id that is not a positive integer).
 * @param {number} id
 */
export const fetchSecurityFinding = (id) =>
  Number.isInteger(id) && id > 0 ? securityCall('finding', id) : Promise.resolve(null);

/**
 * One file's unsuppressed finding lines for the gutter, with its suppressed
 * count, or null (also for an empty path).
 * @param {string} filePath
 */
export const fetchFileSecurityLines = (filePath) =>
  typeof filePath === 'string' && filePath !== '' ? securityCall('fileLines', filePath) : Promise.resolve(null);

// --- Anti-pattern findings: read-only IPC (epic 41, XLAP-020) -------------------
// The Code Quality Anti-patterns panel (XLAP-021). Each call resolves to null
// when the bridge is absent or the query fails; before Transform has run, main
// answers zero counts and empty lists. Dismissals are already applied by main.

async function antipatternCall(name, ...args) {
  const fn = bridge()?.antipatterns?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/**
 * The stat strip over the shown findings (total, changed, reached, dismissed,
 * noise-budget rules) and what was checked ({ functions, rules }), or null.
 * @param {{includeAudit?: boolean}} [options]
 */
export const fetchAntipatternStats = (options) =>
  options === undefined ? antipatternCall('stats') : antipatternCall('stats', options);

/**
 * The shown findings in consequence order, or null.
 * @param {{includeAudit?: boolean, limit?: number}} [options]
 */
export const fetchAntipatternFindings = (options) =>
  options === undefined ? antipatternCall('findings') : antipatternCall('findings', options);

/**
 * The findings grouped theme → rule → file, with the noise-budget summary rows, or null.
 * @param {{includeAudit?: boolean}} [options]
 */
export const fetchAntipatternGroups = (options) =>
  options === undefined ? antipatternCall('groups') : antipatternCall('groups', options);

// Dismiss / restore (XLAP-023 over the XLAP-022 bridge, FR-211). They write only
// the per-repo database's user_ layer, never the analysed repository; null when
// the bridge is absent or the call fails.

/**
 * Dismisses a finding by fingerprint; the dismissal record, or null when nothing was saved.
 * @param {string} fingerprint
 * @param {'not_a_problem'|'intended'} reason
 */
export const dismissAntipatternFinding = (fingerprint, reason) => antipatternCall('dismiss', fingerprint, reason);

/** Restores a dismissed finding: { fingerprint, restored }, or null. @param {string} fingerprint */
export const restoreAntipatternFinding = (fingerprint) => antipatternCall('restore', fingerprint);

/** Repository Settings → Dismissed findings: the dismissals, newest first, or null. */
export const fetchDismissedAntipatternFindings = () => antipatternCall('dismissals');

// Rule health and the developer setting (XLAP-025 over the XLAP-024 bridge,
// FR-213). The setting is app-wide; while on, main includes `audit` findings,
// marked unverified, in every anti-pattern answer and in Rule health.

/** Settings → Rule health: { includeAudit, snapshots, latestCommitSha, rules }, or null. */
export const fetchAntipatternRuleHealth = () => antipatternCall('ruleHealth');

/** FR-213: "Show unverified anti-pattern findings"; off unless main says on (no bridge or an error also reads as off). */
export async function getShowAuditFindings() {
  const api = bridge()?.settings;
  if (typeof api?.showAuditFindings !== 'function') return false;
  try {
    return (await api.showAuditFindings()) === true;
  } catch {
    return false;
  }
}

/** Saves the developer switch in main; the stored boolean, or null when it could not be saved. */
export async function saveShowAuditFindings(enabled) {
  const api = bridge()?.settings;
  if (typeof api?.setShowAuditFindings !== 'function') return null;
  try {
    const value = await api.setShowAuditFindings(enabled);
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

// --- External service calls: read-only IPC (epic 35 FR-197) --------------------
// The External Service Calls screen (stat strip, destinations, detail, Packages
// and Declared tabs), from the EGRS-004 egress:* queries. Phone-home flags come
// computed by main with the repo's expected-services allowlist applied. Each
// call resolves to null when the bridge is absent or the query fails.

async function egressCall(name, ...args) {
  const fn = bridge()?.egress?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/** { destinations, callSites, phoneHomeFlags, telemetrySdks, dynamicCount, lastAudit }, or null. */
export const fetchEgressStats = () => egressCall('stats');

/** Every destination at the analysed commit, with its flag and reasons, or null. */
export const fetchEgressDestinations = () => egressCall('destinations');

/**
 * One destination with its call sites, evidence, reaching entry points and
 * identity reads, or null (also for an empty key).
 * @param {string} key  the destination key
 */
export const fetchEgressDestination = (key) =>
  typeof key === 'string' && key !== '' ? egressCall('destination', key) : Promise.resolve(null);

/** Network-capable lockfile packages with a used / installed-but-unseen state, or null. */
export const fetchEgressPackages = () => egressCall('packages');

/** Declared services: infrastructure, CSP entries and endpoint-like env names, or null. */
export const fetchEgressDeclared = () => egressCall('declared');

// --- Flow reach: read-only IPC (epic 27 FR-167 to FR-169) ----------------------
// The file view's Flows panel, the Hotspots Flow reach column and the entry
// point list. Tests are counted apart from production entry points; weak and
// import-level reach are reported separately (NFR-055). Each call resolves to
// null when the bridge is absent or the query fails; before Transform has run,
// main answers zero counts and empty lists.

async function flowCall(name, ...args) {
  const fn = bridge()?.flow?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await fn(...args)) ?? null;
  } catch {
    return null;
  }
}

/**
 * FR-168 / FR-169: one file's flow reach (counts, by-kind breakdown,
 * approximate flag) and the entry points reaching it, grouped by kind with
 * chokepoint marks, level and strong; tests separately. Null also for an
 * empty path.
 * @param {string} filePath
 */
export const fetchFlowReach = (filePath) =>
  typeof filePath === 'string' && filePath !== '' ? flowCall('reach', filePath) : Promise.resolve(null);

/** FR-170: per-file flow reach aggregates for Hotspots, with the production entry point total, or null. */
export const fetchFlowReachList = () => flowCall('list');

/** FR-167: every entry point with its reach size, the public API cap state and unresolved user entry points, or null. */
export const fetchEntryPoints = () => flowCall('entryPoints');

// --- Architecture Module Graph: read-only IPC (epic 6 FR-037) ------------------

/**
 * FR-037: the module graph at HEAD (modules with stats and cycle ids, module
 * edges with in_cycle, cycles, unresolved-import share), or null without a
 * bridge or on error. An analysed repo without structure metrics returns
 * empty lists. options.includeTestOnly (default false) adds the test-only
 * edges, each with testOnly true (epic 48 FR-237).
 */
export async function fetchModuleGraph(options) {
  const api = bridge()?.architecture;
  if (typeof api?.moduleGraph !== 'function') return null;
  try {
    const g = options?.includeTestOnly ? api.moduleGraph({ includeTestOnly: true }) : api.moduleGraph();
    return (await g) ?? null;
  } catch {
    return null;
  }
}

/**
 * One module's detail (architecture:module): stats, Imports / Imported By
 * with testOnly and, for a test-only edge, the importPairs behind it (epic 48
 * FR-237). Null without a bridge or on error.
 */
export async function fetchModuleDetail(modulePath) {
  const api = bridge()?.architecture;
  if (typeof api?.module !== 'function') return null;
  try {
    return (await api.module(modulePath)) ?? null;
  } catch {
    return null;
  }
}

// --- Diagrams: read-only IPC (epic 17 FR-112, FR-113; CDIAG-009) ---------------
// diagrams:list (the gallery groups) and diagrams:get (one computed model).
// Shapes: src/main/diagrams/diagramQueries.js, src/shared/diagrams/diagramModel.js.
// Both resolve to null without the bridge or on error.

/** The gallery: { commitSha, groups: [...] }, or null. */
export async function fetchDiagramList() {
  const api = bridge()?.diagrams;
  if (typeof api?.list !== 'function') return null;
  try {
    return (await api.list()) ?? null;
  } catch {
    return null;
  }
}

/** One diagram model for (type, scope, options), or null. */
export async function fetchDiagram(type, scope = null, options = null) {
  const api = bridge()?.diagrams;
  if (typeof api?.get !== 'function') return null;
  try {
    return (await api.get(type, ipcPlain(scope), ipcPlain(options))) ?? null;
  } catch {
    return null;
  }
}

/**
 * Writes a diagram export through diagrams:export (CDIAG-011, FR-117): main
 * shows the native save dialog and writes the file. Resolves to
 * { ok: true, path } | { ok: false, canceled, error? }; never rejects.
 * @param {{format: string, fileName: string, data: string|Uint8Array}} request
 */
export async function exportDiagram(request) {
  const api = bridge()?.diagrams;
  if (typeof api?.export !== 'function') return { ok: false, canceled: false, error: 'Export needs the desktop app' };
  try {
    return (await api.export(request)) ?? { ok: false, canceled: false, error: 'No answer from the app' };
  } catch (err) {
    return { ok: false, canceled: false, error: err?.message || String(err) };
  }
}

// --- AI-assisted diagrams (epic 18 AIDIAG-005), following the Ask pattern ------
// generateAiDiagram resolves { ok: true, requestId, kind, scopeRef }; progress
// (node steps), tokens and done / cancelled / error / unavailable (with a reason)
// follow on onAiDiagramEvent.
// fetchAiDiagram reads the latest stored result for the open commit. Failures
// resolve to { ok: false, code, message } (cancel: false) instead of throwing.

/** Starts an AI diagram run: (kind, scope?, options?: { question }). */
export const generateAiDiagram = (kind, scope = null, options = null) => aiCall('diagrams', 'generateAi', [kind, ipcPlain(scope ?? null), ipcPlain(options ?? null)], failure);

/** Cancel. True when the run was going; a cancelled run stores nothing. */
export const cancelAiDiagram = (requestId) => aiCall('diagrams', 'cancelAi', [requestId], false);

/** The latest stored AI diagram for (kind, scope, options) with provider, model, dropped, citations, guard and outOfDate. */
export const fetchAiDiagram = (kind, scope = null, options = null) => aiCall('diagrams', 'getAi', [kind, ipcPlain(scope ?? null), ipcPlain(options ?? null)], failure);

/** Subscribe to AI diagram events for this window; returns an unsubscribe function. */
export const onAiDiagramEvent = (callback) => bridge()?.diagrams?.onAiEvent?.(callback) ?? (() => {});

/** Copy Mermaid (FR-117): the text on the clipboard through diagrams:copy, else the web clipboard. Resolves to true on success. */
export async function copyDiagramText(text) {
  const api = bridge()?.diagrams;
  try {
    if (typeof api?.copy === 'function') {
      await api.copy(text);
      return true;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  return false;
}

// --- Settings > AI tool access (epic 36 TOOLS-005, FR-201) ---------------------
// The on/off switch (off by default) and the scopes, the external agent setup
// for the open repo (paths resolved by main) and the recent MCP calls. Every
// read tolerates a missing bridge: the switch reads off, every scope on, no
// snippets and no calls.

const TOOL_ACCESS_DEFAULT = () => ({ enabled: false, scopes: { metrics: true, raw: true, source: true, ai: true } });

/** Resolves to { enabled, scopes: { metrics: true, raw, source, ai } }. */
export const fetchToolAccess = () => aiCall('toolAccess', 'get', [], TOOL_ACCESS_DEFAULT);

/** Saves { enabled? } and/or { scopes: { raw?, source?, ai? } }. Resolves { ok, enabled, scopes } or { ok: false, message }. */
export const saveToolAccess = (patch) =>
  aiCall('toolAccess', 'set', [ipcPlain(patch)], (err) => ({ ok: false, message: err?.message ?? NO_BRIDGE }));

/** The open repo's setup for Claude Code, Codex and Cursor, or null (no repo open / no bridge). */
export const fetchToolAccessSnippets = () => aiCall('toolAccess', 'snippets', [], null);

/** The last 50 MCP tool calls, newest first ([] when none). */
export const fetchRecentToolCalls = async () => {
  const res = await aiCall('toolAccess', 'recentCalls', [], null);
  return Array.isArray(res?.entries) ? res.entries : [];
};

/** Every tool the MCP server can offer, with scope, row cap and input schema ([] when none or no bridge). TOOLS-009. */
export const fetchAvailableTools = async () => {
  const res = await aiCall('toolAccess', 'tools', [], null);
  return Array.isArray(res?.tools) ? res.tools : [];
};

/** Copies text (a setup snippet) to the clipboard through main, like Copy Mermaid. Resolves to true on success. */
export const copyText = (text) => copyDiagramText(text);

// --- Dependencies: read-only IPC (epic 8 FR-053) -------------------------------
// Header counts, the package table, a version's advisory details and "Used In"
// (raw_import specifiers). Each call resolves to null when the bridge is absent
// or the query fails; before the dependency transform has run the queries
// answer zero counts / empty lists. Shapes: src/main/queries/dependencyQueries.js.

async function dependencyCall(name, arg) {
  const fn = bridge()?.dependencies?.[name];
  if (typeof fn !== 'function') return null;
  try {
    return (await (arg === undefined ? fn() : fn(arg))) ?? null;
  } catch {
    return null;
  }
}

/** FR-053: header counts (total, direct, vulnerable, major behind, licence issues, deprecated, not checked, per severity), or null. */
export const fetchDependencySummary = () => dependencyCall('summary');

/**
 * FR-053: the package table (one row per package version with flags), or null.
 * @param {{filter?: string, search?: string, limit?: number}} [options]
 */
export const fetchDependencies = (options) => dependencyCall('list', options);

/** FR-053: one package version's advisories, most severe first, or null. */
export const fetchDependencyAdvisories = (target) => dependencyCall('advisories', target);

/** FR-053: "Used In" files for one package ({ importsAvailable, files }), or null. */
export const fetchDependencyUsage = (target) => dependencyCall('usedIn', target);

// --- Code Map (epic 26 CMAP-004, FR-161..FR-163, FR-166) ------------------------
// codemap:preflight / start / cancel / status / latest / stale and the
// codemap:event progress events (src/main/ai/codemap/codemapIpc.js). Each one
// resolves to main's { ok, ... } answer, or { ok: false, code, message }
// without a bridge or on an IPC error.

/** CODEMAP_PREFLIGHT: the supported CLIs, repo size, commit state, mode, stale modules and timeout. */
export const fetchCodemapPreflight = () => aiCall('codemap', 'preflight', [], failure);
/** CODEMAP_START ({ provider, mode }) after the user confirmed the warnings dialog. */
export const startCodemapRun = (request) => aiCall('codemap', 'start', [ipcPlain(request ?? null)], failure);
/** CODEMAP_CANCEL: kills the open repo's run. */
export const cancelCodemapRun = () => aiCall('codemap', 'cancel', [], failure);
/** CODEMAP_STATUS: the open repo's current or last run. */
export const fetchCodemapStatus = () => aiCall('codemap', 'status', [], failure);
/** CODEMAP_LATEST: the latest ok map and the latest failed run when newer. */
export const fetchLatestCodemap = () => aiCall('codemap', 'latest', [], failure);
/** CODEMAP_STALE: the modules changed, added and removed since the latest map. */
export const fetchCodemapStale = () => aiCall('codemap', 'stale', [], failure);
/** CODEMAP_EVENT subscription; returns the unsubscribe. */
export const onCodemapEvent = (callback) => bridge()?.codemap?.onEvent?.(callback) ?? (() => {});

// --- Expected external services: the per-repo allowlist (epic 35 §3, EGRS-006) --
// Entries are { kind: 'host' | 'env', value }. Main validates and saves them
// (EGRS-004); add and remove resolve to { ok, entries } or { ok: false, message }.

/** The open repo's expected services, or null (no bridge, no repository). */
export const fetchEgressAllowlist = () => egressCall('allowlist');

async function egressMutate(name, entry) {
  const fn = bridge()?.egress?.[name];
  if (typeof fn !== 'function') return { ok: false, message: NO_BRIDGE };
  try {
    return (await fn(entry)) ?? { ok: false, message: 'Could not save the expected services.' };
  } catch (e) {
    return { ok: false, message: e?.message || 'Could not save the expected services.' };
  }
}

/** Adds { kind, value } to the open repo's expected services. */
export const addExpectedService = (entry) => egressMutate('addExpected', entry);

/** Removes { kind, value } from the open repo's expected services. */
export const removeExpectedService = (entry) => egressMutate('removeExpected', entry);

// --- Phone-home audit (epic 35 §3, EGRS-008) ---------------------------------------
// egress:audit:preflight / start / cancel / status / latest and the
// egress:audit:event progress events (src/main/ai/egress/egressAuditIpc.js).
// Each one resolves to { ok: false, code, message } when the bridge is absent
// or the call fails.

async function auditCall(name, args) {
  const fn = bridge()?.egress?.audit?.[name];
  if (typeof fn !== 'function') return failed();
  try {
    return (await fn(...args)) ?? failed();
  } catch (err) {
    return failure(err);
  }
}

/** EGRESS_AUDIT_PREFLIGHT: the providers (local / remote), the default local one and the rough size. */
export const fetchEgressAuditPreflight = () => auditCall('preflight', []);
/** EGRESS_AUDIT_START ({ provider }) after the user confirmed the dialog. */
export const startEgressAudit = (request) => auditCall('start', [{ provider: typeof request?.provider === 'string' ? request.provider : null }]);
/** EGRESS_AUDIT_CANCEL: stops the open repo's run. */
export const cancelEgressAudit = () => auditCall('cancel', []);
/** EGRESS_AUDIT_STATUS: the open repo's current or last run. */
export const fetchEgressAuditStatus = () => auditCall('status', []);
/** EGRESS_AUDIT_LATEST: the analysed commit's newest audit ({ ok: true, audit }). */
export const fetchLatestEgressAudit = () => auditCall('latest', []);
/** EGRESS_AUDIT_EVENT subscription; returns the unsubscribe. */
export const onEgressAuditEvent = (callback) => bridge()?.egress?.audit?.onEvent?.(callback) ?? (() => {});
