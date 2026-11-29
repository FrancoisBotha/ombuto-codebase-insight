<script setup>
// Code Quality screen (prototype `is.quality` block, lines 794–938) on real
// data (epic 7 FR-047, CQUAL-008): the stat strip and the Duplication, Dead
// Code, Type Safety, TODOs and Tests tabs with count pills, from the
// quality:* IPC queries (src/main/queries/qualityQueries.js) through the data
// seam. Every finding opens Files at its lines (store.openFileAt). Dead code
// is "likely" (static analysis can't see reflection, dynamic imports or
// framework entry points) with the possible-dynamic-use flag; TODOs aged two
// years or more are amber; untested files are listed by churn.
// States: loading (first fetch), unavailable (no repository / not analysed),
// loaded with a per-tab empty state when a tab has no findings.
// Staged loading (CQPERF-002, epic 24 FR-158): quality:stats goes first and
// draws the stat strip and the tab pills (their counts come from stats). Then
// each tab loads on its own, the active tab (qtab, restored by Back / Forward)
// first and the others one after another in the background. A tab still
// loading shows skeleton rows in its own layout; a tab whose query failed
// shows an error with Retry and never blocks the others. Before stats arrive
// the placeholder is a skeleton of the screen's layout.
// The Tests tab's "Test map" link (STAPI-009, epic 20 FR-143) opens the test
// map diagram for the current scope; this screen lists the whole repository,
// so that is the repository view (src/renderer/lib/stateTestApiModel.js).
// Row caps (CQPERF-004, epic 24): each list draws at most ROW_CAP rows at
// first, with "Show 100 more" and "Show all N" centred under its last row;
// they go when nothing more remains. A tab's lists start capped again whenever
// its data is replaced.
// Epic 40 (TSAFE-006): Type Safety notes that test files and Rust
// #[cfg(test)] modules are not checked and that each rule counts once per
// file toward the score; Tests lists the source files tested by inline tests
// (tagged "inline tests") under the untested ones.
// Duplication review (DUPACC-007, epic 38): the verified match kind (Exact,
// Structural, Changed literals or Evidence unavailable; no "Near", no Dice
// percentage), the shared token size apart from each location's line span,
// returned / total with the query cap, the analysis status, counters and
// reason, and how the detector is defined. "Compare" opens one side-by-side
// comparison under its row (one at a time): the group's stored pairs in a
// selector, each pair fetched on its own (quality:duplication-evidence, the
// stored source of the analysed revision, bounded by the query caps) and
// kept per revision key, so picking a pair again fetches nothing and nothing
// is retokenized. The list and the other tabs load exactly as before.
// Minimum similarity (AD_HOC-001): a visible threshold control (90% at first,
// "Reset to 90%" after a change, 0 for every stored group). main filters the
// full result set by each copy's similarity to the group's reference before
// the row limit, so a change re-queries the Duplication tab only. The list
// shows matching / total groups, what the filter hid, that the stat strip is
// unfiltered, each group's lowest shown similarity, each location's
// similarity (the reference labelled), and an empty state naming the filter.
// Kept results (CQPERF-003, FR-158): the last stats and tab rows live in the
// quality store keyed by repo + head SHA + finishing run, so a revisit with the
// same key draws at once and fetches nothing; with a new key the kept figures
// stay up with a right-aligned "Updating…" note until they are replaced.
// Anti-patterns (XLAP-021, epic 41 FR-210): its own panel under the stat strip,
// above the tabs (components/quality/AntipatternsPanel.vue). It reads the
// antipatterns:* queries itself, re-reads when the key changes, and draws
// nothing without them.
import { computed, markRaw, onMounted, reactive, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useQualityStore, qualityKey } from '../stores/qualityStore.js';
import {
  fetchQualityStats, fetchDuplication, fetchDuplicationEvidence, fetchDeadCode, fetchSmells, fetchDocsTodos, fetchUntestedFiles,
} from '../data/insightData.js';
import {
  qualityStatCells, qualityTabs, cloneRows, deadCodeRows, deadCodeGroups, deadCodeFileGroups, deadCodeCounts, deadReasonFilters,
  DEAD_CODE_EXCLUSIONS, SMELL_SECTION_NOTE, smellRows, todoRows, untestedRows, inlineTestedRows, testTiles,
  ROW_CAP, rowCap,
} from '../lib/qualityModel.js';
import { testMapEntryScope } from '../lib/stateTestApiModel.js';
import { duplicationSummary, duplicationExplanations, duplicationFilterSummary, comparisonView, evidenceKey } from '../lib/duplicationReview.js';
import { DEFAULT_MIN_SIMILARITY } from '../../shared/duplication/contract.js';
import { TEST_RATIO_LABEL, UNMAPPED_TEST_LABEL } from '../../shared/report/testMappingText.js';
import DuplicationCompare from '../components/quality/DuplicationCompare.vue';
import AntipatternsPanel from '../components/quality/AntipatternsPanel.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import { requestOpenAssumptions } from '../lib/helpEvents.js';

const store = useInsightStore();
const repo = useRepoStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const kept = useQualityStore();

// Minimum similarity of the Duplication list (AD_HOC-001): 90% at first, or
// the threshold the kept rows were fetched with (so they always agree). main
// filters the full result set with it before the row limit; 0 shows every
// stored group. Changing it re-queries the Duplication tab only.
const keptMin = kept.tabs.dup?.data?.filter;
const minSim = reactive({
  value: keptMin ? (keptMin.active ? keptMin.minSimilarity : 0) : DEFAULT_MIN_SIMILARITY,
  pending: false,
});

/** Tab key → its quality:* query. Order is the background loading order. */
const TAB_FETCH = {
  dup: () => fetchDuplication({ minSimilarity: minSim.value }), dead: fetchDeadCode, types: fetchSmells, docs: fetchDocsTodos, tests: fetchUntestedFiles,
};
const TAB_KEYS = Object.keys(TAB_FETCH);

// Kept results (CQPERF-003): every answer goes into the quality store under the
// key it was fetched for (repo id + head SHA + finishing run id). A slot whose
// key matches the current one is fresh and is never fetched again; a slot of
// an older key of the same repo stays on screen, with "Updating…" in the
// header, until its fresh answer replaces it. Answers for a key that is no
// longer current are discarded (the store refuses them, and so does `seq`).
const key = computed(() => qualityKey(repo));
const stats = computed(() => kept.stats?.data ?? null);
const loaded = computed(() => kept.stats !== null);
/** Per tab: { key, status: 'loading' | 'loaded' | 'error', data } as kept, or a loading slot. */
const tabData = computed(() =>
  Object.fromEntries(TAB_KEYS.map((k) => [k, kept.tabs[k] ?? { key: null, status: 'loading', data: null }])),
);
let seq = 0;

/**
 * Issue tab `k`'s query for key `K` unless it is fresh, failed (without `retry`) or in flight.
 * `force` re-queries a fresh tab (the Duplication threshold changed).
 */
function loadTab(k, K, retry = false, force = false) {
  if (K !== key.value) return Promise.resolve();
  const slot = kept.tabs[k];
  if (!force && slot?.key === K && (slot.status === 'loaded' || (slot.status === 'error' && !retry))) return Promise.resolve();
  const threshold = k === 'dup' ? minSim.value : null;
  const id = k === 'dup' ? `${K}|${k}|${threshold}` : `${K}|${k}`;
  if (kept.inflight.has(id)) return kept.inflight.get(id);
  // Keep the previous rows of the same repository on screen until the new ones arrive.
  if (!slot?.data) kept.putTab(K, k, { status: 'loading', data: null });
  const p = (async () => {
    let data = null;
    try {
      data = await TAB_FETCH[k]();
    } catch {
      data = null;
    }
    kept.inflight.delete(id);
    if (K !== key.value) return;
    // An answer for a threshold no longer selected is dropped; the newer query replaces it.
    if (k === 'dup' && threshold !== minSim.value) return;
    if (k === 'dup') minSim.pending = false;
    kept.putTab(K, k, data ? { status: 'loaded', data } : { status: 'error', data: null });
  })();
  kept.inflight.set(id, p);
  return p;
}

async function load() {
  const s = ++seq;
  const K = key.value;
  // A different repository never shows the previous one's figures.
  kept.begin(K, repo.repo?.repoId ?? null);
  if (kept.stats?.key !== K) {
    const id = `${K}|stats`;
    if (!kept.inflight.has(id)) {
      kept.inflight.set(id, fetchQualityStats().then((st) => {
        kept.inflight.delete(id);
        if (K === key.value) kept.putStats(K, st);
      }));
    }
    await kept.inflight.get(id);
    if (s !== seq || K !== key.value) return;
  }
  if (stats.value?.available !== true) return;
  // The active tab first, then the rest one at a time in the background.
  await loadTab(QT.value, K);
  for (const k of TAB_KEYS) {
    if (s !== seq || K !== key.value) return;
    await loadTab(k, K);
  }
}

onMounted(load);
// Re-read whenever the numbers could change: another repository, a new head,
// a run finishing (a re-analysis, the exclusions rebuild).
watch(key, () => load());

const state = computed(() => ({
  loading: !loaded.value,
  unavailable: loaded.value && stats.value?.available !== true,
  loaded: loaded.value && stats.value?.available === true,
}));
/** Kept figures of an older key are on screen while the fresh ones load. */
const updating = computed(() => {
  if (!loaded.value) return false;
  if (kept.stats.key !== key.value) return true;
  return state.value.loaded && kept.staleTabs(key.value).length > 0;
});

// --- view-model ----------------------------------------------------------------

const QT = computed(() => S.qtab || 'dup');
// Switching to a tab that has not been requested yet requests it now.
watch(QT, (k) => {
  if (state.value.loaded && TAB_FETCH[k]) loadTab(k, key.value);
});
/** 'loading' | 'loaded' | 'error' as drawn for the active tab. */
const tabView = computed(() => {
  const t = tabData.value[QT.value];
  if (!t) return 'loaded';
  if (t.data) return 'loaded';
  return t.status === 'error' ? 'error' : 'loading';
});
const retryTab = () => loadTab(QT.value, key.value, true);
const res = computed(() => {
  const t = tabData.value;
  return { dup: t.dup.data, dead: t.dead.data, smells: t.types.data, docs: t.docs.data, untested: t.tests.data };
});
const tabs = computed(() =>
  qualityTabs(stats.value, QT.value).map((t) => ({
    ...t,
    fg: t.active ? 'var(--om-mint)' : 'var(--om-text-muted)',
    bd: t.active ? 'var(--om-mint)' : 'transparent',
    pick: () => store.setState({ qtab: t.k }),
  })),
);
const activeLabel = computed(() => tabs.value.find((t) => t.k === QT.value)?.l ?? 'this tab');
const cells = computed(() => qualityStatCells(stats.value));
const clones = computed(() => cloneRows(res.value?.dup));
// Dead Code (DEADC-013, epic 39 FR 12): confident findings first, then the
// possible-dynamic-use ones (badged); test_only_use findings sit in their own
// collapsible "Used only by tests" group, closed at first. The reason filter
// narrows both lists. The header counts confident findings, as the pill and
// the scores do (DEADC-012), and names the uncertain ones apart.
const deadAll = computed(() => deadCodeRows(res.value?.dead));
const deadReason = ref('all');
const deadTestsOpen = ref(false);
const deadGroups = computed(() => deadCodeGroups(deadAll.value, deadReason.value));
// QFP-002 (epic 51 FR-250): DEAD_CODE_FILE_GROUP_MIN or more findings with one
// file and reason are one expandable row; row caps count these entries, while
// the header, pills and filters still count findings.
const dead = computed(() => deadCodeFileGroups(deadGroups.value.main));
const deadTests = computed(() => deadCodeFileGroups(deadGroups.value.testOnly));
const deadTestsCount = computed(() => deadGroups.value.testOnly.length);
/** Group key → expanded. */
const deadOpen = reactive({});
const toggleDeadGroup = (g) => { deadOpen[g.key] = !deadOpen[g.key]; };
const deadFilters = computed(() =>
  deadReasonFilters(deadAll.value, deadReason.value).map((f) => ({
    ...f,
    pick: () => {
      deadReason.value = f.k;
      if (f.k === 'test_only_use') deadTestsOpen.value = true;
      shown.dead = ROW_CAP;
      shown.deadTests = ROW_CAP;
    },
  })),
);
const toggleDeadTests = () => { deadTestsOpen.value = !deadTestsOpen.value; };
const statOr = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const deadHead = computed(() => {
  const listed = deadCodeCounts(deadAll.value);
  const dc = stats.value?.deadCode;
  return {
    confident: statOr(dc?.count, listed.confident),
    dynamic: statOr(dc?.possibleDynamicUse, listed.dynamic),
    testOnly: statOr(dc?.testOnlyUse, listed.testOnly),
  };
});
const smells = computed(() => smellRows(res.value?.smells));
const rules = computed(() => res.value?.smells?.rules ?? []);
const todos = computed(() => todoRows(res.value?.docs));
const tags = computed(() => res.value?.docs?.tags ?? []);
const untested = computed(() => untestedRows(res.value?.untested));
const inlineTested = computed(() => inlineTestedRows(res.value?.untested));
const tiles = computed(() => testTiles(stats.value));
const dupInfo = computed(() => duplicationSummary(res.value?.dup));
const dupExplain = computed(() => duplicationExplanations(res.value?.dup?.definitions));
const dupFilter = computed(() => duplicationFilterSummary(res.value?.dup));

/** Set the Duplication list's minimum similarity (0–100, tenths) and re-query that tab. */
function setMinSim(value) {
  const n = Number(value);
  const v = Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n * 10) / 10)) : DEFAULT_MIN_SIMILARITY;
  if (v === minSim.value && tabData.value.dup?.data) return;
  minSim.value = v;
  if (!state.value.loaded) return;
  minSim.pending = true;
  loadTab('dup', key.value, true, true);
}
const onMinSim = (e) => {
  setMinSim(e.target.value);
  e.target.value = String(minSim.value); // show the clamped value even when it did not change
};
const resetMinSim = () => setMinSim(DEFAULT_MIN_SIMILARITY);

// --- row caps --------------------------------------------------------------------

/** Tab key → the lists it draws. */
const TAB_LISTS = { dup: ['dup'], dead: ['dead', 'deadTests'], types: ['smells'], docs: ['todos'], tests: ['untested', 'inlineTested'] };
/** List → rows shown (Infinity once "Show all" is picked). */
const shown = reactive(Object.fromEntries(Object.values(TAB_LISTS).flat().map((l) => [l, ROW_CAP])));
for (const k of TAB_KEYS) {
  watch(() => tabData.value[k]?.data, () => {
    for (const l of TAB_LISTS[k]) shown[l] = ROW_CAP;
  });
}
const tagTotal = (tags) => (tags?.length ? tags.reduce((n, t) => n + (t.count ?? 0), 0) : null);
const cap = computed(() => ({
  dup: rowCap(clones.value, shown.dup, res.value.dup?.total),
  // The query total includes the test-only findings; name it only for an unfiltered list.
  dead: rowCap(dead.value, shown.dead, deadReason.value === 'all' ? res.value.dead?.total - (stats.value?.deadCode?.testOnlyUse ?? 0) : null),
  deadTests: rowCap(deadTests.value, shown.deadTests, stats.value?.deadCode?.testOnlyUse),
  smells: rowCap(smells.value, shown.smells, res.value.smells?.total),
  todos: rowCap(todos.value, shown.todos, tagTotal(res.value.docs?.tags)),
  untested: rowCap(untested.value, shown.untested, res.value.untested?.untestedFiles),
  inlineTested: rowCap(inlineTested.value, shown.inlineTested, res.value.untested?.inlineTestedFiles),
}));
const showMore = (l) => { shown[l] += ROW_CAP; };
const showAll = (l) => { shown[l] = Infinity; };

const open = (f) => store.openFileAt(f.path, f.startLine, f.endLine);

// --- duplication comparison (DUPACC-007) -------------------------------------------

/** Pair answers kept at most (oldest dropped first). */
const MAX_KEPT_PAIRS = 32;
/** The open comparison: its group and selected pair (null: the group's first). */
const compare = reactive({ clusterId: null, evidenceId: null });
/** evidenceKey → { status: 'loading' | 'loaded' | 'error', view }. */
const pairSlots = reactive({});
const pairOrder = [];

function keepPair(k, slot) {
  if (!(k in pairSlots)) {
    pairOrder.push(k);
    while (pairOrder.length > MAX_KEPT_PAIRS) delete pairSlots[pairOrder.shift()];
  }
  pairSlots[k] = slot;
}

/** Fetch one stored pair unless it is kept or in flight; a failed pair is fetched again. */
async function loadPair(clusterId, evidenceId) {
  const K = key.value;
  const k = evidenceKey(K, clusterId, evidenceId);
  const slot = pairSlots[k];
  if (slot && (slot.status === 'loaded' || slot.status === 'loading')) return;
  keepPair(k, { status: 'loading', view: null });
  let e = null;
  try {
    e = await fetchDuplicationEvidence(evidenceId == null ? { clusterId } : { clusterId, evidenceId });
  } catch {
    e = null;
  }
  if (K !== key.value || !(k in pairSlots)) return;
  pairSlots[k] = e ? { status: 'loaded', view: markRaw(comparisonView(e)) } : { status: 'error', view: null };
}

function closeCompare() {
  compare.clusterId = null;
  compare.evidenceId = null;
}
function toggleCompare(row) {
  if (compare.clusterId === row.clusterId) return closeCompare();
  compare.clusterId = row.clusterId;
  compare.evidenceId = row.pairs[0]?.evidenceId ?? null;
  if (row.pairs.length) loadPair(row.clusterId, compare.evidenceId);
}
function selectPair(evidenceId) {
  compare.evidenceId = evidenceId;
  loadPair(compare.clusterId, evidenceId);
}
const retryPair = () => loadPair(compare.clusterId, compare.evidenceId);
const compareSlot = computed(() =>
  compare.clusterId == null ? null : pairSlots[evidenceKey(key.value, compare.clusterId, compare.evidenceId)] ?? { status: 'loading', view: null },
);
// New duplication data (another revision or run): close the comparison and drop kept pairs.
watch(() => tabData.value.dup?.data, () => {
  closeCompare();
  for (const k of pairOrder.splice(0)) delete pairSlots[k];
});
/** Tests → "Test map": the test map of the current scope (the whole repository here). */
const openTestMap = () => store.openDiagram('test_map', testMapEntryScope(null));
const analyse = () => (repo.repo ? repo.refresh() : store.go('welcome'));

// Metric tooltips (epic 21 HELP-005, FR-148): the glossary id of each stat
// cell and Tests tile (by label), and of the metric columns of the clone table.
const STAT_METRIC = {
  'Duplicated lines': 'duplicated_lines',
  'Dead code': 'dead_code',
  'Type safety': 'smells',
  'TODO / FIXME / HACK': 'todo_count',
  [TEST_RATIO_LABEL]: 'test_to_source_ratio',
  [UNMAPPED_TEST_LABEL]: 'untested_files',
  'Test files': 'test_file_count',
  'Source files': 'source_file_count',
};
const CLONE_COLS = [
  { l: 'Type', metric: 'clone_match_kind' },
  { l: 'Locations', metric: null },
  { l: 'Shared tokens', metric: 'clone_shared_tokens', right: true },
  { l: 'Copies', metric: null, right: true },
  { l: 'Review', metric: null, right: true },
];
const CLONE_GRID = 'display:grid;grid-template-columns:112px minmax(0,2fr) 64px 50px 64px;gap:12px';
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap"><div style="display:flex;flex-direction:column;gap:2px;margin-right:auto"><div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Code Quality</div><div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Duplication · dead code · anti-patterns · type safety · documentation · tests</div><a data-test="q-assumptions-link" @click="requestOpenAssumptions('quality')" title="How the quality score is built: each part's weight, limit, formula and what it counts, in Help" style="font-size:.66rem;cursor:pointer;white-space:nowrap">Assumptions & scoring ›</a></div><div v-if="updating" data-test="q-updating" role="status" style="margin-left:auto;display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" aria-hidden="true" style="color:var(--om-teal)"></span>Updating…</div></div>

  <div v-if="state.loading" data-test="q-loading" aria-busy="true" role="status" style="flex:1;overflow:hidden;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" aria-hidden="true" style="color:var(--om-teal)"></span>Loading code quality…</div>
    <div aria-hidden="true" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px">
      <div v-for="n in 6" :key="n" data-test="q-skel-stat" style="display:flex;flex-direction:column;gap:5px;border-left:1px solid var(--om-border);padding-left:12px;min-width:0"><span class="q-skel" style="width:70%;height:8px"></span><span class="q-skel" style="width:45%;height:16px"></span><span class="q-skel" style="width:85%;height:7px"></span></div>
    </div>
    <div aria-hidden="true" style="flex-shrink:0;display:flex;border-bottom:1px solid var(--om-border);gap:4px">
      <div v-for="n in 5" :key="n" style="display:flex;align-items:center;gap:7px;padding:10px 12px 9px"><span class="q-skel" :style="{ width: 52 + (n % 3) * 14 + 'px', height: '10px' }"></span><span data-test="q-skel-pill" class="q-skel" style="width:20px;height:12px;border-radius:999px"></span></div>
    </div>
    <div aria-hidden="true" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="padding:12px 16px 10px"><span class="q-skel" style="width:180px;height:9px"></span></div>
      <div v-for="n in 6" :key="n" data-test="q-skel-row" style="display:grid;grid-template-columns:64px minmax(0,2fr) 50px 50px 56px 50px;gap:12px;padding:10px 16px;border-top:1px solid var(--om-border);align-items:center"><span class="q-skel" style="width:44px;height:14px;border-radius:999px"></span><span class="q-skel" :style="{ width: 40 + (n % 4) * 12 + '%', height: '10px' }"></span><span v-for="c in 4" :key="c" class="q-skel" style="justify-self:end;width:28px;height:10px"></span></div>
    </div>
  </div>

  <div v-else-if="state.unavailable" data-test="q-unavailable" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:440px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-check-decagram-outline" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <template v-if="repo.repo">
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">This commit hasn’t been analysed yet.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Duplication, dead code, smells, TODOs and test mapping are computed by the Transform stage. Run the analysis to fill in Code Quality.</div>
      </template>
      <template v-else>
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">No repository is open.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Open a repository to see its code quality findings.</div>
      </template>
      <button @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">{{ repo.repo ? 'Analyse' : 'Open Repository' }}</button>
    </div>
  </div>

  <div v-else style="flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div data-test="q-stats" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px">
      <div v-for="s in cells" :key="s.k" data-test="q-stat" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:12px;min-width:0"><span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><MetricTip :metric="STAT_METRIC[s.k]" :value="s.v" :note="s.note ?? ''">{{ s.k }}</MetricTip></span><span style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-text-strong)">{{ s.v }}</span><span style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ s.sub }}</span></div>
    </div>
    <AntipatternsPanel :refresh-key="key" />
    <div style="flex-shrink:0;display:flex;border-bottom:1px solid var(--om-border);gap:4px">
      <button v-for="t in tabs" :key="t.k" data-test="q-tab" :data-tab="t.k" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '8px 12px 7px', cursor: 'pointer', color: t.fg, borderBottom: '2px solid ' + t.bd, marginBottom: '-1px', whiteSpace: 'nowrap' }">{{ t.l }}<span data-test="q-pill" style="font-family:var(--font-mono);font-size:.64rem;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ t.n }}</span></button>
    </div>

    <!-- A tab still loading: skeleton rows in its own layout -->
    <div v-if="tabView === 'loading'" data-test="q-tab-loading" :data-tab="QT" aria-busy="true" role="status" :aria-label="`Loading ${activeLabel}…`" style="flex-shrink:0;display:flex;flex-direction:column;gap:14px">
      <div v-if="QT === 'dup'" aria-hidden="true" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;padding:12px 16px 10px"><span class="q-skel" style="width:190px;height:9px"></span><span class="q-skel" style="width:90px;height:8px"></span></div>
        <div v-for="n in 6" :key="n" data-test="q-skel-row" :style="CLONE_GRID + ';padding:10px 16px;border-top:1px solid var(--om-border);align-items:center'"><span class="q-skel" style="width:44px;height:14px;border-radius:999px"></span><span style="display:flex;gap:14px;min-width:0"><span class="q-skel" style="width:38%;height:22px"></span><span class="q-skel" style="width:32%;height:22px"></span></span><span v-for="c in 3" :key="c" class="q-skel" style="justify-self:end;width:28px;height:10px"></span></div>
      </div>
      <div v-else-if="QT === 'dead' || QT === 'types'" aria-hidden="true" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;padding:12px 16px 10px"><span class="q-skel" style="width:200px;height:9px"></span><span class="q-skel" style="width:140px;height:8px"></span></div>
        <div v-for="n in 7" :key="n" data-test="q-skel-row" style="display:flex;align-items:center;gap:12px;padding:9px 16px;border-top:1px solid var(--om-border)"><span v-if="QT === 'types'" class="q-skel" style="width:56px;height:14px;border-radius:999px"></span><span class="q-skel" style="width:130px;height:10px"></span><span class="q-skel" :style="{ flex: 1, maxWidth: 30 + (n % 4) * 10 + '%', height: '10px' }"></span><span class="q-skel" style="margin-left:auto;width:90px;height:8px"></span></div>
      </div>
      <div v-else-if="QT === 'docs'" aria-hidden="true" data-test="q-skel-panel" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="padding:12px 16px 10px"><span class="q-skel" style="width:200px;height:9px"></span></div>
        <div v-for="n in 6" :key="n" data-test="q-skel-row" style="display:grid;grid-template-columns:64px minmax(0,1fr) 90px 60px;gap:12px;padding:9px 16px;border-top:1px solid var(--om-border);align-items:center"><span class="q-skel" style="width:44px;height:14px;border-radius:999px"></span><span style="display:flex;flex-direction:column;gap:5px"><span class="q-skel" :style="{ width: 45 + (n % 4) * 10 + '%', height: '10px' }"></span><span class="q-skel" style="width:30%;height:7px"></span></span><span class="q-skel" style="width:60px;height:8px"></span><span class="q-skel" style="justify-self:end;width:36px;height:10px"></span></div>
      </div>
      <template v-else-if="QT === 'tests'">
        <div aria-hidden="true" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px">
          <div v-for="n in 4" :key="n" data-test="q-skel-tile" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:10px 14px;display:flex;flex-direction:column;gap:5px"><span class="q-skel" style="width:65%;height:8px"></span><span class="q-skel" style="width:40%;height:18px"></span><span class="q-skel" style="width:80%;height:7px"></span></div>
        </div>
        <div aria-hidden="true" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
          <div style="display:flex;justify-content:space-between;padding:12px 16px 10px"><span class="q-skel" style="width:220px;height:9px"></span><span class="q-skel" style="width:160px;height:8px"></span></div>
          <div v-for="n in 6" :key="n" data-test="q-skel-row" style="display:flex;align-items:center;gap:10px;padding:9px 16px;border-top:1px solid var(--om-border)"><span class="q-skel" :style="{ width: 35 + (n % 4) * 10 + '%', height: '10px' }"></span><span class="q-skel" style="margin-left:auto;width:70px;height:8px"></span></div>
        </div>
      </template>
    </div>

    <!-- A tab whose query failed; the other tabs are unaffected -->
    <div v-else-if="tabView === 'error'" data-test="q-tab-error" :data-tab="QT" role="alert" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:14px 16px;display:flex;align-items:center;gap:10px;font-size:.75rem;color:var(--om-text-muted)">
      <span class="mdi mdi-alert-circle-outline" aria-hidden="true" style="color:var(--om-warning)"></span>
      <span style="margin-right:auto">Couldn’t load {{ activeLabel }}.</span>
      <button data-test="q-tab-retry" type="button" @click="retryTab" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.72rem;padding:4px 12px;border-radius:6px;cursor:pointer">Retry</button>
    </div>

    <template v-else>
    <!-- Duplication -->
    <div v-if="QT === 'dup'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px 8px;flex-wrap:wrap"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="duplicated_lines">Clone Groups · verified token matches</MetricTip></span><span v-if="dupInfo?.available" data-test="q-dup-summary" style="font-size:.64rem;color:var(--om-text-muted)">{{ dupInfo.counts }} · {{ dupInfo.kinds }} · {{ dupInfo.analysis }}</span></div>
      <div v-if="dupInfo?.available" style="display:flex;align-items:center;gap:6px 12px;padding:0 16px 8px;flex-wrap:wrap;font-size:.66rem;color:var(--om-text-muted)">
        <label style="display:flex;align-items:center;gap:6px;color:var(--om-text-value)"><span>Minimum similarity to reference</span><input data-test="q-dup-min" type="number" min="0" max="100" step="1" :value="minSim.value" @change="onMinSim" aria-describedby="q-dup-filter" style="width:56px;font-family:var(--font-mono);font-size:.7rem;background:var(--om-card);color:var(--om-text-strong);border:1px solid var(--om-border);border-radius:4px;padding:1px 4px"><span>%</span></label>
        <button v-if="minSim.value !== DEFAULT_MIN_SIMILARITY" data-test="q-dup-min-reset" type="button" @click="resetMinSim" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-mint);cursor:pointer">Reset to {{ DEFAULT_MIN_SIMILARITY }}%</button>
        <span v-if="minSim.pending" data-test="q-dup-min-pending" role="status" style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-loading mdi-spin" aria-hidden="true" style="color:var(--om-teal)"></span>Filtering…</span>
        <span v-if="dupFilter" id="q-dup-filter" data-test="q-dup-filter" style="display:flex;flex-direction:column;gap:1px"><span style="color:var(--om-text-value)">{{ dupFilter.counts }}<template v-if="dupFilter.hidden"> · {{ dupFilter.hidden }}</template></span><span>{{ dupFilter.metricsNote }}</span></span>
      </div>
      <div v-if="dupInfo?.cap" data-test="q-dup-cap" style="padding:0 16px 6px;font-size:.64rem;color:var(--om-text-muted)">{{ dupInfo.cap }}</div>
      <div v-if="dupInfo?.incomplete" data-test="q-dup-incomplete" role="status" style="margin:0 16px 8px;padding:6px 10px;border:1px solid var(--om-border);border-radius:6px;background:var(--om-inset);font-size:.68rem;color:var(--om-text-value);display:flex;gap:6px;align-items:flex-start"><span class="mdi mdi-information-outline" aria-hidden="true" style="color:var(--om-text-muted)"></span><span>{{ dupInfo.incomplete.text }}</span></div>
      <details data-test="q-dup-explain" style="padding:0 16px 8px;font-size:.66rem;color:var(--om-text-muted)">
        <summary style="cursor:pointer">How duplication is measured</summary>
        <dl style="margin:6px 0 0;display:grid;grid-template-columns:max-content minmax(0,1fr);gap:3px 12px;line-height:1.45"><template v-for="x in dupExplain" :key="x.k"><dt style="font-weight:600;color:var(--om-text-value)">{{ x.k }}</dt><dd style="margin:0">{{ x.text }}</dd></template></dl>
      </details>
      <template v-if="clones.length">
        <div :style="CLONE_GRID + ';padding:6px 16px;border-top:1px solid var(--om-border);font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)'"><span v-for="h in CLONE_COLS" :key="h.l" data-test="q-col" :style="h.right ? 'text-align:right' : undefined"><MetricTip v-if="h.metric" :metric="h.metric">{{ h.l }}</MetricTip><template v-else>{{ h.l }}</template></span></div>
        <template v-for="c in cap.dup.visible" :key="c.key">
          <div data-test="q-clone" :data-cluster="c.clusterId" :style="CLONE_GRID + ';padding:8px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem'">
            <span style="display:flex;flex-direction:column;align-items:flex-start;gap:2px"><OmBadge kind="flag" :tone="c.tone">{{ c.kind }}</OmBadge><span v-if="c.instances.some((i) => i.similarity)" title="Lowest similarity of a shown copy to the reference (floored to one decimal)" style="font-size:.6rem;color:var(--om-text-muted)">min <span data-test="q-clone-sim" style="font-family:var(--font-mono);color:var(--om-text-value)">{{ c.similarity }}</span></span></span>
            <div style="min-width:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-family:var(--font-mono)">
              <div v-for="i in c.instances" :key="i.key" data-test="q-clone-loc" :title="i.path" @click="open(i)" v-hover="'background:var(--om-card-raised)'" style="min-width:0;display:flex;flex-direction:column;cursor:pointer;border-radius:4px;padding:1px 4px"><span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ i.name }}</span><span style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap"><span>{{ i.dir }}</span> · <span data-test="q-clone-span">{{ i.span }}</span><template v-if="i.similarity"> · <span data-test="q-clone-loc-sim" :style="i.isReference ? 'color:var(--om-mint)' : 'color:var(--om-text-value)'">{{ i.similarity }}</span></template></span></div>
              <div v-if="c.excluded" data-test="q-clone-excluded" style="flex-basis:100%;font-size:.6rem;color:var(--om-text-muted);font-family:var(--font-body, inherit)">{{ c.excluded }}</div>
            </div>
            <span data-test="q-clone-tokens" style="font-family:var(--font-mono);text-align:right;color:var(--om-text-value)">{{ c.sharedTokens }}</span>
            <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-value)">{{ c.copies }}</span>
            <span style="text-align:right"><button data-test="q-compare" type="button" :aria-expanded="compare.clusterId === c.clusterId ? 'true' : 'false'" @click="toggleCompare(c)" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.66rem;padding:2px 8px;border-radius:6px;cursor:pointer">{{ compare.clusterId === c.clusterId ? 'Hide' : 'Compare' }}</button></span>
          </div>
          <DuplicationCompare v-if="compare.clusterId === c.clusterId" :row="c" :evidence-id="compare.evidenceId" :status="compareSlot?.status ?? 'loading'" :view="compareSlot?.view ?? null" @select="selectPair" @retry="retryPair" @close="closeCompare" @open="open" />
        </template>
        <div v-if="cap.dup.more" data-test="q-rowcap" data-list="dup" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="dup" type="button" @click="showMore('dup')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.dup.moreLabel }}</button><button data-test="q-all" data-list="dup" type="button" @click="showAll('dup')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.dup.allLabel }}</button></div>
      </template>
      <div v-else-if="dupInfo?.available !== false" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">{{ dupFilter?.empty ?? 'No duplicated code found for this commit.' }}</div>
    </div>

    <!-- Dead Code -->
    <div v-if="QT === 'dead'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div data-test="q-dead-head" style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px 4px;flex-wrap:wrap"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="dead_code" :value="deadHead.confident">Likely Dead Code · {{ deadHead.confident }}</MetricTip></span><span style="font-size:.64rem;color:var(--om-text-muted)">confident findings<template v-if="deadHead.dynamic || deadHead.testOnly"> · not counted:<template v-if="deadHead.dynamic"> {{ deadHead.dynamic }} possible dynamic use</template><template v-if="deadHead.dynamic && deadHead.testOnly"> ·</template><template v-if="deadHead.testOnly"> {{ deadHead.testOnly }} used only by tests</template></template></span></div>
      <div data-test="q-dead-note" style="padding:0 16px 8px;font-size:.64rem;color:var(--om-text-muted);line-height:1.45">Static analysis can’t see reflection, dynamic imports or framework entry points; {{ DEAD_CODE_EXCLUSIONS }}.</div>
      <div v-if="deadAll.length" role="group" aria-label="Filter by reason" style="display:flex;flex-wrap:wrap;gap:6px;padding:0 16px 10px">
        <button v-for="f in deadFilters" :key="f.k" data-test="q-dead-filter" :data-reason="f.k" type="button" :aria-pressed="f.active ? 'true' : 'false'" @click="f.pick" :style="{ display: 'flex', alignItems: 'center', gap: '5px', border: '1px solid ' + (f.active ? 'var(--om-mint)' : 'var(--om-border)'), background: f.active ? 'var(--om-tone-neutral-bg)' : 'transparent', color: f.active ? 'var(--om-text-strong)' : 'var(--om-text-muted)', fontFamily: 'inherit', fontSize: '.66rem', padding: '2px 9px', borderRadius: '999px', cursor: 'pointer', whiteSpace: 'nowrap' }">{{ f.l }}<span style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted)">{{ f.n }}</span></button>
      </div>
      <template v-for="d in cap.dead.visible" :key="d.key">
        <template v-if="d.group">
          <button data-test="q-dead-group" type="button" :data-path="d.path" :data-reason="d.reason" :aria-expanded="deadOpen[d.key] ? 'true' : 'false'" @click="toggleDeadGroup(d)" v-hover="'background:var(--om-card-raised)'" style="width:100%;display:flex;align-items:center;gap:10px;padding:7px 16px;border:none;border-top:1px solid var(--om-border);background:transparent;font-family:inherit;font-size:.72rem;color:inherit;cursor:pointer;text-align:left">
            <span :class="['mdi', deadOpen[d.key] ? 'mdi-chevron-down' : 'mdi-chevron-right']" aria-hidden="true" style="color:var(--om-text-muted)"></span>
            <span style="color:var(--om-text-strong);white-space:nowrap">{{ d.label }}</span>
            <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.path">{{ d.path }}</span>
            <OmBadge v-if="d.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
            <span style="font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ d.reasonLabel }}</span>
          </button>
          <template v-if="deadOpen[d.key]">
            <div v-for="m in d.rows" :key="m.key" data-test="q-dead-group-item" :data-path="m.path" role="button" tabindex="0" @click="open(m)" @keydown.enter.prevent="open(m)" @keydown.space.prevent="open(m)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px 7px 40px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
              <span style="font-family:var(--font-mono);color:var(--om-text-strong);min-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ m.name }}</span>
              <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.loc">{{ m.loc }}</span>
              <OmBadge v-if="m.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
            </div>
          </template>
        </template>
        <div v-else data-test="q-dead" :data-path="d.path" role="button" tabindex="0" @click="open(d)" @keydown.enter.prevent="open(d)" @keydown.space.prevent="open(d)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
          <span style="font-family:var(--font-mono);color:var(--om-text-strong);min-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ d.name }}</span>
          <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.loc">{{ d.loc }}</span>
          <OmBadge v-if="d.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
          <span style="font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ d.reasonLabel }}</span>
          <span data-test="q-likely" title="Static analysis can’t see reflection, dynamic imports or framework entry points" style="font-size:.62rem;font-style:italic;color:var(--om-text-placeholder);white-space:nowrap">{{ d.likely }}</span>
        </div>
      </template>
      <div v-if="cap.dead.more" data-test="q-rowcap" data-list="dead" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="dead" type="button" @click="showMore('dead')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.dead.moreLabel }}</button><button data-test="q-all" data-list="dead" type="button" @click="showAll('dead')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.dead.allLabel }}</button></div>
      <!-- Used only by tests: its own collapsible group, not counted in the score -->
      <template v-if="deadTests.length">
        <button data-test="q-dead-tests-toggle" type="button" :aria-expanded="deadTestsOpen ? 'true' : 'false'" @click="toggleDeadTests" style="width:100%;display:flex;align-items:center;gap:8px;padding:8px 16px;border:none;border-top:1px solid var(--om-border);background:var(--om-inset);font-family:inherit;font-size:.68rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);cursor:pointer;text-align:left"><span :class="['mdi', deadTestsOpen ? 'mdi-chevron-down' : 'mdi-chevron-right']" aria-hidden="true"></span>Used only by tests<span style="font-family:var(--font-mono);font-size:.62rem;font-weight:400;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ deadTestsCount }}</span><span style="margin-left:auto;font-weight:400;text-transform:none;letter-spacing:0;font-size:.62rem">only test files use these · not counted in the score</span></button>
        <template v-if="deadTestsOpen">
          <template v-for="d in cap.deadTests.visible" :key="d.key">
            <template v-if="d.group">
              <button data-test="q-dead-group" type="button" :data-path="d.path" :data-reason="d.reason" :aria-expanded="deadOpen[d.key] ? 'true' : 'false'" @click="toggleDeadGroup(d)" v-hover="'background:var(--om-card-raised)'" style="width:100%;display:flex;align-items:center;gap:10px;padding:7px 16px 7px 32px;border:none;border-top:1px solid var(--om-border);background:transparent;font-family:inherit;font-size:.72rem;color:inherit;cursor:pointer;text-align:left">
                <span :class="['mdi', deadOpen[d.key] ? 'mdi-chevron-down' : 'mdi-chevron-right']" aria-hidden="true" style="color:var(--om-text-muted)"></span>
                <span style="color:var(--om-text-strong);white-space:nowrap">{{ d.label }}</span>
                <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.path">{{ d.path }}</span>
                <OmBadge v-if="d.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
                <span style="font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ d.reasonLabel }}</span>
              </button>
              <template v-if="deadOpen[d.key]">
                <div v-for="m in d.rows" :key="m.key" data-test="q-dead-group-item" :data-path="m.path" role="button" tabindex="0" @click="open(m)" @keydown.enter.prevent="open(m)" @keydown.space.prevent="open(m)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px 7px 56px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
                  <span style="font-family:var(--font-mono);color:var(--om-text-strong);min-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ m.name }}</span>
                  <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.loc">{{ m.loc }}</span>
                  <OmBadge v-if="m.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
                </div>
              </template>
            </template>
            <div v-else data-test="q-dead-test" :data-path="d.path" role="button" tabindex="0" @click="open(d)" @keydown.enter.prevent="open(d)" @keydown.space.prevent="open(d)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px 7px 32px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
              <span style="font-family:var(--font-mono);color:var(--om-text-strong);min-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ d.name }}</span>
              <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.loc">{{ d.loc }}</span>
              <OmBadge v-if="d.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
              <span style="font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ d.reasonLabel }}</span>
            </div>
          </template>
          <div v-if="cap.deadTests.more" data-test="q-rowcap" data-list="deadTests" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="deadTests" type="button" @click="showMore('deadTests')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.deadTests.moreLabel }}</button><button data-test="q-all" data-list="deadTests" type="button" @click="showAll('deadTests')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.deadTests.allLabel }}</button></div>
        </template>
      </template>
      <div v-if="!deadAll.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No likely dead code found for this commit.</div>
      <div v-else-if="!dead.length && !deadTests.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No findings with this reason.</div>
    </div>

    <!-- Type Safety -->
    <div v-if="QT === 'types'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:8px;padding:12px 16px 8px;flex-wrap:wrap"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-right:auto" data-test="q-section"><MetricTip metric="smells">Type Safety &amp; Language Smells · signals, not a type checker</MetricTip></span>
        <span v-for="r in rules" :key="r.ruleId" style="font-family:var(--font-mono);font-size:.64rem;padding:1px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ r.ruleId }} {{ r.count }}</span>
      </div>
      <div data-test="q-types-note" style="padding:0 16px 8px;font-size:.64rem;color:var(--om-text-muted);line-height:1.45">{{ SMELL_SECTION_NOTE }}</div>
      <div v-for="m in cap.smells.visible" :key="m.key" data-test="q-smell" :data-path="m.path" @click="open(m)" v-hover="'background:var(--om-card-raised)'" style="display:grid;grid-template-columns:72px minmax(0,1fr) minmax(0,1.2fr) 120px;gap:12px;padding:7px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem;cursor:pointer">
        <span><OmBadge kind="flag" :tone="m.tone">{{ m.severity }}</OmBadge></span>
        <span style="font-family:var(--font-mono);color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.loc">{{ m.loc }}</span>
        <span style="color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.message">{{ m.message }}</span>
        <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ m.rule }}</span>
      </div>
      <div v-if="cap.smells.more" data-test="q-rowcap" data-list="smells" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="smells" type="button" @click="showMore('smells')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.smells.moreLabel }}</button><button data-test="q-all" data-list="smells" type="button" @click="showAll('smells')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.smells.allLabel }}</button></div>
      <div v-if="!smells.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No type-safety or language smells found for this commit.</div>
    </div>

    <!-- TODOs -->
    <div v-if="QT === 'docs'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:8px;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-right:auto" data-test="q-section"><MetricTip metric="todo_count">TODO / FIXME / HACK · oldest first</MetricTip></span>
        <span v-for="k in tags" :key="k.tag" style="font-family:var(--font-mono);font-size:.64rem;padding:1px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ k.tag }} {{ k.count }}</span>
      </div>
      <div v-for="t in cap.todos.visible" :key="t.key" data-test="q-todo" :data-path="t.path" @click="open(t)" v-hover="'background:var(--om-card-raised)'" style="display:grid;grid-template-columns:64px minmax(0,1fr) 90px 60px;gap:12px;padding:8px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem;cursor:pointer">
        <span><OmBadge kind="flag" :tone="t.tone">{{ t.tag }}</OmBadge></span>
        <div style="min-width:0;display:flex;flex-direction:column;gap:1px"><span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ t.text }}</span><span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">{{ t.loc }}</span></div>
        <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ t.author }}</span>
        <span data-test="q-todo-age" :data-aged="t.aged ? 'true' : 'false'" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.7rem', textAlign: 'right', color: t.afg }"><MetricTip metric="todo_age">{{ t.age }}</MetricTip></span>
      </div>
      <div v-if="cap.todos.more" data-test="q-rowcap" data-list="todos" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="todos" type="button" @click="showMore('todos')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.todos.moreLabel }}</button><button data-test="q-all" data-list="todos" type="button" @click="showAll('todos')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.todos.allLabel }}</button></div>
      <div v-if="!todos.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No TODO, FIXME or HACK comments found.</div>
    </div>

    <!-- Tests -->
    <template v-if="QT === 'tests'">
      <div style="flex-shrink:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px">
        <div v-for="t in tiles" :key="t.k" data-test="q-test-tile" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:10px 14px;display:flex;flex-direction:column;gap:1px"><span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip :metric="STAT_METRIC[t.k]" :value="t.v">{{ t.k }}</MetricTip></span><span style="font-family:var(--font-mono);font-size:1.2rem;color:var(--om-text-strong)">{{ t.v }}</span><span style="font-size:.6rem;color:var(--om-text-muted)">{{ t.sub }}</span></div>
      </div>
      <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="untested_files">Source Files Without a Mapped Test · by churn</MetricTip></span><span style="display:flex;align-items:center;gap:10px"><span style="font-size:.64rem;color:var(--om-text-muted)">matched by test naming, imports and Rust inline tests</span><button data-test="q-test-map" type="button" title="Open the test map of the repository (Diagrams → Test map)" @click="openTestMap" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-mint);cursor:pointer"><span class="mdi mdi-test-tube"></span>Test map</button></span></div>
        <div v-for="u in cap.untested.visible" :key="u.key" data-test="q-untested" :data-path="u.path" @click="open(u)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
          <span style="font-family:var(--font-mono);color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ u.path }}</span>
          <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ u.churn }}<template v-if="u.lines"> · {{ u.lines }}</template></span>
        </div>
        <div v-if="cap.untested.more" data-test="q-rowcap" data-list="untested" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="untested" type="button" @click="showMore('untested')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.untested.moreLabel }}</button><button data-test="q-all" data-list="untested" type="button" @click="showAll('untested')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.untested.allLabel }}</button></div>
        <div v-if="!untested.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">Every source file has a mapped test.</div>
      </div>
      <!-- Tested by inline tests (TSAFE-006): Rust files with their own #[cfg(test)] module -->
      <div v-if="inlineTested.length" data-test="q-inline-section" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="untested_files">Source Files Tested by Inline Tests · {{ res.untested?.inlineTestedFiles ?? inlineTested.length }}</MetricTip></span><span style="font-size:.64rem;color:var(--om-text-muted)">their own #[cfg(test)] module counts as a test</span></div>
        <div v-for="u in cap.inlineTested.visible" :key="u.key" data-test="q-inline-tested" :data-path="u.path" @click="open(u)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
          <span style="font-family:var(--font-mono);color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ u.path }}</span>
          <span v-if="u.modules" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ u.modules }}</span>
          <OmBadge data-test="q-inline-tag" kind="flag" :tone="u.tone">{{ u.tag }}</OmBadge>
        </div>
        <div v-if="cap.inlineTested.more" data-test="q-rowcap" data-list="inlineTested" style="display:flex;justify-content:center;gap:16px;padding:8px 16px;border-top:1px solid var(--om-border)"><button data-test="q-more" data-list="inlineTested" type="button" @click="showMore('inlineTested')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.inlineTested.moreLabel }}</button><button data-test="q-all" data-list="inlineTested" type="button" @click="showAll('inlineTested')" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer">{{ cap.inlineTested.allLabel }}</button></div>
      </div>
    </template>
    </template>
  </div>
</template>

<style scoped>
/* Skeleton blocks (CQPERF-002): inset bars on the card, with a gentle pulse. */
.q-skel {
  display: block;
  background: var(--om-inset);
  border-radius: 4px;
  animation: q-skel-pulse 1.6s ease-in-out infinite;
}
@keyframes q-skel-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .55; }
}
@media (prefers-reduced-motion: reduce) {
  .q-skel { animation: none; }
}
</style>
