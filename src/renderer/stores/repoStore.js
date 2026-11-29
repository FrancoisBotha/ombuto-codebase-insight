// The open repository and its pipeline run, as seen by the renderer (epic 1
// FR-001..FR-004, FR-006, UI notes §6). Every fact comes through the data seam
// (src/renderer/data/insightData.js → window.insight); this store only keeps
// the latest answer and folds worker events into the run model
// (src/renderer/lib/indexingModel.js). Welcome, Indexing, the title bar, the
// sidebar and the status bar all read from here, including the health score
// for the sidebar pill and Welcome's recent rows (epic 5 FR-032), plus each
// recent's change status (epic 14 FR-090) and the incremental re-analysis
// behind ⌘R and the sidebar refresh.
import { defineStore } from 'pinia';
import { ref, computed, nextTick, watch } from 'vue';
import { WORKER_MSG } from '../../shared/ipcChannels.js';
import { useInsightStore } from './insightStore.js';
import { useQualityStore } from './qualityStore.js';
import {
  checkGit, listRecents, removeRecent, openRepoDialog, openRepoPath, openDroppedFolder,
  refreshRepo, reanalyseRepo, getRepoInfo, getRunStatus, onRunEvent, getHealthScore, getChangeSummary,
  onHeadChanged, getRepoPreferences, saveRepoPreferences, takeLaunchOpen, onLaunchOpen,
} from '../data/insightData.js';
import { emptyRun, runFromStatus, applyRunEvent, overallProgress, canExplore, readyItems, withStatusTimes } from '../lib/indexingModel.js';
import { historyIssue } from '../lib/historyModel.js';

// UI state in insightStore that points into the open repo's data (selected
// file, explorer folders and filter, palette file hits, Complexity selection,
// Size & Inventory language, Code Map node and flow, Architecture's test-only toggle, Hotspots' include-test-files
// toggle). Cleared when
// another repo opens so nothing from the previous repo survives a switch (OPINV-009).
export const REPO_KEYED_STATE = ['fsel', 'topen', 'tq', 'palFiles', 'cxSel', 'cxF', 'unitLang', 'cmNode', 'cmFlow', 'testOnly', 'hsTests'];

export const useRepoStore = defineStore('repo', () => {
  const insight = useInsightStore();

  /** RepoSummary of the open repo (path, repoId, name, headSha, branch, …) or null. */
  const repo = ref(null);
  /** REPO_INFO answer: analysedAt, fileCount, lastRun (plus the summary) or null. */
  const info = ref(null);
  /** The run model for the Indexing screen. */
  const run = ref(emptyRun());
  /** GIT_CHECK answer, null until checked. */
  const git = ref(null);
  /** Recent repositories, most recently opened first. */
  const recents = ref([]);
  /** Message from the last failed open/remove, shown on Welcome. */
  const openError = ref(null);
  /** True while an open/refresh call is in flight. */
  const busy = ref(false);
  /** HealthScore of the open repo (score, tone, label, …) or null without a snapshot. */
  const score = ref(null);
  /** repoId → HealthScore|null for the recents (Welcome chips). */
  const recentScores = ref({});
  /** repoId → ChangeSummary|null for the recents (Welcome "1 new critical", epic 14 FR-090). */
  const recentChanges = ref({});
  /**
   * repoId → title bar colour (a swatch hex) or null for the recents: the
   * switcher and Welcome dots (epic 33 FR-191, REPSET-004).
   */
  const recentColors = ref({});
  /**
   * True from opening a repo without a snapshot until its first run completes
   * (epic 32 FR-188): only that run lands on Overview; a re-run leaves the
   * user where they are.
   */
  const firstAnalysis = ref(false);
  /**
   * True from a stage switch change on the Analysis Pipeline screen until the
   * next run starts (epic 32 §3, PIPE-005): "Applies from the next run".
   */
  const stagesPending = ref(false);
  const markStagesPending = () => { stagesPending.value = true; };
  /** True from asking for a run until its RUN_STARTED (or end) arrives. */
  const starting = ref(false);

  const gitMissing = computed(() => git.value !== null && !git.value.available);
  const canOpen = computed(() => !gitMissing.value && !busy.value);
  const progress = computed(() => overallProgress(run.value));
  const exploring = computed(() => canExplore(run.value));
  const ready = computed(() => readyItems(run.value));
  const indexing = computed(() => run.value.status === 'running');
  /** A run is in flight, or was asked for and has not started yet (sidebar badge, Analysis Pipeline). */
  const inFlight = computed(() => indexing.value || starting.value);

  let unsubscribe = null;

  function handleEvent(event) {
    if (!event || typeof event.type !== 'string') return;
    if (repo.value && event.repoId && event.repoId !== repo.value.repoId) return;
    run.value = applyRunEvent(run.value, event);
    if (event.type === WORKER_MSG.RUN_STARTED || event.type === WORKER_MSG.RUN_COMPLETED || event.type === WORKER_MSG.RUN_FAILED) {
      starting.value = false;
    }
    // The changed switches apply from this run on (PIPE-005).
    if (event.type === WORKER_MSG.RUN_STARTED) stagesPending.value = false;
    if (event.type === WORKER_MSG.RUN_COMPLETED) {
      loadInfo();
      loadScore();
      loadRecents();
      // A repo's first analysis lands on Overview (epic 5 FR-032), unless git
      // history could not be read: Indexing then keeps its explanation up
      // until the user picks "Continue Without History" (epic 3 FR-023).
      // A re-run leaves the user where they are (epic 32 FR-188).
      const first = firstAnalysis.value;
      firstAnalysis.value = false;
      if (first && insight.scr === 'indexing' && !historyIssue(run.value)) insight.go('overview');
    } else if (event.type === WORKER_MSG.RUN_FAILED) {
      loadInfo();
    }
  }

  /**
   * Epic 14 FR-091: HEAD moved outside the app (pull, branch switch) and main
   * already moved the open repo to it. Follow it so every screen queries the
   * new commit; without a snapshot Overview shows "This branch hasn't been
   * analysed". With the auto setting on, main started a run and its events
   * arrive on onRunEvent.
   */
  function handleHeadChanged(event) {
    if (!event?.changed || !repo.value || event.repoId !== repo.value.repoId) return;
    repo.value = {
      ...repo.value,
      headSha: event.headSha,
      branch: event.branch ?? null,
      ...(event.committedAt !== undefined ? { committedAt: event.committedAt } : {}),
    };
    if (event.started) {
      run.value = emptyRun();
      starting.value = true;
    }
    loadInfo();
    loadScore();
  }

  let unsubscribeHead = null;
  let unsubscribeLaunch = null;

  /** Subscribe to worker, HEAD-change and launch-open events (once, from the app shell). */
  function start() {
    if (unsubscribe) return;
    unsubscribe = onRunEvent(handleEvent);
    unsubscribeHead = onHeadChanged(handleHeadChanged);
    // NPX-002: a repository path from the command line, now (first launch)
    // or later (a second launch handed over by the single-instance lock).
    unsubscribeLaunch = onLaunchOpen(openLaunchPath);
    openLaunchPath();
  }

  function stop() {
    if (unsubscribe) unsubscribe();
    if (unsubscribeHead) unsubscribeHead();
    if (unsubscribeLaunch) unsubscribeLaunch();
    unsubscribe = null;
    unsubscribeHead = null;
    unsubscribeLaunch = null;
  }

  async function loadInfo() {
    if (!repo.value) {
      info.value = null;
      return null;
    }
    info.value = await getRepoInfo();
    return info.value;
  }

  /** The open repo's health score (sidebar pill); null without a repo or snapshot. */
  async function loadScore() {
    const repoId = repo.value?.repoId ?? null;
    if (!repoId) {
      score.value = null;
      return null;
    }
    const s = await getHealthScore();
    // A switch while the query was in flight: the answer is for the old repo.
    if (repo.value?.repoId === repoId) score.value = s;
    return s;
  }

  async function loadRecents() {
    recents.value = (await listRecents()) || [];
    loadRecentScores(recents.value);
    loadRecentChanges(recents.value);
    loadRecentColors(recents.value);
    return recents.value;
  }

  /** Each recent's title bar colour (switcher and Welcome dots); null without one. */
  async function loadRecentColors(list) {
    const entries = await Promise.all(list.map(async (e) => [e.repoId, (await getRepoPreferences(e.repoId))?.titleBarColor ?? null]));
    recentColors.value = Object.fromEntries(entries);
    return recentColors.value;
  }

  // --- Title bar colour (epic 33 FR-191, REPSET-004) ---------------------------
  // insightStore's tbColor is derived from the open repo's saved titleBarColor:
  // set on open, on a switch (and so after a restart, which opens the repo
  // again) and on a Repository Settings pick; null gives the default title bar.

  function applyTitleBarColor(color) {
    insight.setState({ tbColor: typeof color === 'string' && color ? color : null });
  }

  /** Reads the open repo's titleBarColor and applies it to the title bar. */
  async function loadTitleBarColor() {
    const repoId = repo.value?.repoId ?? null;
    if (!repoId) {
      applyTitleBarColor(null);
      return null;
    }
    const prefs = await getRepoPreferences(repoId);
    // A switch while the query was in flight: the answer is for the old repo.
    if ((repo.value?.repoId ?? null) !== repoId) return null;
    const color = prefs?.titleBarColor ?? null;
    applyTitleBarColor(color);
    return color;
  }

  /**
   * Repository Settings → Appearance: saves `color` (a swatch hex, or null for
   * none) as the open repo's titleBarColor and tints the title bar at once.
   * Resolves to the IPC result; a refusal leaves the title bar unchanged.
   */
  async function setTitleBarColor(color) {
    const repoId = repo.value?.repoId ?? null;
    if (!repoId) return { ok: false, message: 'No repository is open.' };
    const value = color ?? null;
    const result = await saveRepoPreferences(repoId, { titleBarColor: value });
    if (!result?.ok) return result;
    const saved = result.preferences?.titleBarColor !== undefined ? result.preferences.titleBarColor : value;
    recentColors.value = { ...recentColors.value, [repoId]: saved ?? null };
    if ((repo.value?.repoId ?? null) === repoId) applyTitleBarColor(saved);
    return result;
  }

  /** Each recent's latest health score (Welcome chips); null without a snapshot. */
  async function loadRecentScores(list) {
    const entries = await Promise.all(list.map(async (e) => [e.repoId, await getHealthScore(e.repoId)]));
    recentScores.value = Object.fromEntries(entries);
    return recentScores.value;
  }

  /** What changed at each recent's last analysis (Welcome rows); null without a snapshot. */
  async function loadRecentChanges(list) {
    const entries = await Promise.all(list.map(async (e) => [e.repoId, await getChangeSummary(e.repoId)]));
    recentChanges.value = Object.fromEntries(entries);
    return recentChanges.value;
  }

  /** Welcome screen data: git availability and the recents list. */
  async function loadWelcome() {
    const [g] = await Promise.all([checkGit(), loadRecents()]);
    git.value = g;
    return g;
  }

  /**
   * Seeds the run model from pipeline:status (the open commit's last run) when
   * the Analysis Pipeline screen mounts: without a run in memory (app restart,
   * mid-run navigation) or at rest, so the stage table shows the last run with
   * its durations (epic 32 FR-188). Never starts a run. A run in flight in
   * memory is kept, and an event that arrived meanwhile wins. The same run
   * already in memory keeps its log and gains the stored times.
   */
  async function ensureRun() {
    const before = run.value;
    if (before.runId !== null && before.status === 'running') return before;
    const status = await getRunStatus();
    if (run.value !== before || !status) return run.value;
    if (before.runId !== null && status.runId === before.runId && before.stages.length) run.value = withStatusTimes(before, status);
    else run.value = runFromStatus(status);
    return run.value;
  }

  /**
   * Applies an OpenResult: records the repo, resets the run model and
   * navigates (ready → Overview, epic 5 FR-032; indexing → Indexing). Errors other
   * than a cancelled dialog are kept in `openError` (Welcome) or toasted.
   */
  async function setOpened(result) {
    if (!result || !result.ok) {
      if (result?.reason !== 'cancelled') {
        const message = result?.message || 'Could not open the repository.';
        if (insight.scr === 'welcome') openError.value = message;
        else insight.toast(message);
      }
      return result;
    }
    openError.value = null;
    if (repo.value?.repoId !== result.repo?.repoId) {
      // Switching repos: drop everything that described the previous one.
      info.value = null;
      score.value = null;
      insight.setState(Object.fromEntries(REPO_KEYED_STATE.map((k) => [k, undefined])));
      // Kept Code Quality results (CQPERF-003) belong to the previous repo.
      useQualityStore().clear();
      stagesPending.value = false;
    }
    repo.value = result.repo;
    run.value = result.status === 'ready' ? runFromStatus(result.run) : emptyRun();
    firstAnalysis.value = result.status !== 'ready';
    starting.value = result.status !== 'ready';
    await Promise.all([loadInfo(), loadScore(), loadTitleBarColor()]);
    // Epic 23 FR-157: history covers the open repo only; Back never crosses repos.
    insight.clearHistory();
    insight.go(result.status === 'ready' ? 'overview' : 'indexing');
    // The open moved this repo to the top of recents (sidebar switcher order).
    loadRecents();
    return result;
  }

  async function guardedOpen(call) {
    if (!canOpen.value) return null;
    busy.value = true;
    try {
      return await setOpened(await call());
    } finally {
      busy.value = false;
    }
  }

  /** FR-001: Open Folder… button and ⌘O. */
  const openDialog = () => guardedOpen(openRepoDialog);
  /** FR-003: a recent row. */
  const openPath = (folderPath) => guardedOpen(() => openRepoPath(folderPath));
  /** FR-001: a folder dropped on the Welcome drop zone. */
  const openDropped = (file) => guardedOpen(() => openDroppedFolder(file));

  /**
   * NPX-002 (epic 44 §3.2): main opens the command-line path waiting there
   * through openRepo, as Open Folder does, and this applies its OpenResult
   * (a not-a-repository refusal shows on Welcome like any failed open). No
   * path waiting → nothing changes. While another open or run request is in
   * flight the path stays in main and is taken when that one ends.
   */
  let launchWaiting = false;
  async function openLaunchPath() {
    if (!canOpen.value) {
      launchWaiting = true;
      return null;
    }
    launchWaiting = false;
    busy.value = true;
    try {
      const result = await takeLaunchOpen();
      return result ? await setOpened(result) : null;
    } finally {
      busy.value = false;
    }
  }
  watch(canOpen, (open) => {
    if (open && launchWaiting && unsubscribeLaunch) openLaunchPath();
  });

  /** Starts a run with `call` and shows its progress on Indexing (which lands on Overview when it ends). */
  async function startRun(call) {
    if (!repo.value || busy.value) return null;
    busy.value = true;
    try {
      const result = await call();
      if (!result?.ok) {
        insight.toast(result?.message || 'Could not re-analyse the repository.');
        return result;
      }
      repo.value = result.repo;
      run.value = emptyRun();
      starting.value = true;
      insight.go('indexing');
      await loadInfo();
      return result;
    } finally {
      busy.value = false;
    }
  }

  /** Full re-run of the open repo (Analyse buttons, Repository Settings, the exclusion toast). */
  const refresh = () => startRun(refreshRepo);

  /**
   * ⌘R, the sidebar refresh (epic 14 FR-090) and Analyse Branch (epic 14
   * FR-091): incremental re-analysis of the open repo at its current HEAD.
   * Main refuses mid-run ('busy'); the refusal is toasted.
   */
  async function reanalyse() {
    if (!repo.value || busy.value) return null;
    busy.value = true;
    try {
      const result = await reanalyseRepo();
      if (!result?.ok) {
        insight.toast(result?.message || 'Could not analyse this branch.');
        return result;
      }
      if (result.repo) repo.value = result.repo;
      run.value = emptyRun();
      starting.value = true;
      insight.go('indexing');
      await loadInfo();
      return result;
    } finally {
      busy.value = false;
    }
  }

  function closeRemovedRepo(repoId) {
    if (repo.value?.repoId !== repoId) return;
    repo.value = null;
    info.value = null;
    score.value = null;
    run.value = emptyRun();
    firstAnalysis.value = false;
    starting.value = false;
    stagesPending.value = false;
    insight.setState(Object.fromEntries(REPO_KEYED_STATE.map((k) => [k, undefined])));
    useQualityStore().clear();
    // Epic 33 FR-191: no repo open, so the default title bar.
    applyTitleBarColor(null);
    // Epic 23 FR-157: the open repo closed, so its history goes with it.
    insight.clearHistory();
    insight.go('welcome');
  }

  /** Shared confirmed deletion. The one-argument form retains the legacy recents API. */
  async function remove(repoId, action) {
    if (repo.value?.repoId === repoId && inFlight.value) {
      return { ok: false, message: 'Wait for the analysis to finish' };
    }
    if (busy.value) return { ok: false, message: 'Wait for the current operation to finish.' };
    busy.value = true;
    openError.value = null;
    try {
      let result;
      if (action === 'delete' || action === 'forget') {
        const method = action === 'delete' ? 'deleteData' : 'forget';
        if (typeof window.insight?.databases?.[method] !== 'function') throw new Error('The application bridge is not available in this window.');
        closeRemovedRepo(repoId);
        // Let the shell unmount repo views and render Welcome before main deletes.
        await nextTick();
        result = await window.insight.databases[method](repoId);
      } else {
        result = await removeRecent(repoId);
      }
      if (!result?.ok) throw new Error(result?.message || 'Could not delete the repository data.');
      closeRemovedRepo(repoId);
      if (action) await loadRecents();
      else if (Array.isArray(result.recents)) recents.value = result.recents;
      else recents.value = recents.value.filter((r) => r.repoId !== repoId);
      return result;
    } catch (err) {
      openError.value = err?.message || 'Could not delete the repository data.';
      return { ok: false, message: openError.value };
    } finally {
      busy.value = false;
    }
  }

  return {
    repo, info, run, git, recents, openError, busy, score, recentScores, recentChanges, recentColors,
    firstAnalysis, starting, stagesPending, markStagesPending,
    gitMissing, canOpen, progress, exploring, ready, indexing, inFlight,
    start, stop, loadWelcome, loadInfo, loadScore, loadRecents, loadTitleBarColor, setTitleBarColor, ensureRun, setOpened,
    openDialog, openPath, openDropped, refresh, reanalyse, remove,
  };
});
