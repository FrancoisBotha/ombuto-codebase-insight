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
// "Changes Together With" (epic 6 FR-040) comes from hotspots:cochange: the
// files that change with the selected one, with a coupling score (confidence)
// and a NO IMPORT tag on pairs that don't import each other; a row opens that
// file in Files.
// Out of scope here: Explain This Hotspot (Epic 12) and the period select
// (Epic 14; analysis uses full history).
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchHotspots, fetchFileTimeline, fetchFileOwnership, fetchHistoryStatus, fetchCochange } from '../data/insightData.js';
import { cochangeRows } from '../lib/structureModel.js';
import {
  HOTSPOT_VIEW_METRICS, buildHotspotTreemap, formatCodeAge, formatMetricValue, resolveHotspotMetric,
} from '../lib/hotspotTreemap.js';
import { HISTORY_UNAVAILABLE, historyUnavailable } from '../lib/historyModel.js';
import { ownershipCells, topAuthorBars } from '../lib/ownershipModel.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import HistoryUnavailable from '../components/HistoryUnavailable.vue';

const NO_HISTORY = HISTORY_UNAVAILABLE;
const DASH = '—';
const RANK_LIMIT = 10;
/** The one metric that needs no git history: the fallback ranking. */
const COMPLEXITY = HOTSPOT_VIEW_METRICS.find((x) => x.id === 'cx');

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

let seq = 0;
let requested = null;

async function load() {
  const s = ++seq;
  const key = metric.value.key;
  requested = key;
  let r = null;
  try {
    r = await fetchHotspots({ metric: key });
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

let started = false;
watch(() => metric.value.key, (key) => { if (started && key !== requested) load(); });
watch(selPath, (p) => { loadTimeline(p); loadOwnership(p); loadCochange(p); });
onMounted(async () => {
  // Read the history status first so a history-less repo is queried by
  // complexity straight away rather than ranked by a null metric.
  status.value = await fetchHistoryStatus();
  started = true;
  load();
});

const select = (p) => store.setState({ sel: p, explain: 'idle' });

// --- view model -------------------------------------------------------------------

const num = (v) => Number(v).toLocaleString();
const month = (t) => new Date(t * 1000).toLocaleString('en', { month: 'short', timeZone: 'UTC' });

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
      title: x.disabled ? x.note : needsHistory ? `${x.label}: ${NO_HISTORY}` : x.label,
      bg: on ? 'var(--om-card-raised)' : 'transparent',
      fg: on ? 'var(--om-mint)' : 'var(--om-text-muted)',
      pick: () => { if (!disabled) store.setState({ metric: x.id }); },
    };
  });

  const base = {
    metricTabs, metricLabel: m.label, lo: m.lo, hi: m.hi,
    loading: loading.value && !R, has: files.value.length > 0, history,
    issue: issue.value,
  };
  if (!base.has) return base;

  const tm = buildHotspotTreemap({ files: files.value, metric: m, sel: selPath.value, theme: store.theme, W: 1000, H: 620, onPick: select });
  const ranked = files.value.slice(0, RANK_LIMIT).map((f) => ({
    key: f.path, rank: f.rank, path: f.path, val: formatMetricValue(m, f), on: f.path === selPath.value,
    pick: () => select(f.path),
  }));

  const sf = files.value.find((f) => f.path === selPath.value);
  const T = tl.value && tl.value.path === selPath.value ? tl.value : null;
  const hasHist = !off && (T ? T.historyAvailable : history);
  const hv = (v, fmt = num) => (!hasHist ? NO_HISTORY : v === null || v === undefined ? DASH : fmt(v));
  const src = T ?? sf;
  const O = own.value && own.value.path === selPath.value ? own.value : null;
  const ownOff = off || O?.historyAvailable === false;
  const [authorsCell, ownerCell, busCell] = ownershipCells(O, { historyOff: ownOff })
    .map(({ missing, ...c }) => ({ ...c, small: missing }));
  const cells = [
    { k: 'Churn', v: hv(src.churnCommits), u: 'commits · all history' },
    { k: 'Complexity', v: num(src.complexitySum), u: 'cyclomatic' },
    { k: 'Lines', v: num(src.loc), u: 'LOC' },
    { k: 'Code age', v: hv(src.codeAgeDays, formatCodeAge), u: 'since last change' },
    authorsCell,
    ownerCell,
    { k: 'Fix commits', v: hv(src.fixCommits), u: 'heuristic', tip: fixTip },
    busCell,
    {
      k: 'Fix ratio',
      v: T ? hv(T.fixRatio, (r) => Math.round(r * 100) + '%') : hasHist ? DASH : NO_HISTORY,
      u: 'heuristic · of all changes', tip: fixTip,
    },
  ].map((c) => ({ ...c, small: c.small || c.v === NO_HISTORY }));

  // Top Authors: bars when blamed; "History unavailable" without history; "—"
  // when the file was not blamed or its ownership is unknown.
  const authorBars = topAuthorBars(O, { historyOff: ownOff });
  const authorsIssue = ownOff ? (off ? issue.value : historyUnavailable({ available: false, reason: null, message: null })) : null;
  const authorsNote = authorsIssue || authorBars.length ? '' : DASH;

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
    tm, ranked,
    cochange,
    cochangeIssue: off ? issue.value : null,
    cochangeNote,
    shownNote: tm.shown < tm.total ? `Showing the ${num(tm.shown)} largest of ${num(tm.total)} files` : '',
    f: { name: sf.path.split('/').pop(), path: sf.path, rank: `#${sf.rank} · ${m.label}` },
    cells,
    authors: authorBars,
    authorsIssue,
    authorsNote,
    timeline,
    // The inspector timeline's "History unavailable" reason: the screen's
    // issue, or the not-analysed copy when only this file's query says so.
    timelineIssue: timeline ? null : off ? issue.value
      : T ? historyUnavailable({ available: false, reason: null, message: null }) : null,
    months,
    openFile: () => store.openFileAt(sf.path),
    askFile: () => store.askAbout(sf.path),
  };
});
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Hotspots &amp; History</div>
      <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Area = lines of code · colour = {{ hs.metricLabel }} · all history</div>
    </div>
    <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
      <button v-for="m in hs.metricTabs" :key="m.id" data-test="hs-metric" :data-metric="m.id" :disabled="m.disabled" :title="m.title" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.74rem', fontWeight: 500, padding: '5px 10px', borderRadius: '4px', cursor: m.disabled ? 'not-allowed' : 'pointer', opacity: m.disabled ? 0.45 : 1, background: m.bg, color: m.fg, whiteSpace: 'nowrap' }">{{ m.label }}</button>
    </div>
    <select class="om-select om-select--md" disabled title="Analysis uses the full history"><option>All history</option></select>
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
        <div style="padding:6px 10px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);border-bottom:1px solid var(--om-border)">Top Files · {{ hs.metricLabel }}</div>
        <div v-for="r in hs.ranked" :key="r.key" data-test="hs-rank" :data-path="r.path" @click="r.pick" v-hover="'background:var(--om-card-raised)'" :style="{ display: 'grid', gridTemplateColumns: '28px minmax(0,1fr) auto', gap: '8px', alignItems: 'center', padding: '4px 10px', fontSize: '.72rem', cursor: 'pointer', background: r.on ? 'var(--om-card-raised)' : 'transparent' }">
          <span style="font-family:var(--font-mono);color:var(--om-text-muted);text-align:right">{{ r.rank }}</span>
          <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.path }}</span>
          <span style="font-family:var(--font-mono);color:var(--om-text-strong)">{{ r.val }}</span>
        </div>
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
        <div style="display:flex;gap:6px">
          <OmButton variant="secondary" icon="file-eye-outline" @click="hs.openFile">Open File</OmButton>
          <OmButton variant="ghost" icon="chat-question-outline" @click="hs.askFile">Ask</OmButton>
        </div>
      </div>
      <div style="padding:12px 16px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 8px;border-bottom:1px solid var(--om-border)">
        <div v-for="m in hs.cells" :key="m.k" data-test="hs-cell" :data-key="m.k" :title="m.tip || (m.small ? m.k + ': ' + m.v : undefined)" style="display:flex;flex-direction:column;gap:1px;min-width:0">
          <span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap">{{ m.k }}<span v-if="m.tip" class="mdi mdi-information-outline" style="margin-left:3px"></span></span>
          <span :style="{ fontFamily: 'var(--font-mono)', fontSize: m.small ? '.68rem' : '.95rem', color: m.small ? 'var(--om-text-muted)' : 'var(--om-text-strong)' }">{{ m.v }}</span>
          <span style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ m.u }}</span>
        </div>
      </div>
      <div data-test="hs-timeline" data-timeline style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Change Timeline · 26 Weeks</span>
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
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Top Authors</span>
        <div v-for="a in hs.authors" :key="a.key" data-test="hs-author" :title="a.tip" style="display:grid;grid-template-columns:90px minmax(0,1fr) 34px;gap:8px;align-items:center;font-size:.72rem">
          <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ a.name }}</span>
          <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div data-test="hs-author-bar" :style="{ height: '100%', width: a.w, background: 'var(--om-blue)' }"></div></div>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ a.pct }}</span>
        </div>
        <HistoryUnavailable v-if="hs.authorsIssue" compact :title="hs.authorsIssue.title" :reason="hs.authorsIssue.reason" />
        <span v-else-if="hs.authorsNote" data-test="hs-authors-note" :title="hs.authorsNote === '—' ? 'No blame for this file (binary, generated, empty, or blame failed)' : undefined" style="font-size:.72rem;color:var(--om-text-muted)">{{ hs.authorsNote }}</span>
      </div>
      <div data-test="hs-cochange" style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Changes Together With</span>
        <div v-for="c in hs.cochange" :key="c.key" data-test="hs-cochange-row" :data-path="c.path" @click="c.pick" :title="c.tip" v-hover="'color:var(--om-text-strong)'" style="display:flex;align-items:center;gap:8px;font-size:.72rem;cursor:pointer;padding:2px 0">
          <span style="font-family:var(--font-mono);color:var(--om-text-value);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.name }}</span>
          <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.dir }}</span>
          <span v-if="c.hidden" data-test="hs-no-import" title="These files change together but neither imports the other — hidden coupling" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;padding:0 5px;border-radius:999px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);white-space:nowrap">No import</span>
          <span style="font-family:var(--font-mono);color:var(--om-teal)" title="Coupling score: share of this file's commits that also changed the other file">{{ c.score }}</span>
        </div>
        <HistoryUnavailable v-if="hs.cochangeIssue" compact :title="hs.cochangeIssue.title" :reason="hs.cochangeIssue.reason" />
        <span v-else-if="hs.cochangeNote" data-test="hs-cochange-note" style="font-size:.72rem;color:var(--om-text-muted)">{{ hs.cochangeNote }}</span>
      </div>
      <div data-test="hs-explain" style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <button disabled title="Not available yet" style="display:flex;align-items:center;justify-content:center;gap:8px;padding:9px 12px;border-radius:6px;border:1px dashed var(--ai-line);background:var(--ai-bg);color:var(--ai);font-family:inherit;font-size:.82rem;font-weight:500;cursor:not-allowed;opacity:.5">
          <span class="mdi mdi-creation"></span>Explain This Hotspot
        </button>
        <span style="font-size:.65rem;color:var(--om-text-muted);text-align:center">Not available yet</span>
      </div>
    </div>
  </div>
</template>
