// Electron main process: owns the window, settings, recent repos,
// starts pipeline runs and serves read-only IPC queries (Architecture §3).
//
// The logic lives in Electron-free modules so it can be unit tested:
//   src/main/repo/openRepo.js            validate → HEAD → recents → run or ready
//   src/main/pipeline/workerManager.js   fork, forward events, fail runs on crash
//   src/main/queries/*.js                read-only SQL over insight.db
// This file only wires them to Electron: dialog, windows, ipcMain, utilityProcess.
import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, session as electronSession, shell, utilityProcess } from 'electron';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC, WORKER_MSG } from '../shared/ipcChannels.js';
import { checkGit } from '../shared/git/checkGit.js';
import { configureInsightDb, openInsightDb } from '../shared/db/insightDb.js';
import { openRecentsStore } from './repo/recentsStore.js';
import { listDatabases, databaseStats } from './repo/databaseInventory.js';
import { openSettingsStore } from './settings/settingsStore.js';
import { openExclusionsStore } from './settings/exclusionsStore.js';
import { createExclusionsHandlers } from './settings/exclusionsIpc.js';
import { openOwnershipRisksStore } from './settings/ownershipRisksStore.js';
import { createOwnershipRisksHandlers } from './settings/ownershipRisksIpc.js';
import { openToolAccessStore } from './settings/toolAccessStore.js';
import { createToolAccessHandlers } from './settings/toolAccessIpc.js';
import { createScopedTools } from './ai/tools/scopedTools.js';
import { listTools } from './ai/tools/registry.js';
import { openAnalysisStagesStore } from './settings/analysisStagesStore.js';
import { createAnalysisStagesHandlers } from './settings/analysisStagesIpc.js';
import { openRepoPreferencesStore, newRepoDefaults, migrateRepoPreferences } from './settings/repoPreferencesStore.js';
import { createRepoPreferencesHandlers } from './settings/repoPreferencesIpc.js';
import { runFlagsFor } from './settings/repoRunFlags.js';
import { openEgressAllowlistStore } from './settings/egressAllowlistStore.js';
import { createEgressAllowlistHandlers } from './settings/egressAllowlistIpc.js';
import { getEgressStats, getEgressDestinations, getEgressDestination, getEgressPackages, getEgressDeclared } from './queries/egressQueries.js';
import { openEntryPointsStore } from './settings/entryPointsStore.js';
import { createEntryPointsHandlers, readAppliedUserEntryPoints } from './settings/entryPointsIpc.js';
import { openSecuritySuppressionsStore } from './settings/securitySuppressionsStore.js';
import { createSecuritySuppressionsHandlers } from './settings/securitySuppressionsIpc.js';
import { openAuthorAliasesStore } from './settings/authorAliasesStore.js';
import { createAuthorAliasesHandlers } from './settings/authorAliasesIpc.js';
import { getAuthorIdentities } from './queries/authorIdentityQueries.js';
import { openHelpPanelStore } from './settings/helpPanelStore.js';
import { openReportSettingsStore } from './report/reportSettingsStore.js';
import { createReportHandlers } from './report/reportIpc.js';
import { createReportExportHandlers, createReportPdfPrinter } from './report/reportExportIpc.js';
import { emptyReportModel } from './report/reportModel.js';
import { createReportBadgeHandlers } from './report/reportBadgesIpc.js';
import { HELP_PANEL_DEFAULTS } from '../shared/help/helpPanel.js';
import { createRepoOpener } from './repo/openRepo.js';
import { createGuardedOpen } from './repo/openGuard.js';
import { configureRepoForget, deleteRepoData, forgetRepo } from './repo/repoForget.js';
import { createWorkerManager } from './pipeline/workerManager.js';
import { getRepoInfo, getRunStatus, findLastCompletedRun } from './queries/repoQueries.js';
import { getRunOrigin } from './queries/originQueries.js';
import { getRailsApps } from './queries/railsQueries.js';
import { getParseSummary } from './queries/parseQueries.js';
import { getInventory } from './queries/inventoryQueries.js';
import { getFileTree, getFileContent, searchFilePaths } from './queries/fileQueries.js';
import { getComplexity, getFileMetrics } from './queries/complexityQueries.js';
import { getInventorySymbols } from './queries/symbolQueries.js';
import { getHotspots, getFileTimeline, getFileHistory, getHistoryStatus } from './queries/historyQueries.js';
import { getCommitStats, getCommitHeatmap, getCommitInsights, getCommitList, getCommitDetail } from './queries/commitHistoryQueries.js';
import { getFileOwnership, getBlameStrip } from './queries/ownershipQueries.js';
import { getReportOverview, getReportRisks, getTopHotspots, getHealthScore } from './queries/reportQueries.js';
import { getHealthTrend, getRiskChanges, getComplexityDeltas, getChangeSummary } from './queries/trendQueries.js';
import { createHeadChangeMonitor } from './repo/headChangeMonitor.js';
import {
  getModuleGraph,
  getModuleDetail,
  getFileDependencies,
  getCochangePartners,
  emptyModuleGraph,
  emptyModuleDetail,
  emptyFileDependencies,
  emptyCochange,
} from './queries/moduleQueries.js';
import { getQualityStats, getDuplication, getDeadCode, getSmells, getDocsTodos, getUntestedFiles } from './queries/qualityQueries.js';
import { getDuplicationEvidence, normalizeEvidenceRequest, normalizeMinSimilarity, invalidateDuplicationCaches } from './queries/duplicationQueries.js';
import { getDependencySummary, getDependencies, getDependencyAdvisories, getDependencyUsage } from './queries/dependencyQueries.js';
import { getSecretFindings, getFileSecretLines } from './queries/secretQueries.js';
import { dismissSecretFinding, restoreSecretFinding } from './queries/secretDismissals.js';
import { getFlowReach, listFlowReach, getEntryPoints } from './queries/flowQueries.js';
import { getSecurityStats, getSecurityFindings, getSecurityFinding, getFileSecurityLines } from './queries/securityQueries.js';
import { getAntipatternStats, getAntipatternFindings, getAntipatternGroups, includeAuditFor } from './queries/antipatternQueries.js';
import { getAntipatternRuleHealth } from './queries/antipatternRuleHealth.js';
import { dismissFinding, restoreFinding, listDismissedFindings, DISMISSAL_REASONS } from './queries/antipatternDismissals.js';
import { createDiagramHandlers } from './diagrams/diagramIpc.js';
import { createDiagramExportHandlers } from './diagrams/diagramExportIpc.js';
import { createModelDownloader } from './models/modelDownloader.js';
import { MODEL_STATE, openModelStore } from './models/modelStore.js';
import { openProviderSettingsStore } from './settings/providerSettingsStore.js';
import { openApiKeyStore } from './settings/apiKeyStore.js';
import { openGuardSettingsStore } from './settings/guardSettingsStore.js';
import { createInferenceClient } from './ai/inferenceClient.js';
import { RUNTIME_DIR_ARG, RUNTIME_STATUS, resolveLlamaRuntime, runtimeDirFor } from '../inference/llamaRuntime.js';
import { createLlamaRuntimeInstaller } from './ai/llamaRuntimeInstaller.js';
import { createLlamaRuntimeHandlers } from './ai/llamaRuntimeIpc.js';
import { createEmbeddedProvider } from './ai/providers/embeddedProvider.js';
import { createOllamaProvider } from './ai/providers/ollamaProvider.js';
import { getAnswer, listAnswers } from './ai/answerStore.js';
import { countSnapshotVectors } from './ai/semanticRetrieval.js';
import { createAiHandlers } from './ai/aiIpc.js';
import { createGuardedSend } from './ai/guard/guardedSend.js';
import { createLocalGuardProviderResolver } from './ai/guard/llmGuard.js';
import { createModuleSummaryService } from './ai/moduleSummaries.js';
import { createEmbedRequestHandler } from './ai/embedRequests.js';
import { createExplanationHandlers } from './ai/explanationIpc.js';
import { createAiDiagramHandlers, unavailableAiTypes } from './ai/aiDiagramIpc.js';
import { createHelpAskHandlers } from './ai/helpAskIpc.js';
import { createReportNarrativeHandlers } from './ai/reportNarrativeIpc.js';
import { createGuardDecisionBroker } from './ai/guard/guardDecisions.js';
import { createGuardHandlers } from './ai/guard/guardIpc.js';
import { createCliHandlers } from './ai/cliIpc.js';
import { createCodemapHandlers } from './ai/codemap/codemapIpc.js';
import { createEgressAuditHandlers } from './ai/egress/egressAuditIpc.js';
import { getLatestOkEgressAudit, applyAuditToDestinations, applyAuditToDestination, egressAuditSummary } from './ai/egress/egressAuditStore.js';
import { detectClis } from './ai/providers/cli/cliDetect.js';
import { createHelpHandlers } from './help/helpIpc.js';
import { attachNavCommands } from './navCommands.js';
import { createOpenExternalHandler } from './shell/openExternalIpc.js';
import { parseLaunchPath, secondInstancePath, createLaunchOpenQueue, revealWindow } from './shell/launchOpen.js';
import { registerCodemapFrameScheme, installCodemapFrame, denyWindowOpen } from './shell/codemapFrame.js';
import { getCodeMapById } from './ai/codemap/codemapStore.js';
import { openPromptOverridesStore } from './ai/prompts/promptOverridesStore.js';
import { createPromptsHandlers } from './ai/prompts/promptsIpc.js';
import { setPromptOverrideSource } from './ai/prompts/promptRegistry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const devServerUrl = process.env.VITE_DEV_SERVER_URL;

let recents = null;
let settings = null;
let exclusions = null;
/** SETTINGS_EXCLUSIONS_GET / _SET over the exclusions store and the open repo (epic 15). */
let exclusionsHandlers = null;
/** Per-repo single-owner risks setting ('auto' | true | false) and its GET / SET handlers (epic 5 FR-150). */
let ownershipRisks = null;
let ownershipRisksHandlers = null;
/**
 * The AI tool access scopes (epic 36 TOOLS-002), their GET / SET handlers, and
 * the tool registry as main's callers (Investigate, TOOLS-007) use it: every
 * listTools / callTool gets the scopes stored now.
 */
let toolAccess = null;
let toolAccessHandlers = null;
let insightTools = null;
let analysisStages = null;
let analysisStagesHandlers = null;
/** Per-repo title bar colour and Analysis options and their GET / SET / CURRENT handlers (epic 33 REPSET-001). */
let repoPreferences = null;
let repoPreferencesHandlers = null;
/** Per-repo expected external services, applied at query time (EGRS-004). */
let egressAllowlist = null;
let egressAllowlistHandlers = null;
/** Per-repo user entry points (file or path#symbol) and their GET / SET handlers (epic 27 FR-167, FLOW-002). */
let entryPoints = null;
let entryPointsHandlers = null;
/** Per-repo security suppression rules (rule id, optional path glob) and their LIST / ADD / REMOVE handlers (epic 29 FR-177, SECF-008). */
let securitySuppressions = null;
let securitySuppressionsHandlers = null;
let authorAliases = null;
let authorAliasesHandlers = null;
let helpPanel = null;
let promptsHandlers = null;
/** Per-repo Share Report settings (sections, includeNames) and the report:* handlers (epic 22 SHARE-001). */
let reportSettings = null;
let reportHandlers = null;
let opener = null;
let workerManager = null;
/** opener.open behind the busy guard: no switching repos mid-run (OPINV-009). */
let guardedOpen = null;
/** The inference host client (epic 10 ASK-003); the host is forked on first use. */
let inferenceClient = null;
/** Models, providers and Ask handlers (epic 10 ASK-007). */
let aiHandlers = null;
/** The local AI runtime (node-llama-cpp) status and its on-demand install (epic 44 NPX-005). */
let llamaRuntimeHandlers = null;
/** Guard decisions (warn / "ask before each request") awaiting a window's answer (epic 11 GUARD-005). */
let guardDecisions = null;
/** Guard settings, the outbound request log and decision answers (epic 11 GUARD-005). */
let guardHandlers = null;
/** Local CLI detection, settings and test run (epic 13 LCLI-005). */
let cliHandlers = null;
/** Module summaries for the AI enrichment stage, regenerate and the module count (epic 12 AIEXP-002). */
let moduleSummaries = null;
/** Answers the Embed code stage's embed requests through the inference host (epic 16 SEMRET-004). */
let embedRequests = null;
/** The downloaded embedding model's { id, dimensions } for a run's START_RUN, or null (SEMRET-004). */
let embeddingModelForRun = () => null;
/** Explanations, module summaries and the "Module summaries (LLM)" setting for the renderer (epic 12 AIEXP-003). */
let explanationHandlers = null;
/** AI-assisted diagrams: generate with streamed progress, cancel, get and the AI types' availability (epic 18 AIDIAG-005). */
let aiDiagramHandlers = null;
let helpAskHandlers = null;
/** The Share Report's AI narrative (epic 22 SHARE-006). */
let reportNarrativeHandlers = null;
// The code map runs (epic 26 CMAP-002), created with the AI services.
let codemapHandlers = null;
let egressAuditHandlers = null;
/** HEAD-change check on window focus (epic 14 TREND-005, FR-091). */
let headMonitor = null;

// --- current repo session ------------------------------------------------------
// One readonly connection to the open repo's insight.db, opened lazily (the
// worker creates the file on the first run) and closed when the repo changes.

let session = { repoId: null, db: null };

function closeSessionDb() {
  if (session.db?.open) session.db.close();
  session = { repoId: null, db: null };
}

/** Readonly db for the current repo, or null when there is no repo or no database yet. */
function sessionDb() {
  const repo = opener?.current();
  if (!repo) {
    closeSessionDb();
    return null;
  }
  if (session.db?.open && session.repoId === repo.repoId) return session.db;
  closeSessionDb();
  try {
    session = { repoId: repo.repoId, db: openInsightDb(repo.path, { readonly: true }) };
    return session.db;
  } catch (err) {
    // Not created yet (first run still starting) or unreadable. Logged so an
    // open failure is visible in the main-process log rather than lost.
    console.error(`[insight] could not open insight.db for ${repo.path}: ${err?.message ?? err}`);
    return null;
  }
}

/** Runs a query against the current repo's database at its HEAD; null when not available. */
function query(fn) {
  const repo = opener?.current();
  const db = sessionDb();
  if (!repo || !db) return null;
  return fn(db, repo);
}

function broadcast(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function onWorkerEvent(event) {
  if (event.type === WORKER_MSG.RUN_COMPLETED && event.repoId) recents?.touch(event.repoId);
  // A finished run rewrites the analysis: drop cached duplication results and sources.
  if (event.type === WORKER_MSG.RUN_COMPLETED) invalidateDuplicationCaches();
  broadcast(IPC.RUN_EVENT, event);
}

// --- argument guards (the renderer is on the other side of a trust boundary) --

function requireString(value, name) {
  if (typeof value !== 'string' || value === '') throw new TypeError(`${name} must be a non-empty string`);
  return value;
}

function optionalLimit(value) {
  return value === undefined ? undefined : Number(value);
}

// --- window --------------------------------------------------------------------

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    show: false,
    // Frameless: the renderer draws the prototype's own title bar and window buttons.
    frame: false,
    backgroundColor: '#161a1f',
    // Taskbar / window icon. Without it Windows shows electron.exe's default icon.
    icon: path.join(__dirname, '../../resources/icons/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once('ready-to-show', () => win.show());
  // Epic 26 CMAP-005 (NFR-049): no window opens from the renderer or its frames.
  denyWindowOpen(win.webContents);
  // Epic 23 NAV-002: mouse back / forward buttons arrive as app-commands on Windows.
  attachNavCommands(win);

  if (devServerUrl) {
    win.loadURL(devServerUrl);
  } else {
    win.loadFile(path.join(__dirname, '../../dist/renderer/index.html'));
  }
  return win;
}

// Window controls for the custom title bar.
ipcMain.on(IPC.WINDOW_MINIMIZE, (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
ipcMain.on(IPC.WINDOW_TOGGLE_MAXIMIZE, (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win) win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on(IPC.WINDOW_CLOSE, (e) => BrowserWindow.fromWebContents(e.sender)?.close());

ipcMain.handle(IPC.APP_INFO, () => ({
  name: app.getName(),
  version: app.getVersion(),
}));

// --- Welcome: git check, open, recents -----------------------------------------

ipcMain.handle(IPC.GIT_CHECK, () => checkGit());

ipcMain.handle(IPC.REPO_OPEN_DIALOG, async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const picked = await dialog.showOpenDialog(win, {
    title: 'Open a git repository',
    properties: ['openDirectory'],
  });
  if (picked.canceled || picked.filePaths.length === 0) return { ok: false, reason: 'cancelled', message: '' };
  return openRepo(picked.filePaths[0]);
});

ipcMain.handle(IPC.REPO_OPEN_PATH, (_e, folderPath) => openRepo(requireString(folderPath, 'path')));

async function openRepo(folderPath) {
  // Refuses with { ok: false, reason: 'busy', message } while another repo's
  // run is in flight (same pattern as RECENTS_REMOVE).
  const result = await guardedOpen(folderPath);
  // The session follows the opener: a new repo gets a fresh readonly connection.
  if (result.ok && session.repoId !== result.repo.repoId) closeSessionDb();
  return result;
}

// A repository path from the command line (NPX-002, epic 44 §3.2): this
// launch's own, or a second launch's handed over by the single-instance lock.
// It waits here until the renderer asks, then opens through openRepo exactly
// as Open Folder does (recents, analysis or the cached result, the same
// not-a-repository refusal).
const launchOpens = createLaunchOpenQueue({ notify: () => broadcast(IPC.APP_LAUNCH_OPEN_EVENT) });
ipcMain.handle(IPC.APP_LAUNCH_OPEN, () => {
  const folderPath = launchOpens.take();
  return folderPath ? openRepo(folderPath) : null;
});

ipcMain.handle(IPC.RECENTS_LIST, () => recents.list());

// Welcome's ✕ is Forget repository (epic 37 FR-205): the data folder, the
// recents entry and every per-repo setting. repoForget.js refuses while the
// repo is being analysed and closes main's handles on its database first.
ipcMain.handle(IPC.RECENTS_REMOVE, async (_e, repoId) => {
  requireString(repoId, 'repoId');
  const result = await forgetRepo(repoId);
  return result.ok ? { ok: true, recents: recents.list() } : { ok: false, message: result.message, recents: recents.list() };
});

// --- Settings → Databases: the read-only inventory (epic 37, DBTAB-001) ----------

// Never opens a database for writing, migrates it or creates a file (NFR-071).
function databaseInventoryContext() {
  return {
    userDataPath: app.getPath('userData'),
    recents: recents?.list() ?? [],
    isOpen: (repoId) => opener?.current()?.repoId === repoId,
    isRunning: (repoId) => Boolean(workerManager?.isRunning(repoId)),
  };
}

ipcMain.handle(IPC.DATABASES_LIST, async (_e, options) => {
  try {
    const withStats = options !== null && typeof options === 'object' && options.withStats === true;
    return { ok: true, ...(await listDatabases({ ...databaseInventoryContext(), withStats })) };
  } catch (err) {
    return { ok: false, message: `Could not list the databases: ${err?.message ?? err}` };
  }
});

ipcMain.handle(IPC.DATABASES_STATS, async (_e, repoId) => {
  try {
    return { ok: true, database: await databaseStats({ ...databaseInventoryContext(), repoId: requireString(repoId, 'repoId') }) };
  } catch (err) {
    return { ok: false, message: `Could not read the database: ${err?.message ?? err}` };
  }
});

// Settings → Databases row actions (epic 37 FR-205, NFR-071).
ipcMain.handle(IPC.DATABASES_DELETE_DATA, (_e, repoId) => deleteRepoData(requireString(repoId, 'repoId')));
ipcMain.handle(IPC.DATABASES_FORGET, (_e, repoId) => forgetRepo(requireString(repoId, 'repoId')));

// --- Indexing: run status, events, refresh -------------------------------------

// The open commit's last run, with run and stage times and durations (epic 32
// FR-188): mid-run that is the running row; at rest, the Analysis Pipeline
// screen's last run.
ipcMain.handle(IPC.RUN_STATUS, () => query((db, repo) => getRunStatus(db, null, { commitSha: repo.headSha })));

// The screens' origin notes (epic 32 PIPE-006): the open commit's run
// stage_switches, the origin commits' dates and, while Embed code was off,
// how many files the index covers for the ready embedding model.
ipcMain.handle(IPC.RUN_ORIGIN, () =>
  query((db, repo) => getRunOrigin(db, repo.headSha, { modelId: embeddingModelForRun()?.id ?? null })),
);

// The Indexing Rails note (epic 31 §6, RAILS-009): the open commit's Rails
// detection record (metric_rails_app), [] for a non-Rails repo.
ipcMain.handle(IPC.RUN_RAILS_APPS, () => query((db, repo) => getRailsApps(db, repo.headSha)) ?? []);

// The Pipeline partial-parse note (epic 53 D2, CCPP-002): how many of the open
// commit's C/C++ files were parsed partially because of macros.
ipcMain.handle(IPC.RUN_PARSE_SUMMARY, () => query((db, repo) => getParseSummary(db, repo.headSha)) ?? { partialCFamilyFiles: 0 });

ipcMain.handle(IPC.REPO_REFRESH, () => opener.refresh());

// Incremental re-analysis of the open repo at its current HEAD (epic 14 FR-090:
// ⌘R, the sidebar refresh, Analyse Branch). Progress arrives on RUN_EVENT like
// any run; refused while that repo is already being analysed.
ipcMain.handle(IPC.REPO_REANALYSE, () => {
  const repo = opener.current();
  if (repo && workerManager.isRunning(repo.repoId)) {
    return { ok: false, reason: 'busy', message: 'This repository is already being analysed.' };
  }
  return opener.reanalyse();
});

// --- Title bar / sidebar / status bar ------------------------------------------

ipcMain.handle(IPC.REPO_INFO, () => {
  const repo = opener.current();
  if (!repo) return null;
  const fromDb = query((db) => getRepoInfo(db, repo.headSha));
  return {
    ...repo,
    analysedAt: fromDb?.analysedAt ?? null,
    fileCount: fromDb?.fileCount ?? 0,
    lastRun: fromDb?.lastRun ?? null,
  };
});

// --- Size & Inventory, Files, palette search -----------------------------------

ipcMain.handle(IPC.INVENTORY, (_e, options) =>
  query((db, repo) =>
    getInventory(db, repo.headSha, {
      largestLimit: optionalLimit(options?.largestLimit),
      folderDepth: optionalLimit(options?.folderDepth),
      folderLimit: optionalLimit(options?.folderLimit),
    }),
  ),
);

ipcMain.handle(IPC.FILE_TREE, () => query((db, repo) => getFileTree(db, repo.headSha)));

ipcMain.handle(IPC.FILE_CONTENT, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileContent(db, repo.headSha, filePath));
});

ipcMain.handle(IPC.FILE_SEARCH, (_e, q, limit) => {
  if (typeof q !== 'string') throw new TypeError('query must be a string');
  return query((db, repo) => searchFilePaths(db, repo.headSha, q, { limit: optionalLimit(limit) })) ?? [];
});

// --- Complexity, file metrics, inventory symbol counts (epic 2) ----------------
// Thresholds and limits are validated inside the queries: bad values fall back
// to defaults rather than failing the screen.

ipcMain.handle(IPC.COMPLEXITY, (_e, options) =>
  query((db, repo) =>
    getComplexity(db, repo.headSha, {
      warn: optionalLimit(options?.warn),
      critical: optionalLimit(options?.critical),
      limit: optionalLimit(options?.limit),
      moduleLimit: optionalLimit(options?.moduleLimit),
      tailLimit: optionalLimit(options?.tailLimit),
    }),
  ),
);

ipcMain.handle(IPC.FILE_METRICS, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileMetrics(db, repo.headSha, filePath));
});

ipcMain.handle(IPC.INVENTORY_SYMBOLS, (_e, options) =>
  query((db, repo) => getInventorySymbols(db, repo.headSha, { largestLimit: optionalLimit(options?.largestLimit) })),
);

// --- Hotspots, file timeline, file history, history status (epic 3) ----------
// Scoped to the analysed commit. Without history they return nulls / empty
// lists (the screens show "History unavailable"); an unknown metric falls
// back to churn × complexity.

ipcMain.handle(IPC.HOTSPOTS, (_e, options) =>
  query((db, repo) =>
    getHotspots(db, repo.headSha, {
      metric: typeof options?.metric === 'string' ? options.metric : undefined,
      limit: optionalLimit(options?.limit),
      since: optionalNumber(options?.since), // the period select (epic 14 FR-092)
      includeTests: options?.includeTests === true, // "Include test files" (SCORE-006, FR-248)
    }),
  ),
);

ipcMain.handle(IPC.FILE_TIMELINE, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileTimeline(db, repo.headSha, filePath));
});

ipcMain.handle(IPC.FILE_HISTORY, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileHistory(db, repo.headSha, filePath));
});

ipcMain.handle(IPC.HISTORY_STATUS, () => query((db, repo) => getHistoryStatus(db, repo.headSha)));

// --- Commit History: stats, heatmap, insight cards, commit list, commit detail (epic 4) ---
// Read-only and scoped to the analysed commit; windows end at HEAD's commit
// time. tzOffsetMinutes (Date#getTimezoneOffset) sets local days and
// off-hours. Without history they return nulls / empty lists.

function optionalNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

ipcMain.handle(IPC.HISTORY_STATS, (_e, options) =>
  query((db, repo) => getCommitStats(db, repo.headSha, { tzOffsetMinutes: optionalNumber(options?.tzOffsetMinutes) })),
);

ipcMain.handle(IPC.HISTORY_HEATMAP, (_e, options) =>
  query((db, repo) => getCommitHeatmap(db, repo.headSha, { tzOffsetMinutes: optionalNumber(options?.tzOffsetMinutes) })),
);

ipcMain.handle(IPC.HISTORY_INSIGHTS, () => query((db, repo) => getCommitInsights(db, repo.headSha)));

ipcMain.handle(IPC.COMMIT_LIST, (_e, options) =>
  query((db, repo) =>
    getCommitList(db, repo.headSha, {
      offset: optionalNumber(options?.offset),
      limit: optionalNumber(options?.limit),
      firstParent: options?.firstParent === true,
      since: optionalNumber(options?.since), // the period select (epic 14 FR-092)
    }),
  ),
);

ipcMain.handle(IPC.COMMIT_DETAIL, (_e, sha) => {
  requireString(sha, 'sha');
  return query((db, repo) => getCommitDetail(db, repo.headSha, sha));
});

// --- Ownership: Hotspots inspector authors and the Files blame strip (epic 4) ---
// Read-only and scoped to the analysed commit. Without history or blame they
// return nulls / empty lists. The Ownership metric goes through IPC.HOTSPOTS.

ipcMain.handle(IPC.FILE_OWNERSHIP, (_e, filePath, options) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileOwnership(db, repo.headSha, filePath, { limit: optionalLimit(options?.limit) }));
});

ipcMain.handle(IPC.BLAME_STRIP, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getBlameStrip(db, repo.headSha, filePath));
});

// --- Overview: summary strip, health score, key risks, top hotspots (epic 5) ---
// Read-only over report_* for the analysed commit. Until the Load reporting
// stage has run they return nulls / empty lists.

// The overview also carries whether single-owner risks were counted, with the
// repo's current setting and the reason (OVHS-006).
ipcMain.handle(IPC.OVERVIEW, () =>
  query((db, repo) =>
    getReportOverview(db, repo.headSha, { ownershipRisksSetting: ownershipRisks?.get(repo.repoId) ?? 'auto' }),
  ),
);

ipcMain.handle(IPC.RISKS, (_e, options) =>
  query((db, repo) => getReportRisks(db, repo.headSha, { limit: optionalLimit(options?.limit) })),
);

ipcMain.handle(IPC.TOP_HOTSPOTS, (_e, options) =>
  query((db, repo) =>
    getTopHotspots(db, repo.headSha, {
      limit: optionalLimit(options?.limit),
      treemapLimit: optionalLimit(options?.treemapLimit),
    }),
  ),
);

// --- Module structure: graph, module inspector, file dependencies, co-change (epic 6) ---
// Read-only over metric_module* / metric_import_edge / metric_cochange for the
// analysed commit. Without data (no structure metrics, or no insight.db yet)
// they return the empty shapes rather than null or an error.

const headSha = () => opener?.current()?.headSha ?? null;

// options.includeTestOnly (default false) adds the test-only edges (epic 48 FR-237).
ipcMain.handle(IPC.MODULE_GRAPH, (_e, options) => {
  const includeTestOnly = options?.includeTestOnly === true;
  return query((db, repo) => getModuleGraph(db, repo.headSha, { includeTestOnly })) ?? emptyModuleGraph(headSha());
});

ipcMain.handle(IPC.MODULE_DETAIL, (_e, modulePath) => {
  requireString(modulePath, 'module path');
  return query((db, repo) => getModuleDetail(db, repo.headSha, modulePath)) ?? emptyModuleDetail(headSha(), modulePath);
});

ipcMain.handle(IPC.FILE_DEPENDENCIES, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileDependencies(db, repo.headSha, filePath)) ?? emptyFileDependencies(headSha(), filePath);
});

ipcMain.handle(IPC.COCHANGE, (_e, filePath, options) => {
  requireString(filePath, 'path');
  return (
    query((db, repo) => getCochangePartners(db, repo.headSha, filePath, { limit: optionalLimit(options?.limit) })) ??
    emptyCochange(headSha(), filePath)
  );
});

// --- Code Quality: stat strip and the five tabs (epic 7 FR-047) ----------------
// Read-only over the metric_* quality tables, raw_todo and blame for the
// analysed commit. Every finding has path, startLine and endLine. Null without
// a repo or insight.db; empty lists before Transform has run.

/** A smells filter: a non-empty string or a list of them; anything else is no filter. */
function optionalFilter(value) {
  if (typeof value === 'string' && value !== '') return value;
  if (Array.isArray(value)) {
    const list = value.filter((v) => typeof v === 'string' && v !== '');
    return list.length ? list : undefined;
  }
  return undefined;
}

ipcMain.handle(IPC.QUALITY_STATS, () => query((db, repo) => getQualityStats(db, repo.headSha)));

ipcMain.handle(IPC.QUALITY_DUPLICATION, (_e, options) =>
  query((db, repo) => getDuplication(db, repo.headSha, { limit: optionalLimit(options?.limit), minSimilarity: normalizeMinSimilarity(options?.minSimilarity) ?? undefined })),
);

// Bounded pair evidence from stored source at the analysed commit (DUPACC-005).
ipcMain.handle(IPC.QUALITY_DUPLICATION_EVIDENCE, (_e, request) => {
  const req = normalizeEvidenceRequest(request);
  return query((db, repo) => getDuplicationEvidence(db, repo.headSha, req));
});

ipcMain.handle(IPC.QUALITY_DEAD_CODE, (_e, options) =>
  query((db, repo) => getDeadCode(db, repo.headSha, { limit: optionalLimit(options?.limit) })),
);

ipcMain.handle(IPC.QUALITY_SMELLS, (_e, options) =>
  query((db, repo) =>
    getSmells(db, repo.headSha, {
      rule: optionalFilter(options?.rule),
      language: optionalFilter(options?.language),
      limit: optionalLimit(options?.limit),
    }),
  ),
);

ipcMain.handle(IPC.QUALITY_DOCS_TODOS, (_e, options) =>
  query((db, repo) => getDocsTodos(db, repo.headSha, { limit: optionalLimit(options?.limit) })),
);

ipcMain.handle(IPC.QUALITY_UNTESTED, (_e, options) =>
  query((db, repo) => getUntestedFiles(db, repo.headSha, { limit: optionalLimit(options?.limit) })),
);

// --- Dependencies: header counts, table, advisory details, Used In (epic 8 FR-053) ---
// Read-only over metric_dependency* / raw_advisory and raw_import for the
// analysed commit. Null without a repo or insight.db; empty before the
// dependency transform has run. An unknown filter falls back to 'all'.

function packageTarget(target, { withVersion }) {
  const t = { ecosystem: requireString(target?.ecosystem, 'ecosystem'), package: requireString(target?.package, 'package') };
  if (withVersion) t.version = requireString(target?.version, 'version');
  return t;
}

ipcMain.handle(IPC.DEPENDENCY_SUMMARY, () => query((db, repo) => getDependencySummary(db, repo.headSha)));

ipcMain.handle(IPC.DEPENDENCY_LIST, (_e, options) =>
  query((db, repo) =>
    getDependencies(db, repo.headSha, {
      filter: typeof options?.filter === 'string' ? options.filter : undefined,
      search: typeof options?.search === 'string' ? options.search : undefined,
      limit: optionalLimit(options?.limit),
    }),
  ),
);

ipcMain.handle(IPC.DEPENDENCY_ADVISORIES, (_e, target) => {
  const t = packageTarget(target, { withVersion: true });
  return query((db, repo) => getDependencyAdvisories(db, repo.headSha, t));
});

ipcMain.handle(IPC.DEPENDENCY_USED_IN, (_e, target) => {
  const t = packageTarget(target, { withVersion: false });
  return query((db, repo) => getDependencyUsage(db, repo.headSha, t));
});

// --- Secret findings: Secrets tab list and Files gutter lines (epic 9 FR-058, FR-059) ---
// Read-only over metric_secret_finding for the analysed commit; masked previews
// only (NFR-015). Null without a repo or insight.db; empty when the scan was
// off or found nothing.

ipcMain.handle(IPC.SECRET_LIST, (_e, options) =>
  query((db, repo) => getSecretFindings(db, repo.headSha, { limit: optionalLimit(options?.limit) })),
);

ipcMain.handle(IPC.SECRET_FILE_LINES, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileSecretLines(db, repo.headSha, filePath));
});

// Dismiss / restore a secret finding (QFP-007, epic 51 FR-255): user actions,
// written exactly as the anti-pattern dismissals (below) are, through a
// short-lived writable connection; only the user_ dismissal table is written.
ipcMain.handle(IPC.SECRET_DISMISS, (_e, args) => {
  requireString(args?.fingerprint, 'fingerprint');
  if (!DISMISSAL_REASONS.includes(args?.reason)) throw new TypeError(`reason must be one of ${DISMISSAL_REASONS.join(', ')}`);
  return withWritableInsightDb((db, repo) =>
    dismissSecretFinding(db, { commitSha: repo.headSha ?? null, fingerprint: args.fingerprint, reason: args.reason }),
  );
});

ipcMain.handle(IPC.SECRET_RESTORE, (_e, fingerprint) => {
  requireString(fingerprint, 'fingerprint');
  return withWritableInsightDb((db) => restoreSecretFinding(db, fingerprint));
});

// --- Security findings: Security screen and Files gutter (epic 29) -------------
// Read-only over metric_security_finding for the analysed commit. Null without
// a repo or insight.db; zero counts / empty lists before Transform has run.

/** A security filter value: a non-empty string or a list of them; anything else is dropped. */
function securityFilter(value) {
  if (typeof value === 'string') return value === '' ? undefined : value;
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v) => typeof v === 'string' && v !== '');
  return list.length > 0 ? list : undefined;
}

ipcMain.handle(IPC.SECURITY_STATS, () => query((db, repo) => getSecurityStats(db, repo.headSha)));

ipcMain.handle(IPC.SECURITY_FINDINGS, (_e, options) =>
  query((db, repo) =>
    getSecurityFindings(db, repo.headSha, {
      severity: securityFilter(options?.severity),
      confidence: securityFilter(options?.confidence),
      cwe: securityFilter(options?.cwe),
      language: securityFilter(options?.language),
      rule: securityFilter(options?.rule),
      suppressed: options?.suppressed === true || options?.suppressed === 'all' ? options.suppressed : false,
      limit: optionalLimit(options?.limit),
    }),
  ),
);

ipcMain.handle(IPC.SECURITY_FINDING, (_e, id) => {
  if (!Number.isInteger(id) || id < 1) throw new TypeError('id must be a positive integer');
  return query((db, repo) => getSecurityFinding(db, repo.headSha, id));
});

ipcMain.handle(IPC.SECURITY_FILE_LINES, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFileSecurityLines(db, repo.headSha, filePath));
});

// --- Anti-pattern findings: Code Quality Anti-patterns panel (epic 41 FR-210) ----
// Read-only over the analysed commit's anti-pattern findings; dismissals are
// applied by the queries (antipatternQueries.js) through the shared helper. Audit
// findings (unverified) are included while the developer setting "Show unverified
// anti-pattern findings" is on (XLAP-024, FR-213), or when a caller passes
// includeAudit: true (only `true` counts). Null without a repo or insight.db; zero
// counts / empty lists before Transform has run.
const auditSetting = (options) => includeAuditFor(settings?.getShowAuditFindings() === true, options);

ipcMain.handle(IPC.ANTIPATTERN_STATS, (_e, options) =>
  query((db, repo) => getAntipatternStats(db, repo.headSha, { includeAudit: auditSetting(options) })),
);

ipcMain.handle(IPC.ANTIPATTERN_FINDINGS, (_e, options) =>
  query((db, repo) =>
    getAntipatternFindings(db, repo.headSha, { includeAudit: auditSetting(options), limit: optionalLimit(options?.limit) }),
  ),
);

ipcMain.handle(IPC.ANTIPATTERN_GROUPS, (_e, options) =>
  query((db, repo) => getAntipatternGroups(db, repo.headSha, { includeAudit: auditSetting(options) })),
);

// Rule health (XLAP-024, FR-213): per rule × language across every analysed
// snapshot. Read-only; follows the developer setting like the queries above.
ipcMain.handle(IPC.ANTIPATTERN_RULE_HEALTH, () => query((db) => getAntipatternRuleHealth(db, { includeAudit: auditSetting() })));

// Dismiss / restore (XLAP-022, FR-211): user actions, so they get a short-lived
// writable connection to the per-repo insight.db in userData (the readonly
// session one must exist first: a writable open would create an empty
// insight.db). Only the user_ layer's dismissal table is written; never the analysed
// repository. The session connection sees the change on its next read.
function withWritableInsightDb(fn) {
  return query((_db, repo) => {
    const db = openInsightDb(repo.path);
    try {
      return fn(db, repo);
    } finally {
      db.close();
    }
  });
}

ipcMain.handle(IPC.ANTIPATTERN_DISMISS, (_e, args) => {
  requireString(args?.fingerprint, 'fingerprint');
  if (!DISMISSAL_REASONS.includes(args?.reason)) throw new TypeError(`reason must be one of ${DISMISSAL_REASONS.join(', ')}`);
  return withWritableInsightDb((db, repo) =>
    dismissFinding(db, { commitSha: repo.headSha ?? null, fingerprint: args.fingerprint, reason: args.reason }),
  );
});

ipcMain.handle(IPC.ANTIPATTERN_RESTORE, (_e, fingerprint) => {
  requireString(fingerprint, 'fingerprint');
  return withWritableInsightDb((db) => restoreFinding(db, fingerprint));
});

ipcMain.handle(IPC.ANTIPATTERN_DISMISSALS, () => query((db, repo) => listDismissedFindings(db, repo.headSha ?? null)));

// --- Flow reach: Flows panel, Hotspots column, entry points (epic 27 FR-167 to FR-169) ---
// Read-only over metric_entry_point* / metric_flow_* for the analysed commit.
// Null without a repo or insight.db; zero counts / empty lists before
// Transform has run.

ipcMain.handle(IPC.FLOW_REACH, (_e, filePath) => {
  requireString(filePath, 'path');
  return query((db, repo) => getFlowReach(db, repo.headSha, filePath));
});

ipcMain.handle(IPC.FLOW_REACH_LIST, () => query((db, repo) => listFlowReach(db, repo.headSha)));

// Only the verified claims of the commit's newest phone-home audit change a destination (EGRS-008): aiResolved.
const latestEgressAudit = (db, repo) => {
  try {
    return getLatestOkEgressAudit(db, repo.headSha);
  } catch {
    return null; // an older database without the audit table
  }
};
ipcMain.handle(IPC.EGRESS_STATS, () => query((db, repo) => getEgressStats(db, repo.headSha, egressAllowlist.get(repo.repoId), { lastAudit: egressAuditSummary(db, repo.headSha) })));
ipcMain.handle(IPC.EGRESS_DESTINATIONS, (_e, filters) => query((db, repo) => applyAuditToDestinations(getEgressDestinations(db, repo.headSha, egressAllowlist.get(repo.repoId), filters), latestEgressAudit(db, repo))));
ipcMain.handle(IPC.EGRESS_DESTINATION, (_e, key) => query((db, repo) => applyAuditToDestination(getEgressDestination(db, repo.headSha, key, egressAllowlist.get(repo.repoId)), latestEgressAudit(db, repo))));
ipcMain.handle(IPC.EGRESS_PACKAGES, () => query((db, repo) => getEgressPackages(db, repo.headSha)));
ipcMain.handle(IPC.EGRESS_DECLARED, () => query((db, repo) => getEgressDeclared(db, repo.headSha)));
ipcMain.handle(IPC.EGRESS_ALLOWLIST_GET, () => egressAllowlistHandlers.get());
ipcMain.handle(IPC.EGRESS_ALLOWLIST_ADD, (_e, entry) => egressAllowlistHandlers.add(entry));
ipcMain.handle(IPC.EGRESS_ALLOWLIST_REMOVE, (_e, entry) => egressAllowlistHandlers.remove(entry));
// The phone-home audit (EGRS-008): logic in src/main/ai/egress/egressAuditIpc.js.
const EGRESS_AUDIT_NOT_READY = { ok: false, code: 'not_ready', message: 'The AI services are not ready yet.' };
ipcMain.handle(IPC.EGRESS_AUDIT_PREFLIGHT, () => egressAuditHandlers?.preflight() ?? EGRESS_AUDIT_NOT_READY);
ipcMain.handle(IPC.EGRESS_AUDIT_START, (e, request) => egressAuditHandlers?.start(request, { sender: e.sender }) ?? EGRESS_AUDIT_NOT_READY);
ipcMain.handle(IPC.EGRESS_AUDIT_CANCEL, () => egressAuditHandlers?.cancel() ?? EGRESS_AUDIT_NOT_READY);
ipcMain.handle(IPC.EGRESS_AUDIT_STATUS, () => egressAuditHandlers?.status() ?? { ok: true, running: false, run: null });
ipcMain.handle(IPC.EGRESS_AUDIT_LATEST, () => egressAuditHandlers?.latest() ?? EGRESS_AUDIT_NOT_READY);
ipcMain.handle(IPC.FLOW_ENTRY_POINTS, () => query((db, repo) => getEntryPoints(db, repo.headSha)));

/**
 * Runs `fn(db, headSha)` for the open repo (no repoId, or its id: at its HEAD)
 * or for any recent repo (headSha null: its latest snapshot, read through a
 * short-lived readonly connection). Null when there is no data.
 */
function queryRepo(repoId, fn) {
  if (repoId !== undefined && repoId !== null) requireString(repoId, 'repoId');
  if (!repoId || opener.current()?.repoId === repoId) return query((db, repo) => fn(db, repo.headSha));
  const entry = recents.get(repoId);
  if (!entry) return null;
  let db = null;
  try {
    db = openInsightDb(entry.path, { readonly: true });
    return fn(db, null);
  } catch {
    return null; // never analysed, data removed, or unreadable: nothing to show
  } finally {
    if (db?.open) db.close();
  }
}

// Health score + tone for the sidebar pill (no repoId, or the open repo: its
// HEAD) and Welcome's recent rows (any recent repo: its latest snapshot).
// Null when there is no score.
ipcMain.handle(IPC.HEALTH_SCORE, (_e, repoId) => queryRepo(repoId, (db, sha) => getHealthScore(db, sha)));

// --- Trends versus the previous snapshot (epic 14 FR-089, FR-090) --------------
// Read-only over report_* and metric_function. Without a previous snapshot
// they answer hasTrend: false. CHANGE_SUMMARY serves Welcome's recent rows
// ("1 new critical") the same way HEALTH_SCORE does.

ipcMain.handle(IPC.TREND_HEALTH, () => query((db, repo) => getHealthTrend(db, repo.headSha)));

ipcMain.handle(IPC.TREND_RISKS, () => query((db, repo) => getRiskChanges(db, repo.headSha)));

ipcMain.handle(IPC.TREND_COMPLEXITY, (_e, options) =>
  query((db, repo) =>
    getComplexityDeltas(db, repo.headSha, { risingOnly: options?.risingOnly === true, limit: optionalLimit(options?.limit) }),
  ),
);

ipcMain.handle(IPC.CHANGE_SUMMARY, (_e, repoId) => queryRepo(repoId, (db, sha) => getChangeSummary(db, sha)));

// --- Computed diagrams: gallery list and one model (epic 17 FR-112, FR-118, FR-119) ---
// Read-only over raw_* / metric_* for the analysed commit; arguments are
// validated in src/main/diagrams/diagramIpc.js. Without a repo or database
// every type is unavailable with a reason.

// The list also carries the AI types (epic 18 AIDIAG-005) as aiGroups, each
// available or unavailable with a reason; before the AI services are up, all
// unavailable.
const diagramHandlers = createDiagramHandlers({ query, headSha, aiTypes: () => aiDiagramHandlers?.types() ?? unavailableAiTypes() });

ipcMain.handle(IPC.DIAGRAMS_LIST, () => diagramHandlers.list());

ipcMain.handle(IPC.DIAGRAMS_GET, (_e, type, scope, options) => diagramHandlers.get(type, scope, options));

// Exports (FR-117, CDIAG-011): the renderer builds .mmd / .puml / .svg / .png
// (rasterised there from the SVG); main shows the native save dialog, starting
// in Downloads at <repo>-<diagram>-<short sha>.<ext>, and writes the file.
// Copy Mermaid goes through Electron's clipboard. No network.
const diagramExports = createDiagramExportHandlers({
  showSaveDialog: (options, win) => (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options)),
  writeFile: (filePath, data) => fsp.writeFile(filePath, data),
  writeClipboard: (text) => clipboard.writeText(text),
  defaultDir: () => app.getPath('downloads'),
});

ipcMain.handle(IPC.DIAGRAMS_EXPORT, (e, request) => diagramExports.exportFile(request, BrowserWindow.fromWebContents(e.sender) ?? null));

ipcMain.handle(IPC.DIAGRAMS_COPY, (_e, text) => diagramExports.copy(text));

// --- AI-assisted diagrams (epic 18 AIDIAG-005) ------------------------------------
// Logic in src/main/ai/aiDiagramIpc.js, following the Ask pattern: generate
// passes the requesting window (e.sender), whose progress events arrive on
// DIAGRAMS_AI_EVENT, and only that window can cancel. Failures resolve to
// { ok: false, code, message }, never a rejected invoke.

ipcMain.handle(IPC.DIAGRAMS_GENERATE_AI, (e, kind, scope, options) => aiDiagramHandlers.generate(e.sender, kind, scope, options));
ipcMain.handle(IPC.DIAGRAMS_CANCEL_AI, (e, requestId) => aiDiagramHandlers.cancel(e.sender, requestId));
ipcMain.handle(IPC.DIAGRAMS_GET_AI, (_e, kind, scope, options) => aiDiagramHandlers.get(kind, scope, options));

// --- Settings: the Complexity thresholds preset (FR-014) ----------------------
// Persisted with electron-store so the choice survives a restart. The store
// rejects anything but '10/20' or '15/30'.

ipcMain.handle(IPC.SETTINGS_THRESHOLDS_GET, () => settings.getComplexityThresholds());

ipcMain.handle(IPC.SETTINGS_THRESHOLDS_SET, (_e, preset) => settings.setComplexityThresholds(preset));

// --- Settings: the open repo's analysis exclusions (epic 15 FR-093, FR-095) ---
// GET: saved patterns, the last completed run's applied list and excluded
// file count, and whether a re-analysis is pending (null with no repo open).
// SET validates through the exclusions store and only saves; re-analysis is
// the existing REPO_REFRESH, which rebuilds when the lists differ.

ipcMain.handle(IPC.SETTINGS_EXCLUSIONS_GET, () => exclusionsHandlers.get());

ipcMain.handle(IPC.SETTINGS_EXCLUSIONS_SET, (_e, patterns) => exclusionsHandlers.set(patterns));

// --- Settings: the open repo's single-owner risks (epic 5 FR-150, OVHS-006) ----
// 'auto' (default, nothing stored) | true | false, keyed by repoId. SET only
// saves; the value is read at each run start and sent to the worker.

ipcMain.handle(IPC.SETTINGS_OWNERSHIP_RISKS_GET, () => ownershipRisksHandlers.get());

ipcMain.handle(IPC.SETTINGS_OWNERSHIP_RISKS_SET, (_e, value) => ownershipRisksHandlers.set(value));

// --- Settings: AI tool access scopes (epic 36 TOOLS-002) -----------------------
// App-wide; saving applies to the next tool call (insightTools reads them each call).

ipcMain.handle(IPC.SETTINGS_TOOL_SCOPES_GET, () => toolAccessHandlers.getScopes());

ipcMain.handle(IPC.SETTINGS_TOOL_SCOPES_SET, (_e, patch) => toolAccessHandlers.setScopes(patch));

// --- Settings: AI tool access panel (epic 36 TOOLS-005, FR-201) ---------------
// The on/off switch and scopes (the insight-mcp server reads the same file on
// every request), the external agent setup for the open repo and the last 50
// MCP calls from userData/tool-calls.jsonl. Nothing here touches insight.db.

ipcMain.handle(IPC.TOOL_ACCESS_GET, () => toolAccessHandlers.get());

ipcMain.handle(IPC.TOOL_ACCESS_SET, (_e, patch) => toolAccessHandlers.set(patch));

ipcMain.handle(IPC.TOOL_ACCESS_SNIPPETS, () => toolAccessHandlers.snippets());

ipcMain.handle(IPC.TOOL_ACCESS_RECENT_CALLS, () => toolAccessHandlers.recentCalls());

ipcMain.handle(IPC.TOOL_ACCESS_TOOLS, () => toolAccessHandlers.tools());

// --- Settings: the open repo's pipeline stage switches (epic 32 FR-189, PIPE-003) ----
// { [switchId]: boolean }, keyed by repoId (every switch on when nothing is
// stored). SET only saves; the switches are read at each run start and sent
// to the worker as START_RUN.stages.

ipcMain.handle(IPC.SETTINGS_ANALYSIS_STAGES_GET, () => analysisStagesHandlers.get());

ipcMain.handle(IPC.SETTINGS_ANALYSIS_STAGES_SET, (_e, patch) => analysisStagesHandlers.set(patch));

// --- Settings: per-repo preferences (epic 33 §7, REPSET-001) -------------------
// Title bar colour and the Analysis options, keyed by repoId. A repo with
// nothing stored resolves to the new-repo defaults (the Settings values). SET
// is a partial patch validated as the Settings values are; it only saves.

ipcMain.handle(IPC.SETTINGS_REPO_PREFERENCES_GET, (_e, repoId) => repoPreferencesHandlers.get(repoId));

ipcMain.handle(IPC.SETTINGS_REPO_PREFERENCES_SET, (_e, repoId, patch) => repoPreferencesHandlers.set(repoId, patch));

ipcMain.handle(IPC.SETTINGS_REPO_PREFERENCES_CURRENT, () => repoPreferencesHandlers.current());

// --- Settings: the open repo's user entry points (epic 27 FR-167, FLOW-002) ----
// File paths or path#symbol, keyed by repoId. GET adds how the head commit's
// Transform resolved each one; SET only saves. The list is read at each run
// start and sent to the worker; changing it causes no rebuild.

ipcMain.handle(IPC.SETTINGS_ENTRY_POINTS_GET, () => entryPointsHandlers.get());

ipcMain.handle(IPC.SETTINGS_ENTRY_POINTS_SET, (_e, entries) => entryPointsHandlers.set(entries));

// --- Settings: the open repo's security suppression rules (epic 29 FR-177, SECF-008) --
// A rule id and an optional path glob, keyed by repoId in the exclusions
// file. ADD / REMOVE only save; the list is read at each run start and sent
// to the worker, where Transform marks matching findings suppressed (repo).
// Changing it causes no rebuild and re-matches no blob.

ipcMain.handle(IPC.SETTINGS_SECURITY_SUPPRESSIONS_LIST, () => securitySuppressionsHandlers.list());

ipcMain.handle(IPC.SETTINGS_SECURITY_SUPPRESSIONS_ADD, (_e, rule) => securitySuppressionsHandlers.add(rule));

ipcMain.handle(IPC.SETTINGS_SECURITY_SUPPRESSIONS_REMOVE, (_e, rule) => securitySuppressionsHandlers.remove(rule));

// --- Settings: the open repo's author aliases (epic 46 FR-228, AUTHID-009) -----
// Merges, splits and kind overrides by (name, email), keyed by repoId. SET only
// saves (never rebuilds); the list is read at each run start and sent to the
// worker, where Transform applies it. IDENTITIES is the Contributors section data.

ipcMain.handle(IPC.SETTINGS_AUTHOR_ALIASES_GET, () => authorAliasesHandlers.get());

ipcMain.handle(IPC.SETTINGS_AUTHOR_ALIASES_SET, (_e, aliases) => authorAliasesHandlers.set(aliases));

ipcMain.handle(IPC.SETTINGS_AUTHOR_IDENTITIES, () => authorAliasesHandlers.identities());

// --- Settings: the help panel's open state and width (epic 21 FR-144, HELP-006) --
// App-wide, persisted with electron-store; closed at 340 px by default. SET
// clamps the width to 280–560 px and rejects bad values (the renderer gets the
// thrown error and keeps its own state).

ipcMain.handle(IPC.SETTINGS_HELP_PANEL_GET, () => helpPanel?.get() ?? { ...HELP_PANEL_DEFAULTS });

// --- Prompts (epic 25 PROMPT-001, FR-159, FR-160) --------------------------------
// Every AI prompt from the registry, with the user's edits of its editable
// parts (app-wide, electron-store key promptOverrides). Main validates saves;
// saved edits apply to the next request of every flow (composePrompt reads
// them through setPromptOverrideSource).

const promptsNotReady = () => ({ ok: false, code: 'not_ready', message: 'Settings are not ready yet.' });

ipcMain.handle(IPC.PROMPTS_LIST, () => promptsHandlers?.list() ?? []);

ipcMain.handle(IPC.PROMPTS_GET, (_e, id) => promptsHandlers?.get(id) ?? null);

ipcMain.handle(IPC.PROMPTS_SAVE, (_e, payload) => promptsHandlers?.save(payload) ?? promptsNotReady());

ipcMain.handle(IPC.PROMPTS_RESET, (_e, id, part) => promptsHandlers?.reset(id, part) ?? promptsNotReady());

// External links (epic 28 MDPRV-002, FR-172): the Markdown preview opens
// http, https and mailto links in the system browser / mail client. The
// allow-list lives in src/main/shell/openExternalIpc.js; anything else is
// rejected with { ok: false, code, message } and shell.openExternal is not called.
const externalLinks = createOpenExternalHandler({ openExternal: (url) => shell.openExternal(url) });

ipcMain.handle(IPC.SHELL_OPEN_EXTERNAL, (_e, url) => externalLinks.openExternal(url));

ipcMain.handle(IPC.SETTINGS_HELP_PANEL_SET, (_e, patch) => {
  if (!helpPanel) throw new Error('Settings are not ready yet.');
  return helpPanel.set(patch);
});

// --- Settings: online dependency lookups (epic 8 FR-054) ------------------------
// App-wide, persisted with electron-store; on by default and when corrupt. The
// value is read at each run start and sent to the worker (see startRun below).

ipcMain.handle(IPC.SETTINGS_ONLINE_LOOKUPS_GET, () => settings.getOnlineDependencyLookups());

ipcMain.handle(IPC.SETTINGS_ONLINE_LOOKUPS_SET, (_e, enabled) => settings.setOnlineDependencyLookups(enabled));

// --- Settings: secret scan (epic 9 FR-060) --------------------------------------
// App-wide, persisted with electron-store; on by default and when corrupt. Read
// at each run start and sent to the worker alongside onlineLookups.

ipcMain.handle(IPC.SETTINGS_SECRET_SCAN_GET, () => settings.getSecretScan());

ipcMain.handle(IPC.SETTINGS_SECRET_SCAN_SET, (_e, enabled) => settings.setSecretScan(enabled));

// --- Settings: auto re-analyse on branch switch (epic 14 FR-091) ---------------
// App-wide, persisted with electron-store; off by default and when corrupt.
// Read by the focus check (headMonitor) each time HEAD is found to have moved.

ipcMain.handle(IPC.SETTINGS_AUTO_REANALYSE_GET, () => settings.getAutoReanalyseOnBranchSwitch());

ipcMain.handle(IPC.SETTINGS_AUTO_REANALYSE_SET, (_e, enabled) => settings.setAutoReanalyseOnBranchSwitch(enabled));

// --- Settings: show unverified anti-pattern findings (epic 41 FR-213, XLAP-024) ---
// Developer setting, app-wide, persisted with electron-store; off by default and
// when corrupt. Read by every anti-pattern finding query and Rule health.

ipcMain.handle(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_GET, () => settings.getShowAuditFindings());

ipcMain.handle(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_SET, (_e, enabled) => settings.setShowAuditFindings(enabled));

// --- Settings → Analysis: git history range (epic 14 FR-092) -------------------
// App-wide, persisted with electron-store; 'all' by default and when corrupt.
// Read at each run start and sent to the worker as historyMonths (see startRun).

ipcMain.handle(IPC.SETTINGS_HISTORY_RANGE_GET, () => settings.getHistoryRange());

ipcMain.handle(IPC.SETTINGS_HISTORY_RANGE_SET, (_e, range) => settings.setHistoryRange(range));

// --- Ask the Codebase: models, providers and Ask (epic 10 ASK-007) -------------
// Logic in src/main/ai/aiIpc.js. Streamed calls pass the requesting window's
// webContents (e.sender): its events go to that window only and stop when it
// closes. Models are downloaded by registry id only (NFR-027).

ipcMain.handle(IPC.MODELS_LIST, () => aiHandlers.listModels());
ipcMain.handle(IPC.MODEL_DOWNLOAD, (e, modelId) => aiHandlers.downloadModel(e.sender, modelId));
ipcMain.handle(IPC.MODEL_DOWNLOAD_CANCEL, (_e, modelId) => aiHandlers.cancelDownload(modelId));
ipcMain.handle(IPC.MODEL_DELETE, (_e, modelId) => aiHandlers.deleteModel(modelId));
ipcMain.handle(IPC.MODEL_SELECT, (_e, modelId) => aiHandlers.selectModel(modelId));

ipcMain.handle(IPC.PROVIDER_SETTINGS_GET, () => aiHandlers.getProviderSettings());
ipcMain.handle(IPC.PROVIDER_SETTINGS_SET, (_e, patch) => aiHandlers.setProviderSettings(patch));
ipcMain.handle(IPC.PROVIDER_TEST, (_e, candidate) => aiHandlers.testProvider(candidate));
ipcMain.handle(IPC.PROVIDER_RUNTIME_STATUS, () => aiHandlers.runtimeStatus());

// --- The local AI runtime on demand (epic 44 NPX-005) ---------------------------
// Logic in src/main/ai/llamaRuntimeIpc.js. node-llama-cpp is not a dependency
// of the published package; the user's npm installs it into <userData>/runtime
// only from LOCAL_RUNTIME_INSTALL. npm's output goes to the requesting window.
ipcMain.handle(IPC.LOCAL_RUNTIME_STATUS, () => llamaRuntimeHandlers.status());
ipcMain.handle(IPC.LOCAL_RUNTIME_INSTALL, (e) => llamaRuntimeHandlers.install(e.sender));
ipcMain.handle(IPC.LOCAL_RUNTIME_INSTALL_CANCEL, () => llamaRuntimeHandlers.cancel());

ipcMain.handle(IPC.ASK_START, (e, request) => aiHandlers.startAsk(e.sender, request));
ipcMain.handle(IPC.ASK_CANCEL, (e, requestId) => aiHandlers.cancelAsk(e.sender, requestId));
ipcMain.handle(IPC.ASK_HISTORY, (_e, options) => aiHandlers.askHistory(options));

// --- Semantic search: settings, mode availability and "Ask again with…" (epic 16 SEMRET-006)
// Logic in src/main/ai/aiIpc.js. The switch and the default retrieval mode are
// app-wide, persisted with electron-store; the switch is also read at each run
// start for the Embed code stage (see startRun below). Ask again streams to the
// requesting window like ASK_START.

ipcMain.handle(IPC.SETTINGS_SEMANTIC_SEARCH_GET, () => aiHandlers.semanticSearch());
ipcMain.handle(IPC.SETTINGS_SEMANTIC_SEARCH_SET, (_e, enabled) => aiHandlers.setSemanticSearch(enabled));
ipcMain.handle(IPC.SETTINGS_RETRIEVAL_MODE_GET, () => aiHandlers.defaultRetrievalMode());
ipcMain.handle(IPC.SETTINGS_RETRIEVAL_MODE_SET, (_e, mode) => aiHandlers.setDefaultRetrievalMode(mode));
ipcMain.handle(IPC.ASK_RETRIEVAL_MODES, () => aiHandlers.retrievalModes());
ipcMain.handle(IPC.ASK_AGAIN, (e, request) => aiHandlers.askAgain(e.sender, request));
// Investigate with tools (epic 36 TOOLS-008, FR-203): whether the active provider takes tool calls.
ipcMain.handle(IPC.ASK_INVESTIGATE_SUPPORT, () => aiHandlers.investigateSupport());

// --- Remote AI with the outbound guard (epic 11 GUARD-005) ----------------------
// Keys go in and never come back: key status is booleans only (NFR-020). The
// OpenRouter model list is fetched here with the stored key. Guard decisions go
// to the window whose Ask needs one (GUARD_DECISION_EVENT); its answer comes
// back on GUARD_DECISION_RESPOND from that window only. The privacy mode is
// pushed to every window when it changes (PRIVACY_MODE_EVENT).

ipcMain.handle(IPC.PROVIDER_KEY_STATUS, () => aiHandlers.keyStatus());
ipcMain.handle(IPC.PROVIDER_KEY_SET, (_e, provider, key) => aiHandlers.setApiKey(provider, key));
ipcMain.handle(IPC.PROVIDER_KEY_REMOVE, (_e, provider) => aiHandlers.removeApiKey(provider));
ipcMain.handle(IPC.PROVIDER_OPENROUTER_MODELS, () => aiHandlers.listOpenRouterModels());
ipcMain.handle(IPC.PRIVACY_MODE_GET, () => aiHandlers.privacyMode());

ipcMain.handle(IPC.GUARD_SETTINGS_GET, () => guardHandlers.getGuardSettings());
ipcMain.handle(IPC.GUARD_SETTINGS_SET, (_e, patch) => guardHandlers.setGuardSettings(patch));
ipcMain.handle(IPC.GUARD_DECISION_RESPOND, (e, requestId, choice) => guardHandlers.respondGuardDecision(e.sender, requestId, choice));
ipcMain.handle(IPC.GUARD_LOG_LIST, (_e, options) => guardHandlers.listGuardLog(options));
ipcMain.handle(IPC.GUARD_LOG_ENTRY, (_e, id) => guardHandlers.getGuardLogEntry(id));
ipcMain.handle(IPC.GUARD_LOG_FOR_ANSWER, (_e, answerId) => guardHandlers.guardLogIdForAnswer(answerId));

// --- In-app help: screen context (epic 21 HELP-007, NFR-042) -----------------------
// The renderer sends a plain { screen, selection, tab, filters } descriptor;
// main builds the screen's bounded summary from the query modules for the
// open repo's HEAD. Read-only; nothing goes to a provider here.

const helpHandlers = createHelpHandlers({
  query,
  thresholds: () => settings?.getComplexityThresholds(),
  // "Local LLM only" (epic 43 LOCLLM-003): its state goes into the Settings context; unknown before the AI services are up.
  localLlmOnly: () => aiHandlers?.getProviderSettings()?.localLlmOnly,
});
ipcMain.handle(IPC.HELP_CONTEXT, (_e, descriptor) => helpHandlers.context(descriptor));

// --- In-app help: the help chatbot (epic 21 HELP-008, FR-146, FR-147) ----------------
// Logic in src/main/ai/helpAskIpc.js (graph in src/main/ai/helpGraph.js). Events
// go to the requesting window only, on HELP_EVENT, and only that window can
// cancel. Before the AI services are up there is no provider.
ipcMain.handle(IPC.HELP_ASK, (e, request) =>
  helpAskHandlers ? helpAskHandlers.ask(e.sender, request) : { ok: false, code: 'no-provider', message: 'The AI services are not ready yet.' },
);
ipcMain.handle(IPC.HELP_CANCEL, (e, requestId) => helpAskHandlers?.cancel(e.sender, requestId) ?? false);

// --- Share Report: the report model and its per-repo settings (epic 22 SHARE-001) ---
// Read-only over the query modules for the open repo's HEAD (src/main/report/);
// metrics and file paths only, contributor names hidden unless includeNames
// (FR-152, NFR-044). The section choice and includeNames are stored per repo
// with electron-store. Before the store is open, the model is unavailable.

ipcMain.handle(IPC.REPORT_MODEL, (_e, options) => (reportHandlers ? reportHandlers.model(options) : emptyReportModel(headSha())));

const reportExports = createReportExportHandlers({
  buildModel: (options) => reportHandlers ? reportHandlers.model(options) : emptyReportModel(headSha()),
  showSaveDialog: (options, win) => win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options),
  writeFile: (filePath, data) => fsp.writeFile(filePath, data),
  printPdf: createReportPdfPrinter({ BrowserWindow, session: electronSession }),
  defaultDir: () => app.getPath('downloads'),
  appVersion: () => app.getVersion(),
});

ipcMain.handle(IPC.REPORT_EXPORT, (e, request) => reportExports.exportFile(request, BrowserWindow.fromWebContents(e.sender) ?? null));

ipcMain.handle(IPC.REPORT_SETTINGS_GET, () => reportHandlers?.getSettings() ?? null);

ipcMain.handle(IPC.REPORT_SETTINGS_SET, (_e, patch) => reportHandlers?.setSettings(patch) ?? { ok: false, message: 'Settings are not ready yet.' });

// README badges (epic 22 SHARE-005, FR-155): rendered locally as SVG from the
// open snapshot. The app never writes into the repo by itself (NFR-001): only
// "Save badges..." writes, to the folder the user picks in the dialog. Copy
// SVG / Copy Markdown go through Electron's clipboard. No network.
const reportBadges = createReportBadgeHandlers({
  query,
  currentRepo: () => opener?.current() ?? null,
  showOpenDialog: (options, win) => (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)),
  writeFile: (filePath, data) => fsp.writeFile(filePath, data),
  writeClipboard: (text) => clipboard.writeText(text),
  defaultDir: () => app.getPath('downloads'),
});

ipcMain.handle(IPC.REPORT_BADGES, (_e, options) => reportBadges.badges(options));

ipcMain.handle(IPC.REPORT_COPY, (_e, request) => reportBadges.copy(request));

ipcMain.handle(IPC.REPORT_SAVE_BADGES, (e, request) => reportBadges.saveBadges(request, BrowserWindow.fromWebContents(e.sender) ?? null));

// --- Share Report: the AI narrative (epic 22 SHARE-006, FR-154) -------------------
// Logic in src/main/ai/reportNarrativeIpc.js (graph in src/main/ai/reportNarrativeGraph.js).
// Written from the report model only, request kind 'summary' (remote through the
// guard), stored per commit and section set; the report model reuses it. Events go
// to the requesting window only, and only that window can cancel.
const NARRATIVE_NOT_READY = { ok: false, code: 'no-provider', message: 'The AI services are not ready yet.' };
ipcMain.handle(IPC.REPORT_NARRATIVE_GET, (_e, options) => reportNarrativeHandlers?.get(options) ?? NARRATIVE_NOT_READY);
ipcMain.handle(IPC.REPORT_NARRATIVE_GENERATE, (e, options) => reportNarrativeHandlers?.generate(e.sender, options) ?? NARRATIVE_NOT_READY);
ipcMain.handle(IPC.REPORT_NARRATIVE_CANCEL, (e, requestId) => reportNarrativeHandlers?.cancel(e.sender, requestId) ?? false);

// --- Local CLI providers and the local-LLM guard tier (epic 13 LCLI-005) ---------
// Logic in src/main/ai/cliIpc.js and src/main/ai/guard/guardIpc.js. A CLI is
// activated with PROVIDER_SETTINGS_SET above; the test run has guardrails on.
// Failures resolve to { ok: false, code, message }, never a rejected invoke.

ipcMain.handle(IPC.CLI_DETECT, (_e, options) => cliHandlers.detect(options));
ipcMain.handle(IPC.CLI_SETTINGS_GET, () => cliHandlers.getSettings());
ipcMain.handle(IPC.CLI_SELECT, (_e, id) => cliHandlers.selectCli(id));
ipcMain.handle(IPC.CLI_TEMPLATE_SET, (_e, request) => cliHandlers.setTemplate(request));
ipcMain.handle(IPC.CLI_TEMPLATE_RESET, (_e, request) => cliHandlers.resetTemplate(request));
ipcMain.handle(IPC.CLI_BYPASS_GET, () => cliHandlers.getBypass());
ipcMain.handle(IPC.CLI_BYPASS_SET, (_e, enabled) => cliHandlers.setBypass(enabled));
ipcMain.handle(IPC.CLI_TEST, (_e, id) => cliHandlers.testCli(id));
ipcMain.handle(IPC.LLM_GUARD_SETTINGS_GET, () => guardHandlers.getLlmGuardSettings());
ipcMain.handle(IPC.LLM_GUARD_SETTINGS_SET, (_e, patch) => guardHandlers.setLlmGuardSettings(patch));
ipcMain.handle(IPC.LLM_GUARD_LATENCY_GET, () => guardHandlers.getLlmGuardLatency());

// --- Code map runs (epic 26 CMAP-002) --------------------------------------------
// Logic in src/main/ai/codemap/codemapIpc.js. A supported local CLI (Claude
// Code or Gemini CLI) reads the open repo from its root with read-only tools,
// with the code map template for this run only. One run per repo; progress
// goes to every window on CODEMAP_EVENT and is kept in main for CODEMAP_STATUS.
// Failures resolve to { ok: false, code, message }, never a rejected invoke.
const CODEMAP_NOT_READY = { ok: false, code: 'not_ready', message: 'The AI services are not ready yet.' };
ipcMain.handle(IPC.CODEMAP_PREFLIGHT, () => codemapHandlers?.preflight() ?? CODEMAP_NOT_READY);
ipcMain.handle(IPC.CODEMAP_START, (_e, request) => codemapHandlers?.start(request) ?? CODEMAP_NOT_READY);
ipcMain.handle(IPC.CODEMAP_CANCEL, () => codemapHandlers?.cancel() ?? CODEMAP_NOT_READY);
ipcMain.handle(IPC.CODEMAP_STATUS, () => codemapHandlers?.status() ?? { ok: true, running: false, run: null });
// CMAP-003: the latest stored map (plus a newer failed run) and the stale modules against the analysed commit.
ipcMain.handle(IPC.CODEMAP_LATEST, () => codemapHandlers?.latest() ?? CODEMAP_NOT_READY);
ipcMain.handle(IPC.CODEMAP_STALE, () => codemapHandlers?.stale() ?? CODEMAP_NOT_READY);

// --- AI explanations and module summaries (epic 12 AIEXP-003) --------------------
// Logic in src/main/ai/explanationIpc.js. Generation passes the requesting
// window (e.sender): a guard confirmation goes to that window. Failures resolve
// to { ok: false, code, message }, never a rejected invoke. The "Module
// summaries (LLM)" switch is read at each run start (see startRun below).

ipcMain.handle(IPC.EXPLANATION_GET, (_e, request) => explanationHandlers.getExplanation(request));
ipcMain.handle(IPC.EXPLANATION_GENERATE, (e, request) => explanationHandlers.generateExplanation(e.sender, request));
ipcMain.handle(IPC.MODULE_SUMMARY_GET, (_e, modulePath) => explanationHandlers.getModuleSummary(modulePath));
ipcMain.handle(IPC.MODULE_SUMMARY_REGENERATE, (_e, modulePath) => explanationHandlers.regenerateModuleSummary(modulePath));
ipcMain.handle(IPC.MODULE_SUMMARY_ESTIMATE, () => explanationHandlers.moduleSummaryEstimate());
ipcMain.handle(IPC.SETTINGS_MODULE_SUMMARIES_GET, () => explanationHandlers.getModuleSummariesSetting());
ipcMain.handle(IPC.SETTINGS_MODULE_SUMMARIES_SET, (_e, enabled) => explanationHandlers.setModuleSummariesSetting(enabled));

/** Wires the epic 10 services: model store and downloader, provider settings, inference host, providers. */
async function createAiServices(userDataPath) {
  const modelsDir = path.join(userDataPath, 'models');
  const downloader = createModelDownloader({ modelsDir });
  const modelStore = await openModelStore({ modelsDir, downloader });
  const providerSettings = await openProviderSettingsStore();
  // node-llama-cpp (NPX-005): the app's own node_modules in a source build, else
  // <userData>/runtime once the user installs it. The host resolves it the same
  // way from the folder passed on its command line.
  const runtimeDir = runtimeDirFor(userDataPath);
  const resolveRuntime = () => resolveLlamaRuntime({ runtimeDir });
  const runtimeMissing = () => resolveRuntime().status === RUNTIME_STATUS.MISSING;
  inferenceClient = createInferenceClient({
    fork: () =>
      utilityProcess.fork(path.join(__dirname, '../inference/host.js'), [RUNTIME_DIR_ARG, runtimeDir], {
        serviceName: 'insight-inference',
      }),
    // embed(texts) uses the registry's embedding model once it is downloaded and verified (SEMRET-002).
    resolveEmbeddingModel: () => {
      const model = modelStore.getEmbeddingModel();
      if (!model || model.state !== MODEL_STATE.READY) return null;
      return { modelPath: model.path, dimensions: model.dimensions, options: { cpuOnly: providerSettings.getCpuOnly() } };
    },
  });
  // The pipeline's Embed code stage (SEMRET-004): its embed requests go to
  // the inference host, and each run is told which embedding model is ready.
  embedRequests = createEmbedRequestHandler({ embed: (texts) => inferenceClient.embed(texts) });
  embeddingModelForRun = () => {
    const model = modelStore.getEmbeddingModel();
    if (!model || model.state !== MODEL_STATE.READY || runtimeMissing()) return null;
    return { id: model.id, dimensions: model.dimensions };
  };
  const embedded = createEmbeddedProvider({
    client: inferenceClient,
    modelStore,
    modelsDir,
    getSettings: () => ({ cpuOnly: providerSettings.getCpuOnly() }),
    resolveRuntime,
  });
  const ollama = createOllamaProvider({ getConfig: () => providerSettings.getOllamaConfig() });
  // The only path to a remote provider (epic 11 GUARD-004, NFR-019). A
  // request that needs confirmation asks the window that started the Ask
  // through the decision broker (GUARD-005); a timeout or a closed window
  // cancels it.
  const keyStore = await openApiKeyStore();
  const guardSettings = await openGuardSettingsStore();
  // The optional local-LLM guard tier (epic 13 LCLI-004) checks outbound
  // payloads with the embedded model by default, or Ollama on this machine.
  const resolveLocalGuardProvider = createLocalGuardProviderResolver({ embedded, providerSettings });
  // In "Let the CLI read the repo directly" mode (LCLI-003) the CLI runs from the open repo's root.
  const guardedSend = createGuardedSend({
    providerSettings,
    keyStore,
    guardSettings,
    resolveLocalGuardProvider,
    getRepoPath: () => opener?.current()?.path ?? null,
  });
  guardDecisions = createGuardDecisionBroker();
  guardHandlers = createGuardHandlers({
    guardSettings,
    readDb: (fn) => query((db) => fn(db)),
    decisions: guardDecisions,
  });
  aiHandlers = createAiHandlers({
    modelStore,
    modelsDir,
    providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    keyStore,
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
    notifyPrivacyMode: (mode) => broadcast(IPC.PRIVACY_MODE_EVENT, mode),
    totalMemBytes: os.totalmem(),
    currentRepo: () => opener?.current() ?? null,
    // Ask writes its answers, so it gets its own short-lived writable
    // connection; the session's readonly one serves the history. A writable
    // open would create an empty insight.db, so the readonly one must exist.
    openAskDb: (repo) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      return openInsightDb(repo.path);
    },
    readHistory: (options) => query((db) => listAnswers(db, options)) ?? [],
    // Semantic search (SEMRET-006): the settings, the question embedding for
    // the semantic leg, the open snapshot's vectors and stored answers for
    // "Ask again with…", all on the session's readonly connection. Ask's gate
    // and default mode are the open repo's own values (epic 33 REPSET-002);
    // the settings are the new-repo defaults behind the Settings IPC.
    settings,
    repoPreferences: (repoId) => repoPreferences?.resolve(repoId) ?? null,
    embed: (texts) => inferenceClient.embed(texts),
    countVectors: (repo, modelId) => query((db) => countSnapshotVectors(db, { commitSha: repo.headSha, modelId })) ?? 0,
    readAnswer: (answerId) => query((db) => getAnswer(db, answerId)) ?? null,
    // Investigate with tools (epic 36 TOOLS-008): the registry scoped by
    // Settings > AI tool access (read on every call), run on the tools' own
    // read-only connection opened per call from the repo path, never the Ask's
    // writer. The steps and answer are stored by the graph on the Ask's db.
    investigateTools: (repo) =>
      insightTools
        ? {
            tools: insightTools,
            toolsCtx: { repoPath: repo.path, userDataPath, ownershipRisksSetting: ownershipRisks?.get(repo.repoId) ?? 'auto' },
          }
        : null,
    // Ask's destination-inventory context source (EGRS-009) applies the repo's expected services.
    egressAllowlist: (repoId) => egressAllowlist?.get(repoId) ?? [],
    // Provider readiness for the title bar (epic 21 HELP-010): a local CLI is ready once
    // detected, from the CLI handlers' cached detection (created below).
    detectCli: async (id) => {
      const detected = await cliHandlers?.detect();
      return detected?.ok === true && detected.clis.some((c) => c.id === id && c.installed === true);
    },
    // The embedded provider and semantic search report 'runtime_missing' without node-llama-cpp (NPX-005).
    resolveRuntime,
  });
  llamaRuntimeHandlers = createLlamaRuntimeHandlers({
    resolve: resolveRuntime,
    installer: createLlamaRuntimeInstaller({ runtimeDir }),
    onChange: () => void aiHandlers.refreshReadiness().catch(() => {}),
  });
  // The slow readiness refresh; provider changes and downloads refresh it at once.
  aiHandlers.startReadinessMonitor();
  // Settings → Local CLI (epic 13 LCLI-005). Probes never see our API keys;
  // activating a CLI (or switching the active one) goes through the existing
  // provider flow, so the badge and the privacy mode follow.
  cliHandlers = createCliHandlers({
    providerSettings,
    guardedSend,
    detectClis: () => detectClis({ keyStore }),
    setProviderSettings: (patch) => aiHandlers.setProviderSettings(patch),
    privacyMode: () => aiHandlers.privacyMode(),
    notifyPrivacyMode: (mode) => broadcast(IPC.PRIVACY_MODE_EVENT, mode),
  });
  // Code map runs (epic 26 CMAP-002). The run is logged on a short-lived
  // writable connection (the readonly session one must exist first); the
  // raw output is validated and stored in ai_code_map on that same kind of
  // connection (CMAP-003, the handlers' default validateOutput).
  codemapHandlers = createCodemapHandlers({
    currentRepo: () => opener?.current() ?? null,
    readDb: (fn) => query((db) => fn(db)),
    writeDb: (repo, fn) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      const db = openInsightDb(repo.path);
      try {
        return fn(db);
      } finally {
        db.close();
      }
    },
    detectClis: async () => {
      const detected = await cliHandlers?.detect();
      return detected?.ok === true ? detected.clis : [];
    },
    providerSettings,
    guardSettings,
    keyStore,
    getExclusions: (repoId) => exclusions?.get(repoId) ?? [],
    emit: (event) => broadcast(IPC.CODEMAP_EVENT, event),
  });
  // The phone-home audit (epic 35 EGRS-008): a CLI agent with the code map's
  // read-only template, or the LLM provider through the outbound guard
  // (request kind egress_audit). Stored by the AI layer on a writable
  // connection that stays open for the run.
  egressAuditHandlers = createEgressAuditHandlers({
    currentRepo: () => opener?.current() ?? null,
    readDb: (fn) => query((db) => fn(db)),
    withWriteDb: async (repo, fn) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      const db = openInsightDb(repo.path);
      try {
        return await fn(db);
      } finally {
        db.close();
      }
    },
    detectClis: async () => {
      const detected = await cliHandlers?.detect();
      return detected?.ok === true ? detected.clis : [];
    },
    providerSettings,
    guardSettings,
    keyStore,
    llmStatus: () => {
      const status = aiHandlers.providerStatus();
      if (!status?.ok) return status ?? { ok: false };
      if (status.remote) {
        const d = guardedSend.describe() ?? {};
        return { ok: true, remote: true, provider: d.provider, model: d.model, badge: d.badge };
      }
      const local = aiHandlers.resolveProvider({});
      const d = local?.ok ? local.provider.describe?.() ?? {} : {};
      return { ok: true, remote: d.remote === true, provider: d.provider, model: d.model, badge: d.badge };
    },
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
    getAllowlist: (repoId) => egressAllowlist?.get(repoId) ?? [],
    emit: (event) => broadcast(IPC.EGRESS_AUDIT_EVENT, event),
  });
  // Module summaries for the pipeline's AI enrichment stage (epic 12
  // AIEXP-002): worker requests arrive through the worker manager; the
  // provider (guarded when remote, request_kind 'summary') is chosen here in
  // main, so the worker never sees a key or a provider client. Writes use a
  // short-lived writable connection; for the open repo the database must
  // already exist (a writable open would create an empty one).
  moduleSummaries = createModuleSummaryService({
    openDb: (repoPath) => {
      const repo = opener?.current();
      if (repo && repo.path === repoPath && !workerManager.isRunning(repo.repoId) && !sessionDb()) {
        throw new Error('no analysis data yet');
      }
      return openInsightDb(repoPath);
    },
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    currentRepo: () => opener?.current() ?? null,
  });
  // Explanations and module summaries for the renderer (epic 12 AIEXP-003).
  // Explanations are stored when generated, so they get a short-lived writable
  // connection; the readonly session one must exist first (a writable open
  // would create an empty insight.db).
  explanationHandlers = createExplanationHandlers({
    currentRepo: () => opener?.current() ?? null,
    openDb: (repo) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      return openInsightDb(repo.path);
    },
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
    settings,
    // The module summary gate reads the open repo's own value (epic 33 REPSET-002).
    repoPreferences: (repoId) => repoPreferences?.resolve(repoId) ?? null,
    moduleSummaries,
  });
  // AI-assisted diagrams (epic 18 AIDIAG-005). Results are stored when
  // generated, so runs get a short-lived writable connection; the readonly
  // session one must exist first (a writable open would create an empty
  // insight.db). The provider (guarded when remote, request_kind 'diagram') is
  // resolved per run; guard confirmations go to the requesting window.
  aiDiagramHandlers = createAiDiagramHandlers({
    currentRepo: () => opener?.current() ?? null,
    openDb: (repo) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      return openInsightDb(repo.path);
    },
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    providerStatus: () => aiHandlers.providerStatus(),
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
  });
  // The help chatbot (epic 21 HELP-008). Nothing is stored: a remote request
  // only writes its outbound guard log row (request kind 'help'), on a short-lived
  // writable connection; the readonly session one must exist first. Local
  // providers open no database. The screen context is HELP-007's builder.
  helpAskHandlers = createHelpAskHandlers({
    currentRepo: () => opener?.current() ?? null,
    openDb: (repo) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      return openInsightDb(repo.path);
    },
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    providerStatus: () => aiHandlers.providerStatus(),
    screenContext: (descriptor) => helpHandlers.context(descriptor),
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
  });
  // The Share Report's AI narrative (epic 22 SHARE-006). Stored when generated, so
  // runs get a short-lived writable connection; the readonly session one must exist
  // first. The report model reads the stored narrative through forModel.
  reportNarrativeHandlers = createReportNarrativeHandlers({
    currentRepo: () => opener?.current() ?? null,
    openDb: (repo) => {
      if (!sessionDb()) throw new Error('no analysis data yet');
      return openInsightDb(repo.path);
    },
    buildModel: (options) => reportHandlers.model(options),
    resolveProvider: (opts) => aiHandlers.resolveProvider(opts),
    providerStatus: () => aiHandlers.providerStatus(),
    confirmSend: (request, context) => guardDecisions.confirm(request, context),
  });
}

// --- lifecycle -------------------------------------------------------------------

// Own taskbar identity on Windows, so the window isn't grouped under (and
// iconed as) the generic electron.exe when running unpackaged.
if (process.platform === 'win32') app.setAppUserModelId('com.ombuto.codebase-insight');

// Epic 26 CMAP-005 (FR-165, NFR-049): the Code Map Map frame's scheme. It must be
// registered before the app is ready (src/main/shell/codemapFrame.js).
registerCodemapFrameScheme(protocol);

// NPX-002: `ombuto-codebase-insight [path]`, `npm start -- <path>` or a
// packaged app with a path. One instance only: a second launch passes its
// resolved path to this one through the lock's additional data and quits.
const launchPath = parseLaunchPath(process.argv, { cwd: process.cwd(), defaultApp: process.defaultApp === true });
const hasInstanceLock = app.requestSingleInstanceLock({ repoPath: launchPath });
/** True once the window exists; a second launch before then only queues its path. */
let windowReady = false;
if (!hasInstanceLock) app.quit();
else {
  if (launchPath) launchOpens.request(launchPath);
  app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
    const folderPath = secondInstancePath({ argv, workingDirectory, additionalData, defaultApp: process.defaultApp === true });
    if (windowReady) {
      const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed()) ?? createWindow();
      revealWindow(win);
    }
    launchOpens.request(folderPath);
  });
}

app.whenReady().then(async () => {
  if (!hasInstanceLock) return;
  // The Map frame document of a stored map in the open repo, and the
  // session-level block: every request from a sub-frame is cancelled except
  // that document load.
  installCodemapFrame({ protocol, session: electronSession.defaultSession, readMap: (id) => query((db) => getCodeMapById(db, id)) });
  const userDataPath = app.getPath('userData');
  configureInsightDb({ userDataPath });
  recents = await openRecentsStore();
  settings = await openSettingsStore();
  // Per-repo preferences (epic 33): the Settings values are now the defaults
  // for new repositories. The one-time migration gives every recent repo the
  // current global values (NFR-064) before any repo can be opened.
  repoPreferences = await openRepoPreferencesStore({ defaults: () => newRepoDefaults(settings) });
  try {
    migrateRepoPreferences({ repoPreferences, recents });
  } catch (err) {
    console.error(`[insight] repo preferences migration failed: ${err?.message ?? err}`);
  }
  repoPreferencesHandlers = createRepoPreferencesHandlers({
    repoPreferences,
    currentRepo: () => opener?.current() ?? null,
  });
  exclusions = await openExclusionsStore();
  exclusionsHandlers = createExclusionsHandlers({
    exclusions,
    currentRepo: () => opener?.current() ?? null,
    readLastRun: () => query((db) => findLastCompletedRun(db)),
  });
  // Next to the exclusions: the same electron-store file, its own key (SECF-008).
  securitySuppressions = await openSecuritySuppressionsStore();
  securitySuppressionsHandlers = createSecuritySuppressionsHandlers({
    suppressions: securitySuppressions,
    currentRepo: () => opener?.current() ?? null,
  });
  ownershipRisks = await openOwnershipRisksStore();
  authorAliases = await openAuthorAliasesStore();
  authorAliasesHandlers = createAuthorAliasesHandlers({
    authorAliases,
    currentRepo: () => opener?.current() ?? null,
    readIdentities: () => query((db) => getAuthorIdentities(db)),
  });
  toolAccess = await openToolAccessStore();
  toolAccessHandlers = createToolAccessHandlers({
    toolAccess,
    currentRepo: () => opener?.current() ?? null,
    // The insight-mcp launch paths for the setup snippets (epic 36 §3.5).
    paths: () => ({
      platform: process.platform,
      electronPath: process.execPath,
      serverPath: path.join(__dirname, '../mcp/server.js'),
      userDataPath,
    }),
    userDataPath: () => userDataPath,
    listTools,
  });
  insightTools = createScopedTools({ scopes: () => toolAccess.enabledScopes() });
  analysisStages = await openAnalysisStagesStore();
  helpPanel = await openHelpPanelStore();
  const promptOverrides = await openPromptOverridesStore();
  setPromptOverrideSource(() => promptOverrides.getAll());
  promptsHandlers = createPromptsHandlers({ overrides: promptOverrides });
  reportSettings = await openReportSettingsStore();
  reportHandlers = createReportHandlers({
    query,
    currentRepo: () => opener?.current() ?? null,
    reportSettings,
    ownershipRisksSetting: (repoId) => ownershipRisks?.get(repoId) ?? 'auto',
    // The analysed repo's own "Scan for secrets" (epic 33 REPSET-002).
    secretScan: (repo) => repoPreferences.resolve(repo.repoId).secretScan !== false,
    // The AI narrative's stored text or state (SHARE-006), once the AI services are up.
    narrative: (db, repo, choice) => reportNarrativeHandlers?.forModel(db, repo, choice) ?? null,
  });
  egressAllowlist = await openEgressAllowlistStore();
  egressAllowlistHandlers = createEgressAllowlistHandlers({ allowlist: egressAllowlist, currentRepo: () => opener?.current() ?? null });
  entryPoints = await openEntryPointsStore();
  entryPointsHandlers = createEntryPointsHandlers({
    entryPoints,
    currentRepo: () => opener?.current() ?? null,
    readApplied: () => query((db, repo) => readAppliedUserEntryPoints(db, repo.headSha)),
  });
  ownershipRisksHandlers = createOwnershipRisksHandlers({
    ownershipRisks,
    currentRepo: () => opener?.current() ?? null,
  });
  analysisStagesHandlers = createAnalysisStagesHandlers({
    analysisStages,
    currentRepo: () => opener?.current() ?? null,
  });
  workerManager = createWorkerManager({
    fork: () =>
      utilityProcess.fork(path.join(__dirname, '../worker/pipeline.js'), [], {
        serviceName: 'insight-pipeline',
      }),
    userDataPath,
    onEvent: onWorkerEvent,
    // The AI enrichment stage's requests (AIEXP-002), answered by the module
    // summary service, and the Embed code stage's embed requests (SEMRET-004),
    // answered through the inference host, once the AI services are up.
    onAiRequest: (request, run) => {
      if (request?.kind === 'embed') {
        return embedRequests
          ? embedRequests.handleWorkerRequest(request)
          : Promise.resolve({ ok: false, error: 'The embedding service is not ready yet.' });
      }
      return moduleSummaries
        ? moduleSummaries.handleWorkerRequest(request, run)
        : Promise.resolve({ ok: false, error: 'The AI service is not ready yet.' });
    },
  });
  opener = createRepoOpener({
    recents,
    exclusions,
    userDataPath,
    // A repo opened for the first time copies the new-repo defaults before its
    // first START_RUN (epic 33 §10); a repo with values keeps them.
    seedPreferences: (repoId) => repoPreferences.seed(repoId),
    // Every run carries the analysed repo's own online dependency lookups
    // (FR-054), secret scan (FR-060), module summaries (FR-079), history
    // range (FR-092) and semantic search (FR-101), read at run time from
    // repoPreferences (epic 33 FR-192, REPSET-002; runFlagsFor), plus the
    // repo's single-owner risks (FR-150) and the embedding model that is
    // downloaded, if any (SEMRET-004).
    startRun: (msg) =>
      workerManager.startRun({
        ...msg,
        // The repo's single-owner risks setting (OVHS-006); the report stage resolves 'auto'.
        ownershipRisks: ownershipRisks.get(msg.repoId),
        // The repo's user entry points (FLOW-002); Transform applies them, no rebuild.
        userEntryPoints: entryPoints.get(msg.repoId),
        // The repo's security suppression rules (SECF-008); Transform applies them, no rebuild.
        securitySuppressions: securitySuppressions.get(msg.repoId),
        // The repo's author aliases (AUTHID-009); resolved to author ids for Transform, no rebuild.
        authorAliases: authorAliases.get(msg.repoId),
        // The repo's pipeline stage switches (epic 32 FR-189, PIPE-003), read
        // at run start. Every run goes through here: first analysis, refresh,
        // ⌘R re-analyse and the head-change monitor's automatic re-analysis.
        stages: analysisStages.get(msg.repoId),
        embeddingModel: embeddingModelForRun(),
        // onlineLookups, secretScan, moduleSummaries, historyMonths and semanticSearch.
        ...runFlagsFor(repoPreferences, msg.repoId),
      }),
    // Before an exclusions rebuild removes the data folder (Windows won't
    // delete an open database file). HEALTH_SCORE's handles are short-lived.
    // The worker holds the file during a run, so a rebuild waits for it.
    closeRepoHandles: (repoId) => {
      if (workerManager.isRunning(repoId)) throw new Error('this repository is being analysed. Wait for the run to finish, then try again.');
      if (session.repoId === repoId) closeSessionDb();
    },
  });
  guardedOpen = createGuardedOpen({ workerManager, open: (folderPath) => opener.open(folderPath) });
  // Every repo-data delete (Welcome's ✕, Settings → Databases) goes through
  // repoForget.js (epic 37 FR-205): the worker check, closing main's handles,
  // the confined folder delete and every per-repo store's remove(repoId).
  configureRepoForget({
    userDataPath,
    recents,
    stores: {
      exclusions,
      ownershipRisks,
      entryPoints,
      analysisStages,
      repoPreferences,
      egressAllowlist,
      securitySuppressions,
      reportSettings,
      authorAliases,
    },
    isRunning: (repoId) => workerManager.isRunning(repoId),
    session: { repoId: () => session.repoId, close: closeSessionDb },
    opener,
  });
  // On window focus, compare HEAD with the open commit (a pull or branch
  // switch outside the app) and tell every window; with "Auto re-analyse on
  // branch switch" on for the repo whose HEAD moved (its own value, epic 33
  // REPSET-002), a HEAD without a snapshot is analysed incrementally.
  headMonitor = createHeadChangeMonitor({
    opener,
    autoReanalyse: (repoId) => repoPreferences.resolve(repoId).autoReanalyseOnBranchSwitch === true,
    isRunning: (repoId) => workerManager.isRunning(repoId),
    emit: (event) => broadcast(IPC.HEAD_CHANGED_EVENT, event),
  });
  app.on('browser-window-focus', () => {
    headMonitor.check().catch((err) => console.error(`[insight] HEAD check failed: ${err?.message ?? err}`));
  });
  await createAiServices(userDataPath);

  createWindow();
  windowReady = true;
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  guardDecisions?.dispose();
  aiHandlers?.dispose();
  aiDiagramHandlers?.dispose();
  helpAskHandlers?.dispose();
  reportNarrativeHandlers?.dispose();
  codemapHandlers?.dispose();
  egressAuditHandlers?.dispose();
  llamaRuntimeHandlers?.cancel(); // a running npm install of the local AI runtime stops with the app
  inferenceClient?.dispose();
  closeSessionDb();
  workerManager?.dispose();
});
