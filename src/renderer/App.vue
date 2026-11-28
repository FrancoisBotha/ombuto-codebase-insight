<script setup>
// App shell (prototype root, lines 26–1781): title bar, sidebar, active screen,
// status bar, command palette and toast, plus the global keyboard shortcuts.
// The status bar reads the open repo and run from repoStore (epic 1 UI notes §6);
// the prototype's indexing ticker is gone, real worker events drive progress.
import { computed, onMounted, onBeforeUnmount } from 'vue';
import { useAppStore } from './stores/appStore.js';
import { useInsightStore } from './stores/insightStore.js';
import { useRepoStore } from './stores/repoStore.js';
import { useHelpStore } from './stores/helpStore.js';
import { isHelpShortcut } from './lib/helpPanelModel.js';
import { OPEN_HELP_EVENT, OPEN_ASSUMPTIONS_EVENT } from './lib/helpEvents.js';
import { formatRelative } from './lib/indexingModel.js';
import { NAV } from './lib/constants.js';
import { palItems } from './lib/palette.js';
import { navShortcut, isTypingTarget, isMacPlatform, navigate, createNavDispatcher } from './lib/navControls.js';
import { EXPLAIN_REQUEST, isExplainShortcut } from './lib/explainModel.js';
import { loadThresholds } from './data/insightData.js';
import TitleBar from './components/shell/TitleBar.vue';
import AppSidebar from './components/shell/AppSidebar.vue';
import CommandPalette from './components/shell/CommandPalette.vue';
import GuardDecisionDialog from './components/shell/GuardDecisionDialog.vue';
import OmStatusBar from './components/ds/OmStatusBar.vue';
import HelpPanel from './components/help/HelpPanel.vue';
import WelcomeView from './views/WelcomeView.vue';
import IndexingView from './views/IndexingView.vue';
import OverviewView from './views/OverviewView.vue';
import InventoryView from './views/InventoryView.vue';
import ArchitectureView from './views/ArchitectureView.vue';
import ComplexityView from './views/ComplexityView.vue';
import QualityView from './views/QualityView.vue';
import DepsView from './views/DepsView.vue';
import SecurityView from './views/SecurityView.vue';
import ExternalCallsView from './views/ExternalCallsView.vue';
import HotspotsView from './views/HotspotsView.vue';
import HistoryView from './views/HistoryView.vue';
import AskView from './views/AskView.vue';
import DiagramsView from './views/DiagramsView.vue';
import CodeMapView from './views/CodeMapView.vue';
import FileView from './views/FileView.vue';
import ReportView from './views/ReportView.vue';
import SettingsView from './views/SettingsView.vue';
import RepoSettingsView from './views/RepoSettingsView.vue';

const appStore = useAppStore();
const store = useInsightStore();
const repoStore = useRepoStore();
const help = useHelpStore();
const S = store.state;
// MetricTip "More in help" (epic 21 FR-148) opens the help panel at the metric.
const onOpenHelp = (e) => help.openAt(e?.detail?.metricId);
// XLAP-029: Code Quality, Overview and the score bars open Assumptions & scoring.
const onOpenAssumptions = (e) => help.openAssumptions(e?.detail?.anchor ?? null);

const VIEWS = {
  welcome: WelcomeView, indexing: IndexingView, overview: OverviewView, inventory: InventoryView,
  architecture: ArchitectureView, complexity: ComplexityView, quality: QualityView, deps: DepsView, security: SecurityView, external: ExternalCallsView,
  hotspots: HotspotsView, history: HistoryView, ask: AskView, diagrams: DiagramsView, codemap: CodeMapView,
  file: FileView, report: ReportView, settings: SettingsView, 'repo-settings': RepoSettingsView,
};
const view = computed(() => VIEWS[store.scr] || WelcomeView);
// Keyed by repo as well as screen, so switching repos on the same screen
// remounts it and it reloads the new repo's data (OPINV-009). Back / Forward
// bump navKey so the view remounts with the restored location state, even on
// the same screen (epic 23 NAV-001).
const viewKey = computed(() => (repoStore.repo?.repoId || '') + ':' + store.scr + ':' + store.navKey);
const hasRepo = computed(() => store.scr !== 'welcome');

const sb = computed(() => {
  const scr = store.scr;
  const repo = repoStore.repo;
  const info = repoStore.info;
  if (scr === 'welcome' || !repo) return { path: 'No repository open', branch: '', project: '' };
  // Epic 32 FR-188: the pipeline screen at rest is not "Analysing…"; only a run in flight is.
  const analysing = repoStore.inFlight;
  return {
    path: repo.path,
    branch: repo.branch || (repo.headSha || '').slice(0, 7),
    project: analysing
      ? 'Analysing… ' + Math.round(repoStore.progress * 100) + '%'
      : (info?.fileCount ?? 0).toLocaleString() + ' files · analysed ' + formatRelative(info?.analysedAt ?? repo.lastAnalysedAt),
  };
});
const build = computed(() => 'Codebase Insight ' + (appStore.version || ''));

function onKey(e) {
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (mod && k === 'k') { e.preventDefault(); store.setState((s) => ({ pal: !s.pal, q: '', pi: 0 })); return; }
  // FR-144: F1 and Ctrl/Cmd+/ toggle the help panel on every screen, Welcome included.
  if (isHelpShortcut(e)) { e.preventDefault(); help.toggle(); return; }
  // Epic 23 FR-156: Alt+Left / Alt+Right (Cmd+[ / Cmd+] on macOS).
  const navDir = navShortcut(e, isMacPlatform());
  if (S.pal) {
    // Back closes the palette instead of navigating, as Esc does (also from its own search input).
    if (navDir === 'back') { e.preventDefault(); store.setState({ pal: false }); return; }
    const items = palItems(store).filter((i) => !i.header);
    if (e.key === 'Escape') store.setState({ pal: false });
    else if (e.key === 'ArrowDown') { e.preventDefault(); store.setState((s) => ({ pi: Math.min(items.length - 1, s.pi + 1) })); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); store.setState((s) => ({ pi: Math.max(0, s.pi - 1) })); }
    else if (e.key === 'Enter') { const it = items[S.pi]; it && it.run(); }
    return;
  }
  // Ignored while typing in a text input or textarea (Alt+arrows move the caret there).
  // Back closes the export menu first (navControls.navigate).
  if (navDir) {
    if (!isTypingTarget(e.target)) { e.preventDefault(); navigate(store, navDir); }
    return;
  }
  if (e.key === 'Escape' && S.exportOpen) store.setState({ exportOpen: false });
  if (e.key === 'Escape' && S.mdlg) { store.setState({ mdlg: false }); return; }
  if (mod && /^[1-9]$/.test(e.key) && store.scr !== 'welcome') { e.preventDefault(); store.go(NAV[+e.key - 1].id); }
  // FR-066: ⌘J opens Ask, pre-filled for the file open on Files or selected on Hotspots.
  if (mod && k === 'j' && store.scr !== 'welcome') {
    e.preventDefault();
    store.askAbout(store.scr === 'file' ? S.fsel : store.scr === 'hotspots' ? S.sel : null);
    return;
  }
  // FR-076: ⌘E / Ctrl+E explains the selected hotspot. On Hotspots the screen
  // handles the key itself; elsewhere it opens Hotspots with the request.
  if (isExplainShortcut(e) && store.scr !== 'welcome' && store.scr !== 'hotspots') {
    e.preventDefault();
    store.go('hotspots', { explain: EXPLAIN_REQUEST });
    return;
  }
  if (mod && e.key === ',') { e.preventDefault(); store.go('settings'); }
  if (mod && k === 'b') { e.preventDefault(); store.setState((s) => ({ collapsed: !s.collapsed })); }
  if (mod && k === 'o') { e.preventDefault(); repoStore.openDialog(); }
  // FR-090: ⌘R / Ctrl+R re-analyses incrementally; progress shows on Indexing and the sidebar footer.
  if (mod && k === 'r') { e.preventDefault(); repoStore.reanalyse(); }
}

// Epic 23 FR-156: mouse buttons 4/5 (DOM buttons 3/4). On Windows the same
// press also arrives from main as an app-command; the dispatcher pairs the two
// so one press navigates once.
const navDispatch = createNavDispatcher((dir) => navigate(store, dir));
const MOUSE_NAV = { 3: 'back', 4: 'forward' };
function onMouseUp(e) {
  const dir = MOUSE_NAV[e.button];
  if (!dir) return;
  e.preventDefault();
  navDispatch.fromMouse(dir);
}
let offNavCommand = null;

onMounted(() => {
  appStore.loadAppInfo();
  repoStore.start();
  // FR-014: the Complexity thresholds persisted in main colour Complexity and Files.
  loadThresholds().then((th) => {
    if (S.cxTh === undefined && (th === '10/20' || th === '15/30')) store.setState({ cxTh: th });
  });
  // FR-144: the help panel's open state and width are restored from app settings.
  help.load();
  window.addEventListener('keydown', onKey);
  window.addEventListener(OPEN_HELP_EVENT, onOpenHelp);
  window.addEventListener(OPEN_ASSUMPTIONS_EVENT, onOpenAssumptions);
  window.addEventListener('mouseup', onMouseUp);
  offNavCommand = window.insight?.nav?.onCommand?.((dir) => {
    if (dir === 'back' || dir === 'forward') navDispatch.fromAppCommand(dir);
  }) || null;
});
onBeforeUnmount(() => {
  repoStore.stop();
  window.removeEventListener('keydown', onKey);
  window.removeEventListener(OPEN_HELP_EVENT, onOpenHelp);
  window.removeEventListener(OPEN_ASSUMPTIONS_EVENT, onOpenAssumptions);
  window.removeEventListener('mouseup', onMouseUp);
  offNavCommand?.();
  offNavCommand = null;
});
</script>

<template>
  <div id="om-root" class="om-root" :data-theme="store.theme" style="width:100%;height:100vh;min-height:760px;display:flex;flex-direction:column;background:var(--om-bg);color:var(--om-text);overflow:hidden;position:relative">
    <TitleBar />
    <div style="flex:1;display:flex;min-height:0">
      <AppSidebar v-if="hasRepo" />
      <div data-screen-content style="flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;background:var(--om-bg)">
        <component :is="view" :key="viewKey" />
      </div>
      <!-- The help panel (epic 21 FR-144): a flex sibling, so it pushes the screen; no space when closed. -->
      <HelpPanel v-if="help.open" />
    </div>
    <div data-theme="dark">
      <OmStatusBar :path="sb.path" :branch="sb.branch" :project="sb.project" :build="build" />
    </div>
    <CommandPalette />
    <!-- The outbound guard's warn / approve dialog (epic 11 GUARD-007): any screen, whenever main asks. -->
    <GuardDecisionDialog />
    <div v-if="S.toast" style="position:absolute;right:20px;bottom:40px;z-index:1300;display:flex;align-items:center;gap:8px;padding:9px 14px;border-radius:6px;background:var(--om-dialog);border:1px solid var(--om-border);box-shadow:0 4px 20px rgba(0,0,0,.5);font-size:.78rem;color:var(--om-text-strong)"><span class="mdi mdi-check-circle" style="color:var(--om-mint)"></span>{{ S.toast }}<button v-if="S.toastAction" data-toast-action @click="S.toastAction.run()" style="margin-left:6px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.78rem;font-weight:600;color:var(--om-mint);cursor:pointer">{{ S.toastAction.label }}</button></div>
  </div>
</template>
