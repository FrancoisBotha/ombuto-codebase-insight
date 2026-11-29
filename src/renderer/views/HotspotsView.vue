<script setup>
// Hotspots screen (prototype lines 394–496; logic in more() "// hotspots").
// Real data (epic 3 FR-020, FR-021): the treemap (area = LOC, colour = the
// selected metric), folder frames, legend and ranked list come from the
// hotspots:summary IPC query for HEAD; the inspector's cells and 26-week change
// timeline from hotspots:file-timeline for the selected file. Open File goes to
// Files. Fix commits are detected from commit subjects (a heuristic; the cells'
// tooltip lists the keywords).
// Without git history (shallow clone, unreadable history; epic 3 FR-023, from
// history:status or the summary's historyAvailable) the screen and the
// inspector's change timeline say "History unavailable" with the reason, the
// history metrics are disabled, and the ranking falls back to Complexity (the
// stored metric choice is kept for when history returns).
// Ownership (epic 4 FR-026): the Ownership metric ranks and recolours the
// treemap from the summary; the inspector's Authors, Top owner and Bus factor
// cells and Top Authors bars come from hotspots:file-ownership (git blame at
// HEAD). Without history they say "History unavailable"; for a file that was
// not blamed, "—" (src/renderer/lib/ownershipModel.js).
// Identities (AUTHID-011, epic 46 FR-229): Top Authors lists the human
// identities with their merged line share (hover: the member records), then
// bots and agents, badged "Bot" / "AI agent", under "Automation". A file with
// bus factor 0 reads "No human owner". "Machine-authored: N%" and, when
// non-zero, "Agent-assisted: N%" sit under the bars.
// "Changes Together With" (epic 6 FR-040) comes from hotspots:cochange: the
// files that change with the selected one, with a coupling score (confidence)
// and a NO IMPORT tag on pairs that don't import each other; a row opens that
// file in Files.
// Explain This Hotspot (epic 12 FR-076, FR-081, NFR-021): the inspector button
// and ⌘E / Ctrl+E (or explain: 'request' in the store, from the command palette
// or ⌘E on another screen) ask the guarded AI service to explain the selected
// file. The AI block runs idle → loading → result (src/renderer/lib/
// explainModel.js): the explanation, its 💡 suggestion line and an AI label
// with provider, model, commit and date. A stored explanation shows on
// (re)select without an AI request; Regenerate replaces it. Guard blocks,
// cancels and provider errors show inline. The computed ranking reason
// (report_hotspot.reason) and the metric cells sit outside the AI block and are
// never replaced by AI text.
// The period select (epic 14 FR-092, TREND-007) is bound to the analysed
// history window (history:status historySince): periods older than
// raw_snapshot.history_since are disabled, and a chosen period re-ranks with
// churn and fix commits counted from its start (lib/historyWindowModel.js).
// Flow reach (epic 27 FR-170, FLOW-005): when flow:reach-list answers, Top
// Files gains a sortable "Flow reach" column (production entry points reached
// through strong call edges, of the total, with a small bar), a breakdown
// tooltip by kind with the name-only (weak) count, a chokepoint mark, an
// untested mark (has_test = 0) and a "Chokepoints only" filter
// (lib/flowReachModel.js). The sort (S.hsSort) and the filter (S.hsChoke) are
// location state, so Back / Forward restore them.
// Include test files (SCORE-007, epic 50 FR-248): the ranking and treemap hold
// source files by default; the toggle (S.hsTests) reloads them with
// includeTests so test files are ranked too. Kept while the repository stays
// open (repo-keyed state, cleared on a switch).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import {
  fetchHotspots, fetchFileTimeline, fetchFileOwnership, fetchHistoryStatus, fetchCochange,
  fetchExplanation, generateExplanation, regenerateExplanation, fetchFlowReachList,
} from '../data/insightData.js';
import { flowReachCell, rankHotspotRows } from '../lib/flowReachModel.js';
import { cochangeRows } from '../lib/structureModel.js';
import {
  HOTSPOT_VIEW_METRICS, buildHotspotTreemap, formatCodeAge, formatMetricValue, resolveHotspotMetric,
} from '../lib/hotspotTreemap.js';
import { HISTORY_UNAVAILABLE, historyUnavailable } from '../lib/historyModel.js';
import { periodOptions, clampPeriod, periodSince, periodLabel } from '../lib/historyWindowModel.js';
import { machineShareLines, ownerGroups, ownershipCells } from '../lib/ownershipModel.js';
import { EXPLAIN_REQUEST, createHotspotExplainer, explainBlock, isExplainShortcut } from '../lib/explainModel.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import HistoryUnavailable from '../components/HistoryUnavailable.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import OriginNote from '../components/OriginNote.vue';

const NO_HISTORY = HISTORY_UNAVAILABLE;
const DASH = '—';
const RANK_LIMIT = 10;
/** The one metric that needs no git history: the fallback ranking. */
const COMPLEXITY = HOTSPOT_VIEW_METRICS.find((x) => x.id === 'cx');
/** Inspector cell label → glossary metric id (HELP-004). */
const CELL_METRICS = Object.freeze({
  Churn: 'churn', Complexity: 'complexity', Lines: 'lines_of_code', 'Code age': 'code_age', Authors: 'author_count',
  'Top owner': 'top_owner_share', 'Fix commits': 'bug_fixes', 'Bus factor': 'bus_factor', 'Fix ratio': 'fix_ratio',
});

const store = useInsightStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const res = ref(null);
const loading = ref(true);
const status = ref(null);

// History is off when history:status says so, or when the summary reports no
// history (no status bridge, or status not yet analysed). Unknown ≠ off.
const statusIssue = computed(() => historyUnavailable(status.value));
const historyOff = computed(() => !!statusIssue.value || res.value?.historyAvailable === false);
const issue = computed(() =>
  statusIssue.value ?? (historyOff.value ? historyUnavailable({ available: false, reason: null, message: null }) : null));

const metric = computed(() => (historyOff.value ? COMPLEXITY : resolveHotspotMetric(S.metric)));

// The period select, bound to the analysed history window.
const period = ref('all');
const headAt = computed(() => status.value?.headCommittedAt ?? res.value?.headCommittedAt ?? null);
const periods = computed(() => periodOptions({ historySince: status.value?.historySince ?? null, headCommittedAt: headAt.value }));
const activePeriod = computed(() => (historyOff.value ? 'all' : clampPeriod(period.value, periods.value)));
const periodText = computed(() => periodLabel(activePeriod.value, periods.value));
const pickPeriod = (e) => { period.value = e.target.value; };

let seq = 0;
let requested = null;
let requestedSince = null;
let requestedTests = false;

/** "Include test files" (S.hsTests): off unless set. */
const includeTests = computed(() => S.hsTests === true);
const toggleTests = () => store.setState({ hsTests: !includeTests.value });

async function load() {
  const s = ++seq;
  const key = metric.value.key;
  const since = periodSince(activePeriod.value, headAt.value);
  requested = key;
  requestedSince = since;
  const withTests = includeTests.value;
  requestedTests = withTests;
  const options = { metric: key };
  if (since !== null) options.since = since;
  if (withTests) options.includeTests = true;
  let r = null;
  try {
    r = await fetchHotspots(options);
  } catch {
    r = null;
  }
  if (s !== seq) return;
  res.value = r;
  loading.value = false;
}

const files = computed(() => res.value?.files ?? []);
const selPath = computed(() => {
  const fs = files.value;
  if (fs.some((f) => f.path === S.sel)) return S.sel;
  return fs[0]?.path ?? null;
});

const tl = ref(null);
let tlSeq = 0;
async function loadTimeline(p) {
  const s = ++tlSeq;
  if (!p) {
    tl.value = null;
    return;
  }
  let r = null;
  try {
    r = await fetchFileTimeline(p);
  } catch {
    r = null;
  }
  if (s === tlSeq) tl.value = r;
}

// The selected file's line ownership (Authors, Top owner, Bus factor, Top Authors).
const own = ref(null);
let ownSeq = 0;
async function loadOwnership(p) {
  const s = ++ownSeq;
  if (!p) {
    own.value = null;
    return;
  }
  let r = null;
  try {
    r = await fetchFileOwnership(p);
  } catch {
    r = null;
  }
  if (s === ownSeq) own.value = r;
}

// The selected file's co-change partners ("Changes Together With", epic 6).
const co = ref(null);
let coSeq = 0;
async function loadCochange(p) {
  const s = ++coSeq;
  if (!p) {
    co.value = null;
    return;
  }
  const r = await fetchCochange(p);
  if (s === coSeq) co.value = r;
}

// The selected file's AI explanation (Explain This Hotspot).
const ex = ref({ path: null, status: 'idle', explanation: null, error: null });
const explainer = createHotspotExplainer({
  fetchCached: (p) => fetchExplanation('hotspot', p),
  generate: (p) => generateExplanation('hotspot', p),
  regenerate: (p) => regenerateExplanation('hotspot', p),
  onChange: (s) => { ex.value = s; },
});
const explainSelected = () => { if (selPath.value && explainer.state.path === selPath.value) explainer.explain(); };
const regenerateSelected = () => { if (selPath.value && explainer.state.path === selPath.value) explainer.regenerate(); };

// ⌘E on another screen or the command palette leave explain: 'request' in
// the store; run it once the selected file is known.
function takeRequest() {
  if (S.explain !== EXPLAIN_REQUEST || !selPath.value) return;
  store.setState({ explain: 'idle' });
  explainSelected();
}

function onKey(e) {
  if (!isExplainShortcut(e)) return;
  e.preventDefault();
  explainSelected();
}

let started = false;
watch(() => metric.value.key, (key) => { if (started && key !== requested) load(); });
watch(activePeriod, (p) => { if (started && periodSince(p, headAt.value) !== requestedSince) load(); });
watch(includeTests, (on) => { if (started && on !== requestedTests) load(); });
watch(selPath, (p) => { explainer.select(p); loadTimeline(p); loadOwnership(p); loadCochange(p); takeRequest(); });
watch(() => S.explain, takeRequest);
onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
// Flow reach for the Top Files column (null: not available, no column).
const flow = ref(null);
onMounted(async () => {
  const r = await fetchFlowReachList().catch(() => null);
  flow.value = r && Array.isArray(r.files) ? r : null;
});
const flowByPath = computed(() => new Map((flow.value?.files ?? []).map((f) => [f.path, f])));
const flowSort = computed(() => (flow.value && S.hsSort === 'flow' ? 'flow' : 'metric'));
const chokeOnly = computed(() => !!flow.value && S.hsChoke === true);
const sortBy = (key) => store.setState({ hsSort: key });
const toggleChoke = () => store.setState({ hsChoke: !chokeOnly.value });

onMounted(async () => {
  // Read the history status first so a history-less repo is queried by
  // complexity straight away rather than ranked by a null metric.
  status.value = await fetchHistoryStatus();
  started = true;
  load();
});

const select = (p) => store.setState({ sel: p, explain: 'idle' });
/** Changes Together With → Open as diagram: the selected file's co-change graph (epic 17, CDIAG-010). */
const openCochangeDiagram = () => { if (selPath.value) store.openDiagram('cochange', { kind: 'file', path: selPath.value }); };

// --- view model -------------------------------------------------------------------

const num = (v) => Number(v).toLocaleString();
const month = (t) => new Date(t * 1000).toLocaleString('en', { month: 'short', timeZone: 'UTC' });

// The AI block (idle → loading → result, plus an inline error).
const ai = computed(() => ({ ...explainBlock(ex.value), explain: explainSelected, regenerate: regenerateSelected }));

const hs = computed(() => {
  const R = res.value;
  const m = metric.value;
  const off = historyOff.value;
  const history = !!R?.historyAvailable && !off;
  const keywords = R?.fixKeywords ?? [];
  const fixTip =
    'Heuristic: a commit counts as a fix when its subject contains one of these words ' +
    '(whole word, any case): ' + keywords.join(', ');

  const metricTabs = HOTSPOT_VIEW_METRICS.map((x) => {
    const needsHistory = off && !x.disabled && x.id !== COMPLEXITY.id;
    const disabled = !!x.disabled || needsHistory;
    const on = !disabled && x.id === m.id;
    return {
      id: x.id, label: x.label, disabled,
      // The glossary tooltip explains the metric (HELP-004); a disabled tab
      // also keeps a native title with the reason.
      metric: x.key,
      note: x.disabled ? x.note : needsHistory ? NO_HISTORY : '',
      title: x.disabled ? x.note : needsHistory ? `${x.label}: ${NO_HISTORY}` : null,
      bg: on ? 'var(--om-card-raised)' : 'transparent',
      fg: on ? 'var(--om-mint)' : 'var(--om-text-muted)',
      pick: () => { if (!disabled) store.setState({ metric: x.id }); },
    };
  });

  const base = {
    metricTabs, metricLabel: m.label, metricKey: m.key, lo: m.lo, hi: m.hi,
    loading: loading.value && !R, has: files.value.length > 0, history,
    issue: issue.value,
  };
  if (!base.has) return base;

  const tm = buildHotspotTreemap({ files: files.value, metric: m, sel: selPath.value, theme: store.theme, W: 1000, H: 620, onPick: select });
  const F = flow.value;
  const rows = rankHotspotRows(files.value, flowByPath.value, { sort: flowSort.value, chokepoints: chokeOnly.value });
  const ranked = rows.slice(0, RANK_LIMIT).map((f, i) => ({
    key: f.path, rank: i + 1, path: f.path, val: formatMetricValue(m, f), on: f.path === selPath.value,
    flow: F ? flowReachCell(flowByPath.value.get(f.path) ?? null, { hasTest: f.hasTest ?? null, totalProd: F.totalProd, totalTest: F.totalTest }) : null,
    pick: () => select(f.path),
  }));
  const flowCols = F ? {
    sort: flowSort.value,
    chokeOnly: chokeOnly.value,
    note: chokeOnly.value
      ? (rows.length ? `${num(rows.length)} chokepoint ${rows.length === 1 ? 'file' : 'files'}` : 'No chokepoint files')
      : '',
  } : null;

  const sf = files.value.find((f) => f.path === selPath.value);
  const T = tl.value && tl.value.path === selPath.value ? tl.value : null;
  const hasHist = !off && (T ? T.historyAvailable : history);
  const hv = (v, fmt = num) => (!hasHist ? NO_HISTORY : v === null || v === undefined ? DASH : fmt(v));
  const src = T ?? sf;
  const O = own.value && own.value.path === selPath.value ? own.value : null;
  const ownOff = off || O?.historyAvailable === false;
  const [authorsCell, ownerCell, busCell] = ownershipCells(O, { historyOff: ownOff })
    .map(({ missing, ...c }) => ({ ...c, small: missing }));
  // The timeline query covers the whole window; within a period the ranking's
  // own (period) churn and fix commits are shown instead.
  const windowed = activePeriod.value !== 'all' ? sf : src;
  const cells = [
    { k: 'Churn', v: hv(windowed.churnCommits), u: `commits · ${periodText.value}` },
    { k: 'Complexity', v: num(src.complexitySum), u: 'cyclomatic' },
    { k: 'Lines', v: num(src.loc), u: 'LOC' },
    { k: 'Code age', v: hv(src.codeAgeDays, formatCodeAge), u: 'since last change' },
    authorsCell,
    ownerCell,
    { k: 'Fix commits', v: hv(windowed.fixCommits), u: 'heuristic', tip: fixTip },
    busCell,
    {
      k: 'Fix ratio',
      v: T ? hv(T.fixRatio, (r) => Math.round(r * 100) + '%') : hasHist ? DASH : NO_HISTORY,
      u: 'heuristic · of all changes', tip: fixTip,
    },
  ].map((c) => {
    const small = c.small || c.v === NO_HISTORY;
    return { ...c, small, metric: CELL_METRICS[c.k] ?? null, value: small ? null : c.v };
  });

  // Top Authors: human identities, then bots and agents under Automation,
  // when blamed; "History unavailable" without history; "—" when the file was
  // not blamed or its ownership is unknown; "No human owner" for bus factor 0.
  const groups = ownerGroups(O, { historyOff: ownOff });
  const authorsIssue = ownOff ? (off ? issue.value : historyUnavailable({ available: false, reason: null, message: null })) : null;
  const authorsNote = authorsIssue || groups.humans.length || groups.automation.length || groups.noHumanOwner ? '' : DASH;

  let timeline = null;
  let months = [];
  if (hasHist && T?.timeline) {
    const mx = Math.max(1, ...T.timeline.map((w) => w.commits));
    timeline = T.timeline.map((w) => ({
      h: ((w.commits / mx) * 100).toFixed(0) + '%',
      bg: w.commits ? 'var(--om-teal)' : 'var(--om-border)',
      tip: `${w.commits} ${w.commits === 1 ? 'commit' : 'commits'} · week of ${new Date(w.weekStart * 1000).toISOString().slice(0, 10)}`,
    }));
    months = [0, 8, 17, T.timeline.length - 1].map((i) => month(T.timeline[i].weekEnd));
  }

  // Changes Together With: partners by coupling score (confidence), NO IMPORT
  // on pairs without an import edge. Without history: "History unavailable";
  // no answer yet (no bridge, query failed): "Not analysed yet".
  const C = co.value && co.value.path === sf.path ? co.value : null;
  const cochange = off ? [] : cochangeRows(C).map((r) => ({ ...r, pick: () => store.openFileAt(r.path) }));
  const cochangeNote = off || cochange.length ? '' : C ? 'No files changed together with this file.' : 'Not analysed yet';

  return {
    ...base,
    tm, ranked, flowCols,
    rankCols: F ? '28px minmax(0,1fr) auto 118px' : '28px minmax(0,1fr) auto',
    cochange,
    cochangeIssue: off ? issue.value : null,
    cochangeNote,
    shownNote: tm.shown < tm.total ? `Showing the ${num(tm.shown)} largest of ${num(tm.total)} files` : '',
    f: { name: sf.path.split('/').pop(), path: sf.path, rank: `#${sf.rank} · ${m.label}` },
    cells,
    authors: groups.humans,
    automation: groups.automation,
    automationLabel: groups.automationLabel,
    noHumanOwner: groups.note,
    machine: machineShareLines(O, { historyOff: ownOff }),
    authorsIssue,
    authorsNote,
    timeline,
    // The inspector timeline's "History unavailable" reason: the screen's
    // issue, or the not-analysed copy when only this file's query says so.
    timelineIssue: timeline ? null : off ? issue.value
      : T ? historyUnavailable({ available: false, reason: null, message: null }) : null,
    months,
    // The computed ranking reason (report_hotspot.reason): shown apart from the AI block.
    reason: sf.reason || '',
    openFile: () => store.openFileAt(sf.path),
    askFile: () => store.askAbout(sf.path),
  };
});
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Hotspots &amp; History</div>
      <div data-test="hs-subtitle" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Area = <MetricTip data-test="hs-tip" metric="lines_of_code">lines of code</MetricTip> · colour = <MetricTip data-test="hs-tip" :metric="hs.metricKey">{{ hs.metricLabel }}</MetricTip> · {{ periodText }}</div>
      <OriginNote :kind="hs.metricKey === 'ownership' ? 'ownership' : 'history'" />
    </div>
    <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
      <MetricTip v-for="m in hs.metricTabs" :key="m.id" :metric="m.metric" :note="m.note" placement="bottom"><button data-test="hs-metric" :data-metric="m.id" :disabled="m.disabled" :title="m.title" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.74rem', fontWeight: 500, padding: '5px 10px', borderRadius: '4px', cursor: m.disabled ? 'not-allowed' : 'pointer', opacity: m.disabled ? 0.45 : 1, background: m.bg, color: m.fg, whiteSpace: 'nowrap' }">{{ m.label }}</button></MetricTip>
    </div>
    <button data-test="hs-include-tests" type="button" :aria-pressed="String(includeTests)" title="Rank test files too (by default the ranking and the map hold source files only)" @click="toggleTests" :style="{ display: 'flex', alignItems: 'center', gap: '4px', border: '1px solid ' + (includeTests ? 'var(--om-mint)' : 'var(--om-border)'), borderRadius: '999px', background: includeTests ? 'var(--om-mint-tint)' : 'transparent', color: includeTests ? 'var(--om-mint)' : 'var(--om-text-muted)', padding: '3px 10px', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' }"><span :class="['mdi', includeTests ? 'mdi-checkbox-marked-outline' : 'mdi-checkbox-blank-outline']"></span>Include test files</button>
    <select data-period-select class="om-select om-select--md" aria-label="Period" :value="activePeriod" :disabled="!!hs.issue" :title="hs.issue ? NO_HISTORY : 'Count churn and fix commits from this date (inside the analysed history window)'" @change="pickPeriod">
      <option v-for="o in periods" :key="o.value" :value="o.value" :disabled="o.disabled" :title="o.title">{{ o.label }}</option>
    </select>
  </div>
  <div v-if="hs.issue" data-test="hs-no-history" data-hotspots-history style="padding:6px 20px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:2px;flex-shrink:0">
    <HistoryUnavailable compact :title="hs.issue.title" :reason="hs.issue.reason" />
    <span style="font-size:.7rem;color:var(--om-text-muted)">Churn, code age, ownership and bug fixes need the repository's git history. Ranking by complexity only.</span>
  </div>
  <div v-if="!hs.has" data-test="hs-empty" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px;font-size:.85rem;color:var(--om-text-muted)">
    <span v-if="hs.loading"><span class="mdi mdi-loading mdi-spin"></span> Loading hotspots…</span>
    <span v-else>No analysed files yet. Open a repository and let indexing finish.</span>
  </div>
  <div v-else style="flex:1;min-height:0;display:flex">
    <div style="flex:1;min-width:0;display:flex;flex-direction:column;padding:14px 16px;gap:10px">
      <div style="flex:1;min-height:0;position:relative;background:var(--om-inset);border-radius:6px;overflow:hidden">
        <div v-for="d in hs.tm.dirs" :key="'d' + d.label" data-test="hs-dir" :title="d.label" :style="{ position: 'absolute', left: d.l, top: d.t, width: d.w, height: d.h, boxSizing: 'border-box', border: '1px solid var(--om-border)', padding: '2px 6px', fontFamily: 'var(--font-mono)', fontSize: '.62rem', fontWeight: 500, color: 'var(--om-text-label)', textTransform: 'uppercase', letterSpacing: '.04em', overflow: 'hidden', whiteSpace: 'nowrap' }">{{ d.label }}</div>
        <div v-for="c in hs.tm.cells" :key="c.key" data-test="hs-tile" :data-path="c.key" @click="c.pick" :title="c.tip" v-hover="'filter:brightness(1.18)'" :style="{ position: 'absolute', left: c.l, top: c.t, width: c.w, height: c.h, background: c.bg, color: c.fg, boxShadow: c.ring, zIndex: c.z, boxSizing: 'border-box', border: '1px solid var(--om-inset)', padding: '4px 6px', overflow: 'hidden', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '1px', transition: 'filter .12s' }">
          <span style="font-family:var(--font-mono);font-size:.68rem;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ c.name }}</span>
          <span style="font-family:var(--font-mono);font-size:.6rem;opacity:.8;white-space:nowrap">{{ c.val }}</span>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:14px;font-size:.68rem;color:var(--om-text-muted)">
        <div data-test="hs-legend" style="display:flex;align-items:center;gap:3px"><span style="margin-right:4px">{{ hs.lo }}</span><span v-for="(c, i) in hs.tm.legend" :key="i" :style="{ width: '18px', height: '8px', borderRadius: '2px', background: c }"></span><span style="margin-left:4px">{{ hs.hi }}</span></div>
        <span v-if="hs.shownNote">{{ hs.shownNote }}</span>
        <span style="margin-left:auto">Click a tile to inspect</span>
      </div>
      <div style="flex-shrink:0;max-height:190px;overflow:auto;border:1px solid var(--om-border);border-radius:6px;background:var(--om-surface)">
        <div style="display:flex;align-items:center;gap:10px;padding:6px 10px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);border-bottom:1px solid var(--om-border)">
          <MetricTip data-test="hs-panel-title" :metric="hs.metricKey" placement="bottom">Top Files · {{ hs.metricLabel }}</MetricTip>
          <template v-if="hs.flowCols">
            <span v-if="hs.flowCols.note" data-test="hs-choke-note" style="margin-left:auto;font-weight:400;text-transform:none;letter-spacing:0">{{ hs.flowCols.note }}</span>
            <button data-test="hs-choke-filter" type="button" :aria-pressed="String(hs.flowCols.chokeOnly)" title="Show only files that are a chokepoint for at least one entry point" @click="toggleChoke" :style="{ marginLeft: hs.flowCols.note ? '0' : 'auto', display: 'flex', alignItems: 'center', gap: '4px', border: '1px solid ' + (hs.flowCols.chokeOnly ? 'var(--om-mint)' : 'var(--om-border)'), borderRadius: '999px', background: hs.flowCols.chokeOnly ? 'var(--om-mint-tint)' : 'transparent', color: hs.flowCols.chokeOnly ? 'var(--om-mint)' : 'var(--om-text-muted)', padding: '1px 8px', fontFamily: 'inherit', fontSize: '.62rem', fontWeight: 500, textTransform: 'none', letterSpacing: 0, cursor: 'pointer' }"><span class="mdi mdi-source-branch-sync"></span>Chokepoints only</button>
          </template>
        </div>
        <div v-if="hs.flowCols" data-test="hs-rank-head" :style="{ display: 'grid', gridTemplateColumns: hs.rankCols, gap: '8px', alignItems: 'center', padding: '3px 10px', fontSize: '.58rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--om-text-muted)', borderBottom: '1px solid var(--om-border)' }">
          <span style="text-align:right">#</span>
          <span>File</span>
          <button data-test="hs-metric-head" type="button" :aria-sort="hs.flowCols.sort === 'metric' ? 'descending' : 'none'" :title="'Sort by ' + hs.metricLabel" @click="sortBy('metric')" :style="{ border: 'none', background: 'none', padding: 0, font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', cursor: 'pointer', color: hs.flowCols.sort === 'metric' ? 'var(--om-text-strong)' : 'inherit' }">{{ hs.metricLabel }}<span v-if="hs.flowCols.sort === 'metric'" class="mdi mdi-arrow-down"></span></button>
          <button data-test="hs-flow-head" type="button" :aria-sort="hs.flowCols.sort === 'flow' ? 'descending' : 'none'" title="Sort by Flow reach" @click="sortBy('flow')" :style="{ border: 'none', background: 'none', padding: 0, font: 'inherit', textTransform: 'inherit', letterSpacing: 'inherit', textAlign: 'left', cursor: 'pointer', color: hs.flowCols.sort === 'flow' ? 'var(--om-text-strong)' : 'inherit' }"><MetricTip metric="flow_reach" placement="bottom">Flow reach</MetricTip><span v-if="hs.flowCols.sort === 'flow'" class="mdi mdi-arrow-down"></span></button>
        </div>
        <div v-for="r in hs.ranked" :key="r.key" data-test="hs-rank" :data-path="r.path" @click="r.pick" v-hover="'background:var(--om-card-raised)'" :style="{ display: 'grid', gridTemplateColumns: hs.rankCols, gap: '8px', alignItems: 'center', padding: '4px 10px', fontSize: '.72rem', cursor: 'pointer', background: r.on ? 'var(--om-card-raised)' : 'transparent' }">
          <span style="font-family:var(--font-mono);color:var(--om-text-muted);text-align:right">{{ r.rank }}</span>
          <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.path }}</span>
          <span style="font-family:var(--font-mono);color:var(--om-text-strong)">{{ r.val }}</span>
          <span v-if="r.flow" data-test="hs-flow" :data-value="r.flow.value" style="display:flex;align-items:center;gap:5px;min-width:0">
            <MetricTip metric="flow_reach" :note="r.flow.tip" placement="top" style="display:flex;align-items:center;gap:5px;min-width:0">
              <span style="font-family:var(--font-mono);color:var(--om-text-strong);white-space:nowrap">{{ r.flow.text }}</span>
              <span style="width:28px;height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden;flex-shrink:0"><span data-test="hs-flow-bar" :style="{ display: 'block', height: '100%', width: r.flow.bar, background: 'var(--om-teal)' }"></span></span>
            </MetricTip>
            <MetricTip v-if="r.flow.chokepoint" metric="chokepoint" :note="r.flow.chokepointTip" placement="top"><span data-test="hs-chokepoint" class="mdi mdi-source-branch-sync" style="color:var(--om-warning)"></span></MetricTip>
            <span v-if="r.flow.untested" data-test="hs-untested" class="mdi mdi-test-tube-off" :title="r.flow.untestedTip" style="color:var(--om-danger)"></span>
          </span>
        </div>
        <div v-if="hs.flowCols && hs.flowCols.chokeOnly && !hs.ranked.length" data-test="hs-choke-empty" style="padding:8px 10px;font-size:.72rem;color:var(--om-text-muted)">No file is a chokepoint for any entry point.</div>
      </div>
    </div>
    <div style="width:340px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);overflow:auto;display:flex;flex-direction:column">
      <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="mdi mdi-file-code-outline" style="color:var(--om-text-muted)"></span>
          <span style="font-family:var(--font-mono);font-size:.9rem;font-weight:500;color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis">{{ hs.f.name }}</span>
          <OmBadge kind="flag" tone="neutral">{{ hs.f.rank }}</OmBadge>
        </div>
        <span data-test="hs-inspector-path" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);word-break:break-all">{{ hs.f.path }}</span>
        <div v-if="hs.reason" data-test="hs-reason" title="Ranking reason, computed from the metrics (not AI)" style="display:flex;gap:6px;font-size:.72rem;line-height:1.45;color:var(--om-text-value)"><span class="mdi mdi-calculator-variant-outline" style="color:var(--om-text-muted)"></span><span>{{ hs.reason }}</span></div>
        <div style="display:flex;gap:6px">
          <OmButton variant="secondary" icon="file-eye-outline" @click="hs.openFile">Open File</OmButton>
          <OmButton variant="ghost" icon="chat-question-outline" @click="hs.askFile">Ask</OmButton>
        </div>
      </div>
      <div style="padding:12px 16px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 8px;border-bottom:1px solid var(--om-border)">
        <div v-for="m in hs.cells" :key="m.k" data-test="hs-cell" :data-key="m.k" style="display:flex;flex-direction:column;gap:1px;min-width:0">
          <MetricTip :metric="m.metric" :value="m.value" :note="m.tip || ''" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap">{{ m.k }}<span v-if="m.tip" class="mdi mdi-information-outline" style="margin-left:3px"></span></MetricTip>
          <span :title="m.small ? m.k + ': ' + m.v : undefined" :style="{ fontFamily: 'var(--font-mono)', fontSize: m.small ? '.68rem' : '.95rem', color: m.small ? 'var(--om-text-muted)' : 'var(--om-text-strong)' }">{{ m.v }}</span>
          <span style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ m.u }}</span>
        </div>
      </div>
      <div data-test="hs-timeline" data-timeline style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
        <MetricTip data-test="hs-panel-title" metric="change_timeline" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Change Timeline · 26 Weeks</MetricTip>
        <template v-if="hs.timeline">
          <div style="height:46px;display:flex;align-items:flex-end;gap:2px">
            <div v-for="(w, i) in hs.timeline" :key="i" data-test="hs-week" data-week :title="w.tip" :style="{ flex: 1, height: w.h, minHeight: '2px', background: w.bg, borderRadius: '1px' }"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:.58rem;color:var(--om-text-placeholder)"><span v-for="(mo, i) in hs.months" :key="i">{{ mo }}</span></div>
        </template>
        <HistoryUnavailable v-else-if="hs.timelineIssue" compact :title="hs.timelineIssue.title" :reason="hs.timelineIssue.reason" />
        <span v-else style="font-size:.72rem;color:var(--om-text-muted)">Loading…</span>
      </div>
      <div data-test="hs-authors" style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:7px">
        <MetricTip data-test="hs-panel-title" metric="author_count" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Top Authors</MetricTip>
        <span v-if="hs.noHumanOwner" data-test="hs-no-human-owner" title="No human owns a line of this file: every blamed line was last written by a bot or AI agent" style="font-size:.72rem;color:var(--om-warning)">{{ hs.noHumanOwner }}</span>
        <div v-for="a in hs.authors" :key="a.key" data-test="hs-author" :data-kind="a.kind" :title="a.tip" style="display:grid;grid-template-columns:90px minmax(0,1fr) 34px;gap:8px;align-items:center;font-size:.72rem">
          <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ a.name }}</span>
          <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div data-test="hs-author-bar" :style="{ height: '100%', width: a.w, background: 'var(--om-blue)' }"></div></div>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ a.pct }}</span>
        </div>
        <template v-if="hs.automation && hs.automation.length">
          <span data-test="hs-automation" title="Bots and AI agents are listed but are never owners" style="margin-top:2px;font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">{{ hs.automationLabel }}</span>
          <div v-for="a in hs.automation" :key="a.key" data-test="hs-author" :data-kind="a.kind" :title="a.tip" style="display:grid;grid-template-columns:90px minmax(0,1fr) 34px;gap:8px;align-items:center;font-size:.72rem">
            <span style="display:flex;align-items:center;gap:4px;min-width:0"><span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ a.name }}</span></span>
            <div style="display:flex;align-items:center;gap:6px;min-width:0"><OmBadge data-test="hs-author-badge" kind="flag" :tone="a.badge.tone" :icon="a.badge.icon" :title="a.badge.tip">{{ a.badge.label }}</OmBadge><div style="flex:1;height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div data-test="hs-author-bar" :style="{ height: '100%', width: a.w, background: 'var(--om-text-muted)' }"></div></div></div>
            <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ a.pct }}</span>
          </div>
        </template>
        <div v-if="hs.machine && hs.machine.length" style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:.68rem;color:var(--om-text-value)">
          <MetricTip v-for="m in hs.machine" :key="m.k" metric="machine_authored" :note="m.tip"><span data-test="hs-machine">{{ m.text }}</span></MetricTip>
        </div>
        <HistoryUnavailable v-if="hs.authorsIssue" compact :title="hs.authorsIssue.title" :reason="hs.authorsIssue.reason" />
        <span v-else-if="hs.authorsNote" data-test="hs-authors-note" :title="hs.authorsNote === '—' ? 'No blame for this file (binary, generated, empty, or blame failed)' : undefined" style="font-size:.72rem;color:var(--om-text-muted)">{{ hs.authorsNote }}</span>
      </div>
      <div data-test="hs-cochange" style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <MetricTip data-test="hs-panel-title" metric="cochange_confidence" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Changes Together With</MetricTip>
          <button v-if="hs.cochange.length" data-test="hs-cochange-diagram" title="Open this file's co-change graph as a diagram (Diagrams → Co-change graph)" @click="openCochangeDiagram" v-hover="'color:var(--om-text-strong)'" style="display:flex;align-items:center;gap:4px;border:none;background:none;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-blue);cursor:pointer"><span class="mdi mdi-graph-outline"></span>Open as diagram</button>
        </div>
        <div v-for="c in hs.cochange" :key="c.key" data-test="hs-cochange-row" :data-path="c.path" @click="c.pick" :title="c.tip" v-hover="'color:var(--om-text-strong)'" style="display:flex;align-items:center;gap:8px;font-size:.72rem;cursor:pointer;padding:2px 0">
          <span style="font-family:var(--font-mono);color:var(--om-text-value);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.name }}</span>
          <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.dir }}</span>
          <span v-if="c.hidden" data-test="hs-no-import" title="These files change together but neither imports the other — hidden coupling" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;padding:0 5px;border-radius:999px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);white-space:nowrap">No import</span>
          <MetricTip metric="cochange_confidence" :value="c.score"><span data-test="hs-cochange-score" style="font-family:var(--font-mono);color:var(--om-teal)">{{ c.score }}</span></MetricTip>
        </div>
        <HistoryUnavailable v-if="hs.cochangeIssue" compact :title="hs.cochangeIssue.title" :reason="hs.cochangeIssue.reason" />
        <span v-else-if="hs.cochangeNote" data-test="hs-cochange-note" style="font-size:.72rem;color:var(--om-text-muted)">{{ hs.cochangeNote }}</span>
      </div>
      <div data-test="hs-explain" :data-state="ai.loading ? 'loading' : ai.done ? 'done' : 'idle'" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <template v-if="ai.idle">
          <button data-test="hs-explain-btn" data-action="generate" title="Generate an AI explanation of this hotspot (⌘E / Ctrl+E)" @click="ai.explain" v-hover="'border-style:solid'" style="display:flex;align-items:center;justify-content:center;gap:8px;padding:9px 12px;border-radius:6px;border:1px dashed var(--ai-line);background:var(--ai-bg);color:var(--ai);font-family:inherit;font-size:.82rem;font-weight:500;cursor:pointer">
            <span class="mdi mdi-creation"></span>Explain This Hotspot<span style="font-family:var(--font-mono);font-size:.62rem;opacity:.7;margin-left:4px">⌘E</span>
          </button>
          <span style="font-size:.65rem;color:var(--om-text-muted);text-align:center">No explanation yet. {{ ai.generateLabel }} sends the metrics above and code snippets to the active AI provider.</span>
        </template>
        <div v-if="ai.loading" data-test="hs-explain-loading" style="border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:6px;padding:12px;display:flex;align-items:center;gap:8px;font-size:.76rem;color:var(--ai)"><span class="mdi mdi-loading mdi-spin"></span>Reading the metrics and code of {{ hs.f.name }}…</div>
        <div v-if="ai.done" data-test="hs-explain-result" style="border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;align-items:center;gap:6px">
            <span style="display:flex;align-items:center;gap:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)"><span class="mdi mdi-creation"></span>Why this is risky · AI</span>
            <button data-test="hs-explain-regenerate" title="Ask again and replace this explanation" @click="ai.regenerate" v-hover="'color:var(--ai)'" style="margin-left:auto;display:flex;align-items:center;gap:3px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-text-muted);cursor:pointer"><span class="mdi mdi-refresh"></span>Regenerate</button>
          </div>
          <span data-test="hs-explain-text" style="font-size:.78rem;line-height:1.55;color:var(--om-text);text-wrap:pretty;white-space:pre-line">{{ ai.text }}</span>
          <div v-if="ai.suggestion" data-test="hs-explain-suggestion" style="display:flex;gap:6px;font-size:.74rem;line-height:1.45;color:var(--om-text-strong)"><span class="mdi mdi-lightbulb-on-outline" style="color:var(--ai)"></span><span>{{ ai.suggestion }}</span></div>
          <span data-test="hs-explain-meta" style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted)">{{ ai.meta.line }}</span>
          <span style="font-size:.62rem;color:var(--om-text-muted)">Based on computed metrics above · verify before acting</span>
        </div>
        <div v-if="ai.error" data-test="hs-explain-error" role="alert" style="display:flex;gap:6px;align-items:flex-start;padding:8px 10px;border-radius:6px;border:1px solid var(--ai-line);font-size:.72rem;line-height:1.45;color:var(--om-text-value)"><span class="mdi mdi-alert-circle-outline" style="color:var(--om-warning)"></span><span>{{ ai.error }}</span></div>
      </div>
    </div>
  </div>
</template>
