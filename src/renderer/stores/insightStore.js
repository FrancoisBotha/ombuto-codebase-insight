// UI state for the whole app. Mirrors the prototype's single component state
// (docs/References/Ombuto Codebase Insight prototype) so that deep links between
// screens behave exactly as designed. See docs/Architecture/prototype-port.md.
import { defineStore } from 'pinia';
import { reactive, computed, ref } from 'vue';
import { fileQuestion } from '../lib/askModel.js';
import { cardKey as diagramKey } from '../lib/diagramGalleryModel.js';
import { pickLocation, sameEntry, HISTORY_LIMIT } from './navHistory.js';
import { languageForPath } from '../../shared/files/languageByExtension.js';

export { LOCATION_KEYS, TRANSIENT_KEYS, HISTORY_LIMIT } from './navHistory.js';

// The prototype's initial state, verbatim.
const INITIAL = {
  screen: null, theme: null, collapsed: false, pal: false, q: '', pi: 0,
  metric: 'cxc', sel: 'src/billing/invoice.ts', explain: 'idle',
  arch: 'module', node: 'billing', c4sel: null, cycles: true, clusters: true, hideShared: false, zoom: 0.8,
  diagram: 'erd', dtab: 'canvas', exportOpen: false, toast: null,
  cite: 1, extra: [], askInput: '', asking: false, ftab: 'metrics',
  sortKey: 'vulns', sortDir: -1, depFilter: 'all', depQ: '', badgeStyle: 'flat', copied: null,
  llm: 'local', t: 34, skipLlm: false,
  sections: { summary: true, health: true, hotspots: true, risks: true, deps: true, ai: true },
  // The prototype's `ignored` sample globs are gone: Repository Settings →
  // Ignored Paths reads the open repo's real exclusions (epic 15 FR-096, §14).
};

// Keys the prototype sets later without declaring them up front. Declared here
// (as undefined, matching the prototype's `S.x || default` reads) so Vue tracks them.
const LATE_KEYS = [
  'cli', 'cxF', 'cxSel', 'cxTh', 'fsel', 'gMain', 'gsel', 'mdlg', 'mfilter', 'mq', 'msort',
  'orCleared', 'orDefault', 'orInput', 'orModels', 'orVals', 'ptab', 'qtab', 'tbColor', 'tg',
  'topen', 'tq', 'unitLang', 'stab',
  // `tbColor` (above) is no longer a free choice: epic 33 FR-191 (REPSET-004)
  // derives it from the open repo's saved titleBarColor (repoStore sets it on
  // open, switch and a Repository Settings pick); null is the default title bar.
  // Not from the prototype: the palette's Files group, filled from files:search (FR-008).
  'palFiles',
  // Not from the prototype: the function lines Files scrolls to and highlights (FR-017).
  'fhl',
  // Not from the prototype: the toast's optional action button (epic 15 FR-097).
  'toastAction',
  // Not from the prototype: the Dependencies screen tab, 'packages' or 'secrets' (epic 9 FR-058).
  'depTab',
  // Not from the prototype: the active local AI provider, 'embedded' or
  // 'ollama', read from main (epic 10 FR-067). `llm: 'local'` means one of them.
  'localProvider',
  // Not from the prototype: a question for Ask pre-filled and scoped to one
  // file, { question, path, key } (epic 10 FR-066); Ask consumes and clears it.
  'askPrefill',
  // Not from the prototype: a computed diagram opened from another screen,
  // { type, scope, options, key } (epic 17 entry points, CDIAG-010); and the
  // commit the git graph opened in Commit History, kept selected there even
  // when it is not on the list's first page.
  'dgOpen', 'gfocus',
  // Not from the prototype: the Hotspots Top Files sort ('metric' or 'flow')
  // and its "Chokepoints only" filter (epic 27 FR-170).
  'hsSort', 'hsChoke',
  // Not from the prototype: the Files code pane view of a Markdown file,
  // 'formatted' or 'raw' (epic 28 FR-172). Unset means Formatted. Session
  // only: the last choice carries to the next Markdown file opened.
  'fview',
  // Not from the prototype: the Security screen's filters { severity, confidence,
  // cwe, language, rule, suppressed } and the open finding id (epic 29 FR-176).
  'secF', 'secSel',
  // Not from the prototype: the External Service Calls screen's selected
  // destination key, its tab and its filters { capability, runsWhen, flagged }
  // (epic 35 FR-197, EGRS-005).
  'egSel', 'egTab', 'egF',
  // Not from the prototype: Architecture's "Show test-only dependencies"
  // toggle (epic 48 FR-237). Unset means off; kept while the repo stays open
  // (repoStore clears it on a switch).
  'testOnly',
  // Not from the prototype: the Hotspots screen's "Include test files" toggle
  // (epic 50 FR-248, SCORE-007). Unset means off; kept while the repo stays
  // open (repoStore clears it on a switch).
  'hsTests',
];

// The prototype's dev-only "Tweaks" props. In dev builds they can be set with
// URL query params, e.g. ?startScreen=overview&viewState=error&theme=light.
function readTweaks() {
  const props = { theme: 'dark', viewState: 'loaded', startScreen: 'welcome' };
  if (import.meta.env?.DEV && typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search);
    for (const k of Object.keys(props)) if (q.get(k)) props[k] = q.get(k);
  }
  return props;
}

export const useInsightStore = defineStore('insight', () => {
  const state = reactive({ ...structuredClone(INITIAL), ...Object.fromEntries(LATE_KEYS.map((k) => [k, undefined])) });
  const props = reactive(readTweaks());
  const timers = {};
  const navigationGuards = new Set();
  function addNavigationGuard(guard) {
    navigationGuards.add(guard);
    return () => navigationGuards.delete(guard);
  }
  function mayNavigate(patch, force = false) {
    const leaving = force || ('screen' in patch && patch.screen !== scr.value)
      || ('stab' in patch && patch.stab !== state.stab);
    return !leaving || [...navigationGuards].every(guard => guard());
  }

  /** Current screen id (prototype: scr()). */
  const scr = computed(() => state.screen || props.startScreen || 'welcome');
  /** Active theme (prototype: S.theme || props.theme || 'dark'). */
  const theme = computed(() => state.theme || props.theme || 'dark');
  /** Overview view state tweak (prototype: props.viewState || 'loaded'). */
  const viewState = computed(() => props.viewState || 'loaded');

  /** Prototype setState: accepts a patch object or a function of state. */
  function setState(patch) {
    const p = typeof patch === 'function' ? patch(state) : patch;
    if (p && !mayNavigate(p)) return false;
    if (p) Object.assign(state, p);
    return true;
  }

  // Navigation history (epic 23 FR-156, FR-157): entries of { screen, loc }
  // where loc is the screen's location state (navHistory.js LOCATION_KEYS).
  // Session only, for the open repo only.
  const history = reactive({ entries: [entryFor(scr.value)], index: 0 });
  /** Bumped on every Back / Forward so App.vue's viewKey remounts the view with the restored state. */
  const navKey = ref(0);

  function entryFor(screen) {
    return { screen, loc: pickLocation(screen, state) };
  }

  /** Save the location state of the screen being left into its entry. */
  function saveCurrent() {
    const cur = history.entries[history.index];
    if (cur && cur.screen === scr.value) cur.loc = pickLocation(cur.screen, state);
    return cur;
  }

  /** Forget every entry (a repo opened or closed). The next go() starts the list. */
  function clearHistory() {
    history.entries = [];
    history.index = -1;
  }

  const canBack = computed(() => history.index > 0);
  const canForward = computed(() => history.index >= 0 && history.index < history.entries.length - 1);
  /** Screen id Back would go to, or null. */
  const backScreen = computed(() => (canBack.value ? history.entries[history.index - 1].screen : null));
  /** Screen id Forward would go to, or null. */
  const forwardScreen = computed(() => (canForward.value ? history.entries[history.index + 1].screen : null));

  /** Prototype go(): navigate, closing the palette and export menu. Records a history entry. */
  function go(id, extra) {
    const cur = saveCurrent();
    if (!setState({ screen: id, pal: false, exportOpen: false, ...(extra || {}) })) return;
    const next = entryFor(scr.value);
    // Going to Welcome leaves the repo: Back never crosses into it again.
    if (id === 'welcome') {
      history.entries = [next];
      history.index = 0;
      return;
    }
    // The exact location we are already on: no new entry.
    if (sameEntry(cur, next)) {
      cur.loc = next.loc;
      return;
    }
    // A new navigation after Back drops the forward entries.
    const entries = history.entries.slice(0, history.index + 1);
    entries.push(next);
    while (entries.length > HISTORY_LIMIT) entries.shift();
    history.entries = entries;
    history.index = entries.length - 1;
  }

  /** Restore entry `i`: its screen and location state, without adding an entry. */
  function restore(i) {
    if (i < 0 || i >= history.entries.length || i === history.index) return;
    if (!mayNavigate({}, true)) return;
    saveCurrent();
    history.index = i;
    const e = history.entries[i];
    // One-shot keys are never replayed: a prefilled Ask question is dropped.
    Object.assign(state, { screen: e.screen, pal: false, exportOpen: false, askPrefill: null, ...pickLocation(e.screen, e.loc) });
    navKey.value++;
  }

  /** Go back one entry (FR-156). */
  function back() {
    if (canBack.value) restore(history.index - 1);
  }

  /** Go forward one entry (FR-156). */
  function forward() {
    if (canForward.value) restore(history.index + 1);
  }

  /**
   * Epic 33 FR-190 (REPSET-003): go to the Repository Settings screen for the
   * open repo, a normal navigation-history location (go() closes the palette
   * and export menu). Not available on Welcome (no repo open).
   */
  function openRepoSettings() {
    if (scr.value === 'welcome') return;
    go('repo-settings');
  }

  /**
   * FR-017: open Files on `path`, scrolled to and highlighting lines
   * startLine..endLine (a function's range). Shared by the Complexity table
   * and detail, Inventory's Largest Functions and the Files Metrics tab.
   * Without a start line it just opens the file. Each call gets a fresh key
   * so re-opening the same lines scrolls again. Opening a Markdown file at
   * lines shows it Raw (epic 28 FR-172), so the highlight, finding panel and
   * scroll target apply; other files leave the Markdown choice alone.
   */
  let fhlSeq = 0;
  function openFileAt(path, startLine, endLine) {
    const a = Math.floor(Number(startLine));
    const b = Math.floor(Number(endLine));
    const fhl = Number.isFinite(a) && a >= 1
      ? { path, startLine: a, endLine: Number.isFinite(b) && b >= a ? b : a, key: ++fhlSeq }
      : null;
    const raw = fhl && languageForPath(path) === 'markdown' ? { fview: 'raw' } : {};
    go('file', { fsel: path, sel: path, ftab: 'metrics', fhl, ...raw });
  }

  /**
   * FR-066: open Ask with a question pre-filled and scoped to `path` (Files →
   * Ask About File, Hotspots → Ask, ⌘J on a file). Without a path it just
   * opens Ask.
   */
  let askSeq = 0;
  function askAbout(path) {
    const p = typeof path === 'string' ? path.trim() : '';
    go('ask', { askPrefill: p ? { question: fileQuestion(p), path: p, key: ++askSeq } : null });
  }

  /**
   * Epic 17 entry points (CDIAG-010): open Diagrams on a computed diagram of
   * `type` for `scope` ({ kind, path }), with diagrams:get `options` (e.g.
   * { hops: 1 }). The diagram need not have a gallery card. Each call gets a
   * fresh key so re-opening the same diagram reloads it.
   */
  let dgSeq = 0;
  function openDiagram(type, scope = null, options = {}) {
    const sc = scope ?? null;
    go('diagrams', {
      dgOpen: { type, scope: sc, options: { ...(options ?? {}) }, key: ++dgSeq },
      diagram: diagramKey(type, sc),
      dtab: 'canvas',
    });
  }

  /** Open Architecture's Module Graph with `path` selected (a graph diagram node). */
  function openModule(path) {
    go('architecture', { arch: 'module', node: path });
  }

  /** Open Dependencies' package table filtered to `name` (a package tree node). */
  function openPackage(name) {
    go('deps', { depTab: 'packages', depQ: name });
  }

  /** Open Commit History on commit `sha` (a git graph commit, FR-115). */
  function openCommit(sha) {
    go('history', { gsel: sha, gfocus: sha });
  }

  /** Named timeout; re-scheduling the same key clears the previous one. */
  function later(key, ms, fn) {
    clearTimeout(timers[key]);
    timers[key] = setTimeout(fn, ms);
  }

  /**
   * Prototype toast(): show for 2.6s and close the export menu. An optional
   * `action` ({ label, run }) adds a button to the toast (epic 15 FR-097:
   * "Re-analyse now"); such a toast stays up longer and closes when the
   * action runs.
   */
  function toast(m, action) {
    const act = action && typeof action.run === 'function'
      ? { label: action.label, run: () => { clearToast(); return action.run(); } }
      : null;
    setState({ toast: m, toastAction: act, exportOpen: false });
    later('toast', act ? 8000 : 2600, clearToast);
  }

  function clearToast() {
    clearTimeout(timers.toast);
    setState({ toast: null, toastAction: null });
  }

  return {
    state, props, scr, theme, viewState, setState, go, addNavigationGuard,
    history, navKey, canBack, canForward, backScreen, forwardScreen, back, forward, clearHistory,
openFileAt, askAbout, openDiagram, openModule, openPackage, openCommit, openRepoSettings, later, toast };
});
