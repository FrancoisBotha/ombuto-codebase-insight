<script setup>
// Files (prototype lines 1254–1384; logic: more() "// file" and the explorer tree block).
// The explorer tree and the file content come from the files:tree and
// files:content IPC queries (FR-008). The Metrics tab (tiles plus function
// table) and the per-line complexity heat gutter come from files:metrics
// (FR-016); store.openFileAt(path, startLine, endLine) scrolls to and
// highlights a function's lines (FR-017). The History tab shows monthly change
// bars and the commits that touched the file from files:history (FR-022), or
// "History unavailable" with the reason from history:status (FR-023). The
// code pane's 4px blame-age strip comes from files:blame (epic 4 FR-028),
// coloured new → old with design tokens and a date / author tooltip per line
// (src/renderer/lib/ownershipModel.js); its legend says "history unavailable"
// or "—" when the file has no blame.
// The Metrics tab's Owners list (AUTHID-011, epic 46 FR-229) comes from
// hotspots:file-ownership: human identities with their merged line share
// (hover: the member records), then bots and agents badged "Bot" / "AI agent"
// under "Automation", "No human owner" for bus factor 0, and "Machine-authored:
// N%" / (when non-zero) "Agent-assisted: N%". Blame tooltips badge bot and
// agent lines.
// The Dependencies tab (epic 6 FR-038) lists the file's resolved imports and
// importers from files:dependencies, each opening that file, with a CYCLE
// badge on entries whose module is in an import cycle; the header shows CYCLE
// when the open file's own module is in one. Before Transform has written the
// module graph the tab shows "Not analysed yet".
// Secret findings (epic 9 FR-059) come from secrets:fileLines: a marker in
// the code pane gutter per finding line, CRITICAL tone for provider keys and
// WARNING for entropy-only hits. Hovering or clicking a marker (or opening
// Files at a finding's line from the Secrets tab) shows a finding panel with
// the rule and the masked preview only; the code pane itself still shows the
// file as committed. Files without findings get no secret gutter.
// Security findings (epic 29 FR-176, SECF-012) come from security:fileLines: a
// shield marker in its own gutter beside the secret markers, coloured by the
// line's worst severity. Clicking a marker (or opening Files at a finding's
// lines, from Security or Overview's risks) opens a finding panel with title,
// severity, confidence, the evidence ladder, CWE / OWASP and fix (from
// security:finding) and "Open in Security". Files without findings get no
// security gutter (lib/securityGutterModel.js).
// The Summary tab shows the AI summary of the file's module (epic 12 FR-080)
// with provider, model, commit and date and Regenerate, or a Generate action
// when the module has none (components/ModuleSummaryBlock.vue).
// Folder rows offer "Exclude from analysis" (epic 15 FR-097): a hover icon and
// a context-menu item append '<folder>/' to the open repo's exclusions and
// toast "Re-analyse now" (the ⌘R refresh flow). File rows have no such action.
// The header's Call graph opens Diagrams on the call graph of the function at
// the code pane's cursor (CALLG-009, epic 19 FR-135); disabled outside one.
// The Flows tab (epic 27 FR-170, FLOW-005) lists the entry points that reach
// the file, by kind, with chokepoint marks and the tests apart
// (components/FlowsPanel.vue).
// Markdown files (epic 28 FR-172) get a Formatted / Raw switch in the code
// pane's legend bar. Formatted (the default, S.fview unset or 'formatted')
// renders the document with components/MarkdownDocument.vue and hides the
// line legends and the go-to-line hint; Raw is the code view with every line
// feature. The choice is a Files location key and carries to the next
// Markdown file; store.openFileAt on a Markdown file forces Raw. Links in the
// formatted document (MDPRV-005, lib/markdownLinks.js) open repo files in
// Files, scroll to anchors, or open http(s) / mailto through
// shell:openExternal after the in-app ExternalLinkDialog confirms.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import CodeView from '../components/CodeView.vue';
import { tabs } from '../lib/viewHelpers.js';
import HistoryUnavailable from '../components/HistoryUnavailable.vue';
import ModuleSummaryBlock from '../components/ModuleSummaryBlock.vue';
import FlowsPanel from '../components/FlowsPanel.vue';
import MarkdownDocument from '../components/MarkdownDocument.vue';
import ExternalLinkDialog from '../components/ExternalLinkDialog.vue';
import OriginNote from '../components/OriginNote.vue';
import {
  fetchFileTree, fetchFileContent, fetchFileMetrics, fetchFileHistory, fetchHistoryStatus, fetchBlameStrip, fetchFileOwnership, fetchFileDependencies, fetchFileSecretLines,
  fetchFileSecurityLines, fetchSecurityFinding, getExclusions, setExclusions, createPathMatcher, openExternalLink,
} from '../data/insightData.js';
import { linkTarget, repoFileSet } from '../lib/markdownLinks.js';
import { fileDependencyView } from '../lib/structureModel.js';
import { historyUnavailable, monthBars, commitRows } from '../lib/historyModel.js';
import { languageLabel, fileIcon } from '../lib/codeLanguage.js';
import { lineHeatFn, DEFAULT_HEAT_THRESHOLDS } from '../lib/complexityHeat.js';
import { BLAME_AGE_BUCKETS, blameLineFn, blameStripNote, machineShareLines, ownerGroups } from '../lib/ownershipModel.js';
import { SEV } from '../lib/constants.js';
import { secretLineFn, secretPanelView } from '../lib/secretGutterModel.js';
import {
  securityLineFn, securityPanelView, SECURITY_SEVERITY, SECURITY_MARKER_ICON, SECURITY_SCREEN, SECURITY_SEL_KEY,
} from '../lib/securityGutterModel.js';
import { functionAtLine, callGraphScope } from '../lib/callGraphEntryModel.js';

const NOT_YET = 'Not analysed yet';
const NOT_MEASURED = 'Not measured';
const DASH = '—';
const PANEL_HINTS = {
  metrics: 'Function metrics and complexity come from the syntax tree once code analysis runs.',
  deps: 'Imports and importers come from the module graph once code analysis runs.',
};

const store = useInsightStore();
const repoStore = useRepoStore();
const S = store.state;

// --- Exclude from analysis (folder rows) ---
/** Context menu for a folder row: { path, x, y } or null. */
const menu = ref(null);
let excluding = false;

/** Key of the explorer row under the pointer (shows its hover action). */
const hoverKey = ref(null);

const closeMenu = () => { menu.value = null; };
function onRowMenu(e, r) {
  if (!r.isDir) { menu.value = null; return; }
  e.preventDefault();
  e.stopPropagation();
  menu.value = { path: r.path, x: e.clientX ?? 0, y: e.clientY ?? 0 };
}
onMounted(() => window.addEventListener('click', closeMenu));
onBeforeUnmount(() => window.removeEventListener('click', closeMenu));

async function excludeFolder(folderPath) {
  menu.value = null;
  if (excluding) return;
  excluding = true;
  try {
    const pattern = folderPath + '/';
    const state = await getExclusions();
    const saved = Array.isArray(state?.patterns) ? state.patterns : [];
    if (saved.includes(pattern) || createPathMatcher(saved)(folderPath)) {
      store.toast(pattern + ' is already excluded');
      return;
    }
    const result = await setExclusions([...saved, pattern]);
    if (!result?.ok) {
      store.toast(result?.message || 'Could not save the exclusions.');
      return;
    }
    store.toast('Excluded ' + pattern + ' · re-analyse to apply', { label: 'Re-analyse now', run: () => repoStore.refresh() });
  } finally {
    excluding = false;
  }
}

const tree = ref(null);
const file = ref(null);
const metrics = ref(null);
/** files:blame answer for the open file's blame-age strip. */
const blameStrip = ref(null);
/** hotspots:file-ownership answer for the Metrics tab's Owners list. */
const ownership = ref(null);
/** Dependencies tab → Open as diagram: the file's import neighbourhood, 1 hop (epic 17, CDIAG-010). */
const openDepsDiagram = () => { if (S.fsel) store.openDiagram('import_neighbourhood', { kind: 'file', path: S.fsel }, { hops: 1 }); };

/** files:dependencies answer: the Dependencies tab and the header CYCLE badge. */
const deps = ref(null);
/** secrets:fileLines answer for the open file's secret gutter. */
const secretAnswer = ref(null);
/** Secret marker line under the pointer, and the one clicked (sticky). */
const secretHover = ref(null);
const secretPick = ref(null);
/** fhl key whose opened-line finding panel was closed. */
const secretDismissed = ref(null);
/** security:fileLines answer for the open file's security gutter. */
const securityAnswer = ref(null);
/** Security marker line clicked (sticky), and the fhl key whose opened-lines panel was closed. */
const securityPick = ref(null);
const securityDismissed = ref(null);
/** security:finding answers by finding id for the open file (null = failed). */
const securityDetails = ref({});
const loading = ref(false);
/** files:history answer for the History tab, and history:status beside it. */
const history = ref(null);
const historyStatus = ref(null);
const historyLoading = ref(false);

onMounted(async () => {
  tree.value = await fetchFileTree();
});

let seq = 0;
watch(
  () => S.fsel,
  async (fp) => {
    const s = ++seq;
    secretHover.value = null;
    secretPick.value = null;
    securityPick.value = null;
    securityDetails.value = {};
    if (!fp) { file.value = null; metrics.value = null; blameStrip.value = null; ownership.value = null; deps.value = null; secretAnswer.value = null; securityAnswer.value = null; loading.value = false; return; }
    loading.value = true;
    const [res, m, b, d, sl, sec, own] = await Promise.all([
      fetchFileContent(fp), fetchFileMetrics(fp), fetchBlameStrip(fp).catch(() => null), fetchFileDependencies(fp),
      fetchFileSecretLines(fp).catch(() => null), fetchFileSecurityLines(fp).catch(() => null), fetchFileOwnership(fp).catch(() => null),
    ]);
    if (s !== seq) return;
    file.value = res;
    metrics.value = m;
    blameStrip.value = b;
    ownership.value = own;
    deps.value = d;
    secretAnswer.value = sl;
    securityAnswer.value = sec;
    loading.value = false;
  },
  { immediate: true },
);

// The History tab loads on demand: when it is open, for the selected file.
let hseq = 0;
watch(
  () => [S.fsel, S.ftab],
  async ([fp, tab]) => {
    if (tab !== 'history') return;
    const s = ++hseq;
    if (!fp) { history.value = null; historyLoading.value = false; return; }
    if (history.value?.path === fp) { historyLoading.value = false; return; }
    historyLoading.value = true;
    const [h, st] = await Promise.all([fetchFileHistory(fp), fetchHistoryStatus()]);
    if (s !== hseq) return;
    history.value = h;
    historyStatus.value = st;
    historyLoading.value = false;
  },
  { immediate: true },
);

/** The screen's warn/critical pair (Complexity's toggle, S.cxTh = '10/20' | '15/30'). */
const thresholds = computed(() => {
  const [warn, critical] = String(S.cxTh || '').split('/').map(Number);
  return warn >= 1 && critical > warn ? { warn, critical } : { ...DEFAULT_HEAT_THRESHOLDS };
});

const fmtBytes = (b) => (b < 1024 ? b + ' B' : b < 1024 * 1024 ? (b / 1024).toFixed(1) + ' KB' : (b / 1024 / 1024).toFixed(1) + ' MB');
const fmtN = (v) => (v == null ? DASH : Number(v).toLocaleString());

/** Lines to highlight in the code pane: only when the opened range is for this file. */
const hl = computed(() => {
  const h = S.fhl;
  return h && h.path === S.fsel ? { a: h.startLine, b: h.endLine, key: h.key } : { a: 0, b: 0, key: 0 };
});

/** Per-line heat from the file's functions; all zero until the Transform stage has run. */
const heat = computed(() => lineHeatFn(metrics.value?.functions || [], thresholds.value));

/** Blame strip: (lineNo) => { bg, tip } for the open file, null without blame. */
const blame = computed(() => blameLineFn(blameStrip.value));
const blameLegend = computed(() => ({
  swatches: BLAME_AGE_BUCKETS.map((b) => ({ color: b.color, tip: b.label })),
  note: blameStripNote(blameStrip.value),
}));

/** Owners list (AUTHID-011): identities, humans first, then Automation; null until a blamed answer for the open file. */
const owners = computed(() => {
  const O = ownership.value && ownership.value.path === S.fsel ? ownership.value : null;
  if (!O?.blamed) return null;
  return { ...ownerGroups(O), machine: machineShareLines(O) };
});

/** Secret gutter: (lineNo) => { tone, fg, tip, findings } for the open file, null without findings. */
const secrets = computed(() => secretLineFn(secretAnswer.value, S.fsel));
const secretLegend = [SEV.critical, SEV.warning].map((v) => ({ label: v.label, fg: v.fg, icon: v.icon }));
/** Finding panel: the hovered marker, else the clicked one, else the finding on the line opened from the Secrets tab. */
const secretPanel = computed(() => {
  const fn = secrets.value;
  if (!fn) return null;
  const h = hl.value;
  const opened = h.a && h.a === h.b && h.key !== secretDismissed.value && fn(h.a) ? h.a : null;
  const line = secretHover.value ?? secretPick.value ?? opened;
  return line ? secretPanelView(fn(line), line) : null;
});
const onSecretHover = (line) => { secretHover.value = line; };
const onSecretSelect = (line) => { secretPick.value = secretPick.value === line ? null : line; };
const closeSecretPanel = () => { secretPick.value = null; secretHover.value = null; secretDismissed.value = hl.value.key; };

/** Security gutter (SECF-012): (lineNo) => { severity, fg, tip, findings } for the open file, null without findings. */
const security = computed(() => securityLineFn(securityAnswer.value, S.fsel));
const securityLegend = ['critical', 'high', 'medium', 'low'].map((k) => ({ label: SECURITY_SEVERITY[k].label, fg: SECURITY_SEVERITY[k].fg }));
/** The marked line whose panel shows: the clicked marker, else the line of a finding Files was opened at. */
const securityLine = computed(() => {
  const fn = security.value;
  if (!fn) return null;
  if (securityPick.value != null) return fn(securityPick.value) ? securityPick.value : null;
  const h = hl.value;
  if (!h.a || h.key === securityDismissed.value) return null;
  const mark = fn(h.a);
  return mark && mark.findings.some((f) => (f.startLine ?? f.line) === h.a && (f.endLine ?? f.line) === h.b) ? h.a : null;
});
const securityPanel = computed(() => {
  const line = securityLine.value;
  return line ? securityPanelView(security.value(line), line, securityDetails.value) : null;
});
// Load the detail (evidence, fix, CWE / OWASP) of each finding in the open panel once.
watch(
  () => (securityPanel.value ? securityPanel.value.findings.map((f) => f.id).join(',') : ''),
  async (ids) => {
    if (!ids) return;
    const fp = S.fsel;
    const want = ids.split(',').map(Number).filter((id) => !Object.prototype.hasOwnProperty.call(securityDetails.value, id));
    if (!want.length) return;
    const got = await Promise.all(want.map((id) => fetchSecurityFinding(id).catch(() => null)));
    if (S.fsel !== fp) return;
    securityDetails.value = { ...securityDetails.value, ...Object.fromEntries(want.map((id, i) => [id, got[i] ?? null])) };
  },
  { immediate: true },
);
const onSecuritySelect = (line) => {
  const open = securityLine.value === line;
  securityPick.value = null;
  if (open) securityDismissed.value = hl.value.key;
  else securityPick.value = line;
};
const closeSecurityPanel = () => { securityPick.value = null; securityDismissed.value = hl.value.key; };
const openInSecurity = (id) => store.go(SECURITY_SCREEN, { [SECURITY_SEL_KEY]: id });

const fl = computed(() => {
  const fp = S.fsel || '';
  const F = file.value;
  const fname = fp ? fp.split('/').pop() : '—';
  const fdir = fp ? fp.split('/').slice(0, -1).join('/') || '.' : '';
  const state = !fp ? 'none' : loading.value ? 'loading' : !F ? 'missing' : F.isBinary ? 'binary' : F.content == null ? 'missing' : 'code';
  const metaLine = F
    ? [F.lines.toLocaleString() + ' lines', languageLabel(F.language), fmtBytes(F.bytes), F.isBinary ? 'binary' : '', F.isGenerated ? 'generated' : ''].filter(Boolean).join(' · ')
    : state === 'loading' ? 'Loading…' : fp ? 'Not tracked at HEAD' : 'Select a file in the explorer';
  const ftab = S.ftab || 'metrics';
  return {
    state, name: fname, dir: fdir, metaLine,
    code: state === 'code' ? F.content : '',
    lang: F?.language ?? null,
    paneNote:
      state === 'none' ? 'Select a file in the explorer to read its code.'
        : state === 'loading' ? 'Loading…'
          : state === 'binary' ? fname + ' is a binary file and is not viewable (' + fmtBytes(F.bytes) + ').'
            : fname + ' is not tracked at HEAD, or its content was not stored.',
    tabs: tabs([['metrics', 'Metrics'], ['history', 'History'], ['deps', 'Dependencies'], ['flows', 'Flows'], ['summary', 'Summary']], ftab, 'ftab', store.setState),
    isMetrics: ftab === 'metrics',
    isHistory: ftab === 'history',
    isDeps: ftab === 'deps',
    isFlows: ftab === 'flows',
    isSummary: ftab === 'summary',
    panelHint: PANEL_HINTS[ftab] || PANEL_HINTS.metrics,
  };
});

// Formatted / Raw switch (epic 28 FR-172): only for a Markdown file whose
// content is shown (not binary, not too large to store).
const FVIEW_TIPS = { formatted: 'Show formatted (rendered) Markdown', raw: 'Show the raw source with line numbers' };
const FVIEW_ICONS = { formatted: 'mdi-text-box-outline', raw: 'mdi-code-tags' };
const md = computed(() => {
  const show = fl.value.state === 'code' && fl.value.lang === 'markdown';
  const cur = S.fview === 'raw' ? 'raw' : 'formatted';
  return {
    show,
    formatted: show && cur === 'formatted',
    modes: tabs([['formatted', 'Formatted'], ['raw', 'Raw']], cur, 'fview', store.setState)
      .map((m) => ({ ...m, on: m.id === cur, tip: FVIEW_TIPS[m.id], icon: FVIEW_ICONS[m.id] })),
  };
});

// Markdown links in the formatted pane (epic 28 FR-172, MDPRV-005; the rules
// are in lib/markdownLinks.js). Relative links open the repo file through
// go('file', { fsel }); #L ranges go through store.openFileAt (Raw, lines
// highlighted); links to paths outside the file list (or above the repo root)
// are muted and inert; #anchors scroll the pane; http(s) / mailto links ask
// in an in-app dialog before shell:openExternal. Anything else does nothing.
const mdDoc = ref(null);
const repoFiles = computed(() => repoFileSet(tree.value));
const linkCtx = () => ({ from: S.fsel || '', files: repoFiles.value });
const isMissingLink = (t) => linkTarget(t, linkCtx()).action === 'missing';
/** URL awaiting confirmation in the external-link dialog, or null. */
const externalUrl = ref(null);
/** Heading anchor to scroll to once the linked Markdown file shows Formatted. */
const pendingAnchor = ref(null);
watch(() => S.fsel, (fp) => { externalUrl.value = null; if (pendingAnchor.value?.path !== fp) pendingAnchor.value = null; });
watch(
  () => [pendingAnchor.value, md.value.formatted, mdDoc.value],
  () => {
    const p = pendingAnchor.value;
    if (!p || p.path !== S.fsel || !md.value.formatted || !mdDoc.value) return;
    pendingAnchor.value = null;
    mdDoc.value.scrollToAnchor(p.anchor);
  },
  { flush: 'post' },
);

function onMdLink(token, info) {
  if (info?.missing) return;
  const t = linkTarget(token, linkCtx());
  if (t.action === 'anchor') {
    mdDoc.value?.scrollToAnchor(t.anchor);
  } else if (t.action === 'external') {
    externalUrl.value = t.url;
  } else if (t.action === 'open') {
    if (t.start) {
      store.openFileAt(t.path, t.start, t.end);
      return;
    }
    if (t.path === S.fsel) {
      if (t.anchor) mdDoc.value?.scrollToAnchor(t.anchor);
      return;
    }
    if (t.anchor) pendingAnchor.value = { path: t.path, anchor: t.anchor };
    store.go('file', { fsel: t.path, ftab: 'metrics', fhl: null });
  }
}

async function confirmExternal() {
  const url = externalUrl.value;
  externalUrl.value = null;
  if (!url) return;
  const res = await openExternalLink(url);
  if (!res?.ok) store.toast(res?.message || 'Could not open the link.');
}
const cancelExternal = () => { externalUrl.value = null; };

// Metrics tab (prototype: fl.tiles, fl.fns). Six tiles: four from metric_file,
// two the schema doesn't carry (MI, Halstead) shown as "—" / "Not measured".
// The function table adds Ret and Cov the same way (epic 2 §3, out of scope).
const fm = computed(() => {
  const M = metrics.value;
  const F = M?.file || null;
  const fns = M?.functions || [];
  const has = !!F || fns.length > 0;
  if (!has) return { has: false, tiles: [], fns: [] };
  const { warn, critical } = thresholds.value;
  const fcol = (cc) => (cc > critical ? 'var(--om-danger)' : cc > warn ? 'var(--om-warning)' : 'var(--om-blue)');
  const maxCc = Math.max(1, F?.complexityMax ?? 0, ...fns.map((f) => f.cyclomatic || 0));
  const muted = 'var(--om-text-muted)';
  // Functions tile: every function listed below, nested ones included.
  // F.functionCount counts only non-nested functions (the Complexity avg's
  // denominator, SCORE-001).
  const fnTotal = fns.length;
  const tiles = [
    { k: 'LOC', metric: 'lines_of_code', value: F?.loc ?? null, v: fmtN(F?.loc), s: F ? fmtN(F.lines) + ' lines' : NOT_YET, sf: muted },
    { k: 'Functions', metric: 'function_count', value: fnTotal, v: fmtN(fnTotal), s: F?.isTest ? 'test file' : F?.modulePath || '', sf: muted },
    { k: 'Complexity', metric: 'complexity', value: F?.complexitySum ?? null, v: fmtN(F?.complexitySum), s: F && F.functionCount > 0 ? 'avg ' + F.complexityAvg.toFixed(1) : 'sum', sf: muted },
    { k: 'Max CC', metric: 'complexity_max', value: F?.complexityMax ?? null, v: fmtN(F?.complexityMax), s: F ? (F.complexityMax > critical ? 'critical' : F.complexityMax > warn ? 'warning' : 'ok') : '', sf: F && F.complexityMax > critical ? 'var(--om-danger)' : F && F.complexityMax > warn ? 'var(--om-warning)' : muted },
    { k: 'MI', v: DASH, s: NOT_MEASURED, sf: muted, tip: NOT_MEASURED },
    { k: 'Halstead', v: DASH, s: NOT_MEASURED, sf: muted, tip: NOT_MEASURED },
  ];
  const cur = hl.value;
  return {
    has, tiles,
    fns: fns.map((f) => ({
      id: f.symbolId,
      n: f.name,
      tip: (f.qualifiedName || f.name) + ' · ' + f.kind,
      l: f.startLine + '–' + f.endLine,
      cc: f.cyclomatic,
      cg: f.cognitive,
      w: Math.min(100, (f.cyclomatic / maxCc) * 100) + '%',
      fg: fcol(f.cyclomatic),
      selected: cur.a === f.startLine && cur.b === f.endLine,
      pick: () => store.openFileAt(S.fsel, f.startLine, f.endLine),
    })),
  };
});
// History tab (prototype: fl.months, fl.commits).
const fh = computed(() => {
  const H = history.value;
  const st = historyStatus.value;
  const unavailable = historyUnavailable(st)
    || (H && !H.historyAvailable ? historyUnavailable({ available: false, reason: st?.reason ?? null, message: st?.message ?? null }) : null);
  const months = monthBars(unavailable ? [] : H?.months);
  const commits = unavailable ? [] : commitRows(H?.commits, S.fsel);
  return {
    loading: historyLoading.value,
    unavailable,
    months,
    commits,
    count: commits.length,
    empty: !historyLoading.value && !unavailable && commits.length === 0,
  };
});
// Dependencies tab and header CYCLE badge (epic 6 FR-038). Only the answer
// for the open file counts (a stale one from the previous file is ignored).
const fd = computed(() => {
  const D = deps.value && deps.value.path === S.fsel ? deps.value : null;
  const v = fileDependencyView(D);
  const open = (r) => ({ ...r, pick: () => store.setState({ fsel: r.path, ftab: 'deps' }) });
  return { ...v, imports: v.imports.map(open), importers: v.importers.map(open) };
});
// Summary tab (FR-080): the open file's module, from metric_file or the
// dependencies answer; null until Transform has assigned the file a module.
const fileModule = computed(() => {
  const fromMetrics = metrics.value?.file?.modulePath;
  if (fromMetrics) return fromMetrics;
  const D = deps.value && deps.value.path === S.fsel ? deps.value : null;
  return D?.modulePath || null;
});
// Call graph for the function at the cursor (CALLG-009, epic 19 FR-135). The
// cursor is the line last clicked or moved to in the code pane, or the first
// line of a function opened at its lines (store.openFileAt); it resets when
// another file opens. Disabled while the cursor is not inside a function.
const cursorLine = ref(null);
watch(() => S.fsel, () => { cursorLine.value = null; });
watch(() => hl.value.key, () => { if (hl.value.a) cursorLine.value = hl.value.a; }, { immediate: true });
const onCursorLine = (line) => { cursorLine.value = line; };
const cursorFn = computed(() => {
  const M = metrics.value;
  if (!S.fsel || !M || (M.path && M.path !== S.fsel)) return null;
  return functionAtLine(M.functions || [], cursorLine.value);
});
const callGraphTip = computed(() => (cursorFn.value
  ? 'Call graph of ' + (cursorFn.value.qualifiedName || cursorFn.value.name) + '() (Diagrams → Call graph)'
  : 'Place the cursor inside a function to open its call graph'));
const openCallGraph = () => {
  const scope = callGraphScope(S.fsel, cursorFn.value);
  if (scope) store.openDiagram('call_graph', scope);
};
const askFile = () => store.askAbout(S.fsel);
const openEditor = () => store.toast('Open in Editor is not available yet');

const allDirs = (node, out = []) => {
  for (const c of node.children || []) if (c.type === 'dir') { out.push(c.path); allDirs(c, out); }
  return out;
};

const tr = computed(() => {
  const fp = S.fsel || '';
  const root = tree.value;
  const q = (S.tq || '').toLowerCase();
  const open = S.topen;
  const rows = [];
  const hasMatch = (n) => n.type === 'file' ? n.path.toLowerCase().includes(q) : n.children.some(hasMatch);
  const isOpen = (c, depth) =>
    q ? true : open && Object.prototype.hasOwnProperty.call(open, c.path) ? !!open[c.path] : depth === 0 || (!!fp && fp.startsWith(c.path + '/'));
  const walk = (n, depth) => {
    for (const c of n.children) {
      if (c.type === 'dir') {
        if (q && !hasMatch(c)) continue;
        const o = isOpen(c, depth);
        rows.push({ key: 'd:' + c.path, path: c.path, isDir: true, name: c.name, pad: 8 + depth * 14 + 'px', chev: o ? 'mdi-chevron-down' : 'mdi-chevron-right', icon: o ? 'mdi-folder-open-outline' : 'mdi-folder-outline', ifg: 'var(--om-text-label)', fg: 'var(--om-text-value)', font: 'var(--font-sans)', bg: 'transparent', bar: 'transparent', dot: 'transparent', tip: c.path + '/', pick: () => store.setState((s) => ({ topen: { ...(s.topen || {}), [c.path]: !o } })) });
        if (o) walk(c, depth + 1);
      } else {
        if (q && !c.path.toLowerCase().includes(q)) continue;
        const on = c.path === fp, [ic, ifg] = fileIcon(c.language, c.isBinary);
        rows.push({ key: 'f:' + c.path, path: c.path, isDir: false, name: c.name, pad: 8 + depth * 14 + 'px', chev: '', icon: ic, ifg, fg: on ? 'var(--om-mint)' : c.isBinary || c.isGenerated ? 'var(--om-text-muted)' : 'var(--om-text)', font: 'var(--font-mono)', bg: on ? 'var(--om-mint-tint-strong)' : 'transparent', bar: on ? 'var(--om-mint)' : 'transparent', dot: 'transparent', tip: c.path, pick: () => store.setState({ fsel: c.path, ftab: 'metrics' }) });
      }
    }
  };
  if (root) walk(root, 0);
  return { rows, empty: rows.length === 0, emptyNote: root ? 'No files match.' : 'No analysed repository open.', q: S.tq || '', count: root ? root.fileCount.toLocaleString() + ' files' : '— files' };
});
const onQ = (e) => store.setState({ tq: e.target.value });
const collapseAll = () => store.setState({ topen: Object.fromEntries(allDirs(tree.value || {}).map((p) => [p, false])), tq: '' });
</script>

<template>
  <div style="flex:1;min-height:0;display:flex">
    <div style="width:250px;flex-shrink:0;border-right:1px solid var(--om-border);background:var(--om-surface);display:flex;flex-direction:column;min-height:0">
      <div style="display:flex;align-items:center;gap:8px;padding:10px 12px 8px">
        <span style="flex:1;font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Explorer</span>
        <button class="om-ghost-icon" @click="collapseAll" title="Collapse all" style="color:var(--om-text-muted)"><span class="mdi mdi-collapse-all-outline"></span></button>
      </div>
      <div style="padding:0 10px 8px;position:relative"><span class="mdi mdi-magnify" style="position:absolute;left:19px;top:7px;color:var(--om-text-muted);font-size:.85rem"></span><input class="om-input" :value="tr.q" @input="onQ" placeholder="Filter files" style="padding:4px 8px 4px 26px;font-size:.74rem"></div>
      <div style="flex:1;min-height:0;overflow:auto;padding-bottom:8px">
        <div v-for="r in tr.rows" :key="r.key" data-tree-row :data-path="r.path" @click="r.pick" @contextmenu="onRowMenu($event, r)" @mouseenter="hoverKey = r.key" @mouseleave="hoverKey = hoverKey === r.key ? null : hoverKey" :title="r.tip" v-hover="'background:var(--om-white-04)'" :style="{ display: 'flex', alignItems: 'center', gap: '5px', height: '24px', paddingRight: '10px', paddingLeft: r.pad, cursor: 'pointer', background: r.bg, boxShadow: 'inset 2px 0 0 ' + r.bar, fontSize: '.76rem', color: r.fg }">
          <span :class="'mdi ' + r.chev" style="width:12px;font-size:.85rem;color:var(--om-text-muted)"></span>
          <span :class="'mdi ' + r.icon" :style="{ fontSize: '.9rem', color: r.ifg }"></span>
          <span :style="{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: r.font }">{{ r.name }}</span>
          <button v-if="r.isDir" v-show="hoverKey === r.key" data-exclude-folder class="om-ghost-icon" title="Exclude from analysis" @click.stop="excludeFolder(r.path)" style="padding:1px;font-size:.85rem;color:var(--om-text-muted);flex-shrink:0"><span class="mdi mdi-eye-off-outline"></span></button>
          <span :style="{ width: '6px', height: '6px', borderRadius: '50%', background: r.dot, flexShrink: 0 }"></span>
        </div>
        <div v-if="menu" data-tree-menu @click.stop @contextmenu.prevent :style="{ position: 'fixed', left: menu.x + 'px', top: menu.y + 'px', zIndex: 1200, minWidth: '180px', padding: '4px', borderRadius: '6px', background: 'var(--om-dialog)', border: '1px solid var(--om-border)', boxShadow: '0 4px 20px rgba(0,0,0,.5)' }">
          <div data-menu-exclude @click="excludeFolder(menu.path)" v-hover="'background:var(--om-white-04)'" style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:4px;font-size:.76rem;color:var(--om-text-strong);cursor:pointer"><span class="mdi mdi-eye-off-outline" style="color:var(--om-text-muted)"></span>Exclude from analysis</div>
        </div>
        <div v-if="tr.empty" style="padding:16px;font-size:.74rem;color:var(--om-text-muted);text-align:center">{{ tr.emptyNote }}</div>
      </div>
      <div style="display:flex;gap:10px;padding:7px 12px;border-top:1px solid var(--om-border);font-size:.62rem;color:var(--om-text-muted)">
        <span style="display:flex;align-items:center;gap:4px"><span style="width:6px;height:6px;border-radius:50%;background:var(--om-danger)"></span>Hotspot</span>
        <span style="display:flex;align-items:center;gap:4px"><span style="width:6px;height:6px;border-radius:50%;background:var(--om-warning)"></span>Watch</span>
        <span style="margin-left:auto;font-family:var(--font-mono)">{{ tr.count }}</span>
      </div>
    </div>
    <div style="flex:1;min-width:0;display:flex;flex-direction:column;min-height:0">
      <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
        <div style="display:flex;flex-direction:column;gap:4px;margin-right:auto;min-width:0">
          <div style="display:flex;align-items:center;gap:6px;font-family:var(--font-mono);font-size:.8rem;color:var(--om-text-muted)"><span>{{ fl.dir }}</span><span v-if="fl.dir">/</span><span style="color:var(--om-text-strong);font-weight:500;font-size:.9rem">{{ fl.name }}</span></div>
          <div style="display:flex;gap:6px;align-items:center">
            <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ fl.metaLine }}</span>
            <OmBadge v-if="fd.inCycle" data-test="fl-cycle" kind="flag" tone="red" icon="sync" title="This file's module is in an import cycle">CYCLE</OmBadge>
          </div>
          <OriginNote kind="ownership" />
        </div>
        <button data-test="fl-call-graph" class="om-btn om-btn--secondary" :disabled="!cursorFn" :title="callGraphTip" @click="openCallGraph" :style="{ opacity: cursorFn ? 1 : 0.5, cursor: cursorFn ? 'pointer' : 'not-allowed' }"><span class="mdi mdi-sitemap-outline"></span>Call graph</button>
        <OmButton variant="secondary" icon="chat-question-outline" @click="askFile">Ask About File</OmButton>
        <OmButton variant="ghost" icon="open-in-new" @click="openEditor">Open in Editor</OmButton>
      </div>
      <div style="flex:1;min-height:0;display:flex">
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;min-height:0;background:var(--om-inset)">
          <div data-test="fl-legend-bar" style="display:flex;align-items:center;gap:16px;padding:6px 14px;border-bottom:1px solid var(--om-border);font-size:.64rem;color:var(--om-text-muted)">
            <template v-if="!md.formatted">
            <span data-test="heat-legend" style="display:flex;align-items:center;gap:5px"><span style="width:12px;height:6px;border-radius:1px;background:#b8553c"></span>Complexity per line</span>
            <span data-test="blame-legend" style="display:flex;align-items:center;gap:5px">Blame age <span v-for="b in blameLegend.swatches" :key="b.color" data-test="blame-swatch" :title="b.tip" :style="{ width: '6px', height: '10px', background: b.color }"></span> new → old<template v-if="blameLegend.note"> · <span :title="blameLegend.note === '—' ? 'No blame for this file (binary, generated, empty, or blame failed)' : undefined">{{ blameLegend.note }}</span></template></span>
            <span v-if="secrets" data-test="secret-legend" style="display:flex;align-items:center;gap:5px">Secret <span v-for="t in secretLegend" :key="t.label" :title="t.label" :style="{ display: 'flex', alignItems: 'center', gap: '2px', color: t.fg }"><span :class="'mdi ' + t.icon"></span></span></span>
            <span v-if="security" data-test="security-legend" style="display:flex;align-items:center;gap:5px">Security <span v-for="t in securityLegend" :key="t.label" :title="t.label" :style="{ display: 'flex', alignItems: 'center', color: t.fg }"><span :class="'mdi ' + SECURITY_MARKER_ICON"></span></span></span>
            </template>
            <div v-if="md.show" data-test="fl-fview" role="group" aria-label="Markdown view" style="margin-left:auto;flex-shrink:0;display:flex;gap:2px;padding:1px;border-radius:5px;background:var(--om-inset);border:1px solid var(--om-border)">
              <button v-for="m in md.modes" :key="m.id" :data-test="'fl-fview-' + m.id" :aria-pressed="String(m.on)" :title="m.tip" @click="m.pick" :style="{ display: 'flex', alignItems: 'center', gap: '4px', border: 'none', fontFamily: 'inherit', fontSize: '.64rem', fontWeight: 500, padding: '2px 8px', borderRadius: '4px', cursor: 'pointer', background: m.bg, color: m.fg, whiteSpace: 'nowrap' }"><span :class="'mdi ' + m.icon"></span>{{ m.label }}</button>
            </div>
            <span v-if="!md.formatted" :style="{ marginLeft: md.show ? '0' : 'auto', fontFamily: 'var(--font-mono)', whiteSpace: md.show ? 'nowrap' : undefined }">⌘G go to line · ⌘F find</span>
          </div>
          <div v-if="fl.state !== 'code'" style="flex:1;min-height:0;overflow:auto;padding:6px 0;font-family:var(--font-mono);font-size:.74rem;line-height:1.7">
            <div style="padding:40px 24px;font-family:var(--font-sans);font-size:.8rem;color:var(--om-text-muted);text-align:center">{{ fl.paneNote }}</div>
          </div>
          <div v-else-if="md.formatted" data-test="fl-md-pane" style="flex:1;min-height:0;overflow:auto;background:var(--om-inset)">
            <div style="max-width:80ch;margin:0 auto;padding:20px 28px 40px">
              <MarkdownDocument ref="mdDoc" data-test="fl-md-doc" :text="fl.code" :missing="isMissingLink" @link="onMdLink" />
            </div>
          </div>
          <div v-else style="flex:1;min-height:0;display:flex;flex-direction:column;font-family:var(--font-mono);font-size:.74rem;line-height:1.7">
            <div style="flex:1;min-height:0;position:relative">
              <CodeView variant="file" :code="fl.code" :start="1" :language="fl.lang" :heat="heat" :blame="blame" :secrets="secrets" :security="security" :hl-a="hl.a" :hl-b="hl.b" :hl-key="hl.key" @secret-hover="onSecretHover" @secret-select="onSecretSelect" @security-select="onSecuritySelect" @cursor-line="onCursorLine" />
              <div v-if="secretPanel || securityPanel" style="position:absolute;top:8px;right:16px;z-index:5;width:340px;max-width:calc(100% - 32px);max-height:calc(100% - 16px);overflow:auto;display:flex;flex-direction:column;gap:8px;font-family:var(--font-sans)">
              <div v-if="securityPanel" data-test="security-panel" :data-line="securityPanel.line" style="display:flex;flex-direction:column;gap:10px;padding:10px 12px;border-radius:6px;background:var(--om-dialog);border:1px solid var(--om-border);box-shadow:0 4px 20px rgba(0,0,0,.5)">
                <div style="display:flex;align-items:center;gap:8px">
                  <span style="flex:1;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Security · line {{ securityPanel.line }}</span>
                  <button data-test="security-panel-close" class="om-ghost-icon" title="Close" @click="closeSecurityPanel" style="padding:1px;font-size:.85rem;color:var(--om-text-muted)"><span class="mdi mdi-close"></span></button>
                </div>
                <div v-for="f in securityPanel.findings" :key="f.key" data-test="security-finding" :data-id="f.id" style="display:flex;flex-direction:column;gap:6px">
                  <span style="font-size:.78rem;font-weight:500;color:var(--om-text-strong);line-height:1.4">{{ f.title }}</span>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <OmBadge kind="flag" :tone="f.tone">{{ f.severityLabel }}</OmBadge>
                    <span data-test="security-confidence" style="font-size:.68rem;color:var(--om-text-value)">{{ f.confidenceLabel }}</span>
                    <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">{{ f.lines }}</span>
                  </div>
                  <span v-if="f.loading" style="font-size:.68rem;color:var(--om-text-muted)">Loading finding…</span>
                  <span v-else-if="f.unavailable" style="font-size:.68rem;color:var(--om-text-muted)">Finding detail unavailable.</span>
                  <template v-else>
                    <span v-if="f.message" style="font-size:.7rem;color:var(--om-text-value);line-height:1.5">{{ f.message }}</span>
                    <div v-if="f.evidence.length" data-test="security-evidence" style="display:flex;flex-direction:column;gap:2px">
                      <span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Evidence</span>
                      <span v-for="e in f.evidence" :key="e" style="font-size:.68rem;color:var(--om-text-value);line-height:1.5">· {{ e }}</span>
                    </div>
                    <span v-if="f.cwe || f.owasp" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">{{ [f.cwe, f.owasp].filter(Boolean).join(' · ') }}</span>
                    <div v-if="f.fix" data-test="security-fix" style="display:flex;flex-direction:column;gap:2px">
                      <span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Fix</span>
                      <span style="font-size:.7rem;color:var(--om-text-value);line-height:1.5">{{ f.fix }}</span>
                    </div>
                  </template>
                  <button data-test="security-panel-open" class="om-btn om-btn--secondary" title="Show this finding on the Security screen" @click="openInSecurity(f.id)" style="align-self:flex-start"><span class="mdi mdi-shield-search"></span>Open in Security</button>
                </div>
              </div>
              <div v-if="secretPanel" data-test="secret-panel" :data-line="secretPanel.line" style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:6px;background:var(--om-dialog);border:1px solid var(--om-border);box-shadow:0 4px 20px rgba(0,0,0,.5)">
                <div style="display:flex;align-items:center;gap:8px">
                  <span style="flex:1;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Secret · line {{ secretPanel.line }}</span>
                  <button data-test="secret-panel-close" class="om-ghost-icon" title="Close" @click="closeSecretPanel" style="padding:1px;font-size:.85rem;color:var(--om-text-muted)"><span class="mdi mdi-close"></span></button>
                </div>
                <div v-for="f in secretPanel.findings" :key="f.key" data-test="secret-finding" style="display:flex;flex-direction:column;gap:4px">
                  <div style="display:flex;align-items:center;gap:8px"><OmBadge kind="flag" :tone="f.tone">{{ f.label }}</OmBadge><span style="font-size:.76rem;color:var(--om-text-strong)">{{ f.rule }}</span></div>
                  <code style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value);background:var(--om-inset);border-radius:3px;padding:3px 6px;word-break:break-all">{{ f.preview }}</code>
                </div>
              </div>
              </div>
            </div>
          </div>
        </div>
        <div style="width:380px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);display:flex;flex-direction:column;min-height:0">
          <div style="display:flex;border-bottom:1px solid var(--om-border);padding:0 8px">
            <button v-for="t in fl.tabs" :key="t.id" @click="t.pick" :style="{ border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.76rem', fontWeight: 500, padding: '10px 10px 8px', cursor: 'pointer', color: t.fg, borderBottom: '2px solid ' + t.bd }">{{ t.label }}</button>
          </div>
          <div style="flex:1;min-height:0;overflow:auto;padding:14px 16px;display:flex;flex-direction:column;gap:14px">
            <template v-if="fl.isMetrics && fm.has">
              <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px">
                <div v-for="m in fm.tiles" :key="m.k" data-fl-tile :title="m.tip" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:1px">
                  <span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip v-if="m.metric" :metric="m.metric" :value="m.value">{{ m.k }}</MetricTip><template v-else>{{ m.k }}</template></span>
                  <span style="font-family:var(--font-mono);font-size:1rem;color:var(--om-text-strong)">{{ m.v }}</span>
                  <span :style="{ fontSize: '.6rem', color: m.sf }">{{ m.s }}</span>
                </div>
              </div>
              <div v-if="owners" data-test="fl-owners" style="display:flex;flex-direction:column;gap:6px">
                <MetricTip metric="author_count" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Owners</MetricTip>
                <span v-if="owners.noHumanOwner" data-test="fl-no-human-owner" title="No human owns a line of this file: every blamed line was last written by a bot or AI agent" style="font-size:.72rem;color:var(--om-warning)">{{ owners.note }}</span>
                <div v-for="o in owners.humans" :key="o.key" data-test="fl-owner" :data-kind="o.kind" :title="o.tip" style="display:grid;grid-template-columns:minmax(0,1fr) 90px 34px;gap:8px;align-items:center;font-size:.72rem">
                  <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ o.name }}</span>
                  <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: o.w, background: 'var(--om-blue)' }"></div></div>
                  <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ o.pct }}</span>
                </div>
                <template v-if="owners.automation.length">
                  <span data-test="fl-automation" title="Bots and AI agents are listed but are never owners" style="margin-top:2px;font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">{{ owners.automationLabel }}</span>
                  <div v-for="o in owners.automation" :key="o.key" data-test="fl-owner" :data-kind="o.kind" :title="o.tip" style="display:grid;grid-template-columns:minmax(0,1fr) 90px 34px;gap:8px;align-items:center;font-size:.72rem">
                    <span style="display:flex;align-items:center;gap:6px;min-width:0"><span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ o.name }}</span><OmBadge data-test="fl-owner-badge" kind="flag" :tone="o.badge.tone" :icon="o.badge.icon" :title="o.badge.tip">{{ o.badge.label }}</OmBadge></span>
                    <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: o.w, background: 'var(--om-text-muted)' }"></div></div>
                    <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ o.pct }}</span>
                  </div>
                </template>
                <div v-if="owners.machine.length" style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:.68rem;color:var(--om-text-value)">
                  <MetricTip v-for="m in owners.machine" :key="m.k" metric="machine_authored" :note="m.tip"><span data-test="fl-machine">{{ m.text }}</span></MetricTip>
                </div>
              </div>
              <div style="display:flex;flex-direction:column">
                <div style="display:grid;grid-template-columns:minmax(0,1fr) 52px 64px 26px 26px 26px;gap:8px;padding-bottom:6px;font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><span data-fn-col>Function</span><span data-fn-col>Lines</span><span data-fn-col><MetricTip metric="cyclomatic_complexity">Cyclomatic</MetricTip></span><span data-fn-col style="text-align:right"><MetricTip metric="cognitive_complexity">Cog</MetricTip></span><span data-fn-col style="text-align:right" :title="NOT_MEASURED">Ret</span><span data-fn-col style="text-align:right" :title="NOT_MEASURED">Cov</span></div>
                <div v-for="f in fm.fns" :key="f.id" data-fn-row :data-selected="f.selected" @click="f.pick" :title="f.tip" v-hover="'background:var(--om-white-04)'" :style="{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 52px 64px 26px 26px 26px', gap: '8px', padding: '6px 4px', margin: '0 -4px', borderTop: '1px solid var(--om-border)', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: '.7rem', cursor: 'pointer', borderRadius: '3px', background: f.selected ? 'var(--om-mint-tint)' : 'transparent', boxShadow: f.selected ? 'inset 2px 0 0 var(--om-mint)' : 'none' }">
                  <span :style="{ color: f.selected ? 'var(--om-mint)' : 'var(--om-text-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }">{{ f.n }}</span><span style="color:var(--om-text-muted)">{{ f.l }}</span>
                  <span style="display:flex;align-items:center;gap:5px"><span style="width:20px;text-align:right;color:var(--om-text-value)">{{ f.cc }}</span><span style="flex:1;height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><span :style="{ display: 'block', height: '100%', width: f.w, background: f.fg }"></span></span></span>
                  <span style="text-align:right;color:var(--om-text-muted)">{{ f.cg }}</span>
                  <span style="text-align:right;color:var(--om-text-placeholder)" :title="NOT_MEASURED">{{ DASH }}</span>
                  <span style="text-align:right;color:var(--om-text-placeholder)" :title="NOT_MEASURED">{{ DASH }}</span>
                </div>
                <div v-if="fm.fns.length === 0" style="padding:12px 0;border-top:1px solid var(--om-border);font-size:.7rem;color:var(--om-text-muted)">No functions found in this file.</div>
              </div>
            </template>
            <template v-else-if="fl.isHistory && S.fsel">
              <div v-if="fh.loading" style="font-size:.74rem;color:var(--om-text-muted)">Loading history…</div>
              <HistoryUnavailable v-else-if="fh.unavailable" :reason="fh.unavailable.reason" />
              <template v-else>
                <div v-if="fh.months.bars.length" data-months style="display:flex;flex-direction:column;gap:6px">
                  <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Commits per Month</span>
                  <div style="height:50px;display:flex;align-items:flex-end;gap:3px"><div v-for="m in fh.months.bars" :key="m.month" data-month-bar :title="m.tip" :style="{ flex: 1, height: m.h, minHeight: '2px', background: m.commits ? 'var(--om-teal)' : 'var(--om-border)', borderRadius: '1px' }"></div></div>
                  <div style="display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:.58rem;color:var(--om-text-placeholder)"><span>{{ fh.months.first }}</span><span>{{ fh.months.last }}</span></div>
                </div>
                <div style="display:flex;flex-direction:column">
                  <span v-if="fh.count" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);padding-bottom:4px">Commits · {{ fh.count.toLocaleString() }}</span>
                  <div v-for="c in fh.commits" :key="c.key" data-commit-row style="display:flex;flex-direction:column;gap:3px;padding:8px 0;border-top:1px solid var(--om-border)">
                    <span style="font-size:.76rem;color:var(--om-text-strong);line-height:1.4">{{ c.subject }}</span>
                    <div style="display:flex;gap:8px;font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)"><span style="color:var(--om-blue)">{{ c.sha }}</span><span>{{ c.author }}</span><OmBadge v-if="c.badge" data-test="fl-commit-badge" kind="flag" :tone="c.badge.tone" :icon="c.badge.icon" :title="c.badge.tip">{{ c.badge.label }}</OmBadge><span>{{ c.date }}</span><span style="margin-left:auto;color:var(--om-success)">{{ c.added }}</span><span style="color:var(--om-danger)">{{ c.deleted }}</span></div>
                    <span v-if="c.renamedFrom" style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-placeholder)">as {{ c.renamedFrom }}</span>
                  </div>
                  <div v-if="fh.empty" style="padding:12px 0;font-size:.7rem;color:var(--om-text-muted)">No commits touched this file.</div>
                </div>
              </template>
            </template>
            <div v-else-if="fl.isDeps && S.fsel && fd.analysed" data-test="fl-deps" style="display:flex;flex-direction:column;gap:14px">
              <div style="display:flex;justify-content:flex-end">
                <button data-test="fl-deps-diagram" class="om-btn om-btn--secondary" title="Open this file's imports and importers as a diagram (Diagrams → Import neighbourhood)" @click="openDepsDiagram"><span class="mdi mdi-graph-outline"></span>Open as diagram</button>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Imports · {{ fd.imports.length.toLocaleString() }}</span>
                <div v-for="i in fd.imports" :key="i.key" data-test="fl-dep-import" :data-path="i.path" @click="i.pick" :title="i.tip" v-hover="'border-color:var(--om-border-hover)'" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;background:var(--om-card);border:1px solid var(--om-border);cursor:pointer">
                  <div style="display:flex;flex-direction:column;flex:1;min-width:0"><span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ i.name }}</span><span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ i.path }}</span></div>
                  <OmBadge v-if="i.cycle" kind="flag" tone="red" icon="sync">CYCLE</OmBadge>
                </div>
                <span v-if="!fd.imports.length" style="font-size:.7rem;color:var(--om-text-muted)">No imports of other files in this repository.</span>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px">
                <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Imported By · {{ fd.importers.length.toLocaleString() }}</span>
                <div v-for="i in fd.importers" :key="i.key" data-test="fl-dep-importer" :data-path="i.path" @click="i.pick" :title="i.tip" v-hover="'border-color:var(--om-border-hover)'" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;background:var(--om-card);border:1px solid var(--om-border);cursor:pointer">
                  <span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ i.path }}</span>
                  <OmBadge v-if="i.cycle" kind="flag" tone="red" icon="sync">CYCLE</OmBadge>
                </div>
                <span v-if="!fd.importers.length" style="font-size:.7rem;color:var(--om-text-muted)">No importers: no other file in this repository imports this one.</span>
              </div>
            </div>
            <FlowsPanel v-else-if="fl.isFlows && S.fsel" :path="S.fsel" />
            <div v-else-if="fl.isSummary && S.fsel" data-test="fl-summary" style="display:flex;flex-direction:column;gap:8px">
              <span v-if="fileModule" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Module · <span style="font-family:var(--font-mono);text-transform:none;letter-spacing:0">{{ fileModule }}</span></span>
              <ModuleSummaryBlock :module-path="loading ? null : fileModule" />
            </div>
            <div v-else style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:28px 12px;text-align:center">
              <span class="mdi mdi-flask-empty-outline" style="font-size:1.4rem;color:var(--om-text-placeholder)"></span>
              <span style="font-size:.8rem;color:var(--om-text-strong)">{{ NOT_YET }}</span>
              <span style="font-size:.7rem;color:var(--om-text-muted);line-height:1.5">{{ fl.panelHint }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
    <ExternalLinkDialog v-if="externalUrl" :url="externalUrl" @confirm="confirmExternal" @cancel="cancelExternal" />
  </div>
</template>
