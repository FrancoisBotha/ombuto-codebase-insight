<script setup>
// Commit History screen (prototype lines 605–706; logic in more(), "out.gh").
// Real data (epic 4 FR-027) from the history:* IPC queries for HEAD
// (src/main/queries/commitHistoryQueries.js): the stat strip (Merged PRs is an
// estimate and says so), the 26-week heatmap, the reverts and
// review-concentration insight cards, and the git graph, drawn by the lane
// layout (src/shared/history/gitGraph.js) over the commit list, which loads a
// page at a time (Load more, or scrolling to the bottom). The First-Parent
// toggle reloads HEAD's first-parent chain. Selecting a commit opens the
// inspector (hash, message, author, +/-, auto-notes, files changed with split
// bars and hotspot dots); a file opens in Files.
// The inspector's "What changed" AI block (epic 12 FR-077, FR-081) loads the
// cached explanation for the selected commit without a request, and offers
// Generate / Regenerate (lib/aiExplanationModel.js, AiExplanationBlock.vue).
// Without git history (history:status, or the queries' historyAvailable) the
// screen shows the shared "History unavailable" panel.
// Out of scope: branch and tag pills, the long-lived-branch card and All
// Branches (no refs in the schema; history is HEAD only) and the author
// select: '—' or disabled.
// The period select (epic 14 FR-092, TREND-007) is bound to the analysed
// history window (history:status historySince): periods older than
// raw_snapshot.history_since are disabled, and a chosen period reloads the
// commit list from its start (lib/historyWindowModel.js).
// Bot and AI agent commits carry a "Bot" / "AI agent" badge beside the author
// in the list and the inspector (AUTHID-011, epic 46 FR-229).
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import {
  fetchHistoryStatus, fetchCommitStats, fetchCommitHeatmap, fetchCommitInsights, fetchCommitPage, fetchCommitDetail,
  fetchExplanation, generateExplanation, regenerateExplanation,
} from '../data/insightData.js';
import { createExplanationController } from '../lib/aiExplanationModel.js';
import AiExplanationBlock from '../components/AiExplanationBlock.vue';
import { layoutGitGraph } from '../../shared/history/gitGraph.js';
import { historyUnavailable } from '../lib/historyModel.js';
import { periodOptions, clampPeriod, periodSince, periodLabel } from '../lib/historyWindowModel.js';
import {
  DASH, HEAT_COLORS, ROW_HEIGHT, statStrip, heatmapWeeks, insightCards, graphGeometry, listRows, inspectorModel,
} from '../lib/commitHistoryModel.js';
import { SEV } from '../lib/constants.js';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import OriginNote from '../components/OriginNote.vue';
import HistoryUnavailable from '../components/HistoryUnavailable.vue';

/** Commits per page of the list (history:commits default). */
const PAGE_SIZE = 100;
/** Load the next page when the list scrolls within this many px of the bottom. */
const SCROLL_SLACK = 200;

const store = useInsightStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const status = ref(null);
const stats = ref(null);
const heatmap = ref(null);
const insights = ref(null);
const commits = ref([]);
const total = ref(0);
const hasMore = ref(false);
const loadingPage = ref(false);
const detail = ref(null);
const now = ref(Math.floor(Date.now() / 1000));

const firstParent = computed(() => !!S.gMain);

const issue = computed(() => {
  const st = historyUnavailable(status.value);
  if (st) return st;
  if (stats.value?.historyAvailable === false) return historyUnavailable({ available: false, reason: null, message: null });
  return null;
});

// The period select, bound to the analysed history window.
const period = ref('all');
const periods = computed(() => periodOptions({ historySince: status.value?.historySince ?? null, headCommittedAt: status.value?.headCommittedAt ?? null }));
const activePeriod = computed(() => clampPeriod(period.value, periods.value));
const since = computed(() => periodSince(activePeriod.value, status.value?.headCommittedAt ?? null));
const pickPeriod = (e) => { period.value = e.target.value; };

let pageSeq = 0;

async function loadPage(reset) {
  const s = ++pageSeq;
  const offset = reset ? 0 : commits.value.length;
  loadingPage.value = true;
  const options = { offset, limit: PAGE_SIZE, firstParent: firstParent.value };
  if (since.value !== null) options.since = since.value;
  const page = await fetchCommitPage(options);
  if (s !== pageSeq) return;
  loadingPage.value = false;
  const list = page?.commits ?? [];
  commits.value = reset ? list : [...commits.value, ...list];
  total.value = page?.total ?? commits.value.length;
  hasMore.value = Boolean(page?.hasMore);
  // A commit opened from the Diagrams git graph (store.openCommit, CDIAG-010)
  // stays selected even when it is not on this page.
  const focused = S.gsel && S.gfocus === S.gsel;
  if (!focused && !commits.value.some((c) => c.sha === S.gsel) && commits.value.length > 0 && reset) store.setState({ gsel: commits.value[0].sha });
}

function loadMore() {
  if (hasMore.value && !loadingPage.value) loadPage(false);
}

function onScroll(e) {
  const el = e.target;
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - SCROLL_SLACK) loadMore();
}

let detailSeq = 0;
async function loadDetail(sha) {
  const s = ++detailSeq;
  if (!sha) {
    detail.value = null;
    return;
  }
  const d = await fetchCommitDetail(sha);
  if (s === detailSeq) detail.value = d;
}

// FR-077: "What changed" for the selected commit.
const whatChanged = createExplanationController({
  kind: 'commit', fetch: fetchExplanation, generate: generateExplanation, regenerate: regenerateExplanation,
});
const whatChangedView = computed(() => whatChanged.view());
watch(() => S.gsel, (sha) => whatChanged.load(sha ?? null), { immediate: true });

onMounted(async () => {
  const [st, sx, hm, ins] = await Promise.all([fetchHistoryStatus(), fetchCommitStats(), fetchCommitHeatmap(), fetchCommitInsights()]);
  status.value = st;
  stats.value = sx;
  heatmap.value = hm;
  insights.value = ins;
  now.value = Math.floor(Date.now() / 1000);
  if (!issue.value) await loadPage(true);
  if (S.gsel) loadDetail(S.gsel);
});

watch([firstParent, since], () => {
  if (!issue.value) loadPage(true);
});
watch(() => S.gsel, (sha) => loadDetail(sha));

// --- view-model ----------------------------------------------------------------

// Metric tooltips (epic 21 HELP-005, FR-148): the glossary id of each stat cell.
const STAT_METRIC = {
  commits: 'commits_window', authors: 'active_authors', prs: 'merged_prs',
  reverts: 'reverts', size: 'avg_commit_size', offHours: 'off_hours_share',
};

const cells = computed(() => statStrip(stats.value));
const weeks = computed(() => heatmapWeeks(heatmap.value));
const cards = computed(() => insightCards(insights.value).map((c) => ({ ...c, fg: c.disabled ? 'var(--om-text-placeholder)' : SEV[c.sev].fg })));

const layout = computed(() => layoutGitGraph(commits.value, { firstParent: firstParent.value }));
const graph = computed(() => graphGeometry(layout.value, S.gsel ?? null));
const rows = computed(() => listRows(commits.value, S.gsel ?? null, now.value).map((r) => ({ ...r, pick: () => store.setState({ gsel: r.sha }) })));

const inspector = computed(() => {
  const c = inspectorModel(detail.value, now.value);
  if (!c) return null;
  return { ...c, files: c.files.map((f) => ({ ...f, open: () => f.openable && store.openFileAt(f.path) })) };
});

const toggles = computed(() => [
  { k: 'all-branches', l: 'All Branches', disabled: true, on: false, title: 'Branch refs are not analysed; history is HEAD only' },
  { k: 'head', l: 'HEAD History', disabled: false, on: !firstParent.value, title: 'Every commit reachable from HEAD' },
  { k: 'first-parent', l: 'First-Parent', disabled: false, on: firstParent.value, title: 'HEAD’s first-parent chain only' },
].map((t) => ({
  ...t,
  bg: t.on ? 'var(--om-card-raised)' : 'transparent',
  fg: t.disabled ? 'var(--om-text-placeholder)' : t.on ? 'var(--om-mint)' : 'var(--om-text-muted)',
  pick: () => { if (!t.disabled) store.setState({ gMain: t.k === 'first-parent' }); },
})));

const subtitle = computed(() => {
  if (issue.value) return 'Git history unavailable';
  if (!commits.value.length && loadingPage.value) return 'Loading history…';
  const n = total.value.toLocaleString();
  const inPeriod = activePeriod.value === 'all' ? '' : ` · ${periodLabel(activePeriod.value, periods.value)}`;
  return `${n} ${total.value === 1 ? 'commit' : 'commits'} ${firstParent.value ? 'on HEAD’s first-parent chain' : 'reachable from HEAD'}${inPeriod} · branches ${DASH}`;
});
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Commit History</div>
      <div data-history-subtitle style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ subtitle }}</div>
      <OriginNote kind="history" />
    </div>
    <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
      <button v-for="m in toggles" :key="m.k" :data-toggle="m.k" :disabled="m.disabled || !!issue" :title="m.title" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: m.disabled ? 'not-allowed' : 'pointer', background: m.bg, color: m.fg, whiteSpace: 'nowrap' }">{{ m.l }}</button>
    </div>
    <select class="om-select om-select--md" disabled title="Author filter is not available yet"><option>All authors</option></select>
    <select data-period-select class="om-select om-select--md" aria-label="Period" :value="activePeriod" :disabled="!!issue" title="List commits from this date (inside the analysed history window)" @change="pickPeriod">
      <option v-for="o in periods" :key="o.value" :value="o.value" :disabled="o.disabled" :title="o.title">{{ o.label }}</option>
    </select>
  </div>
  <div v-if="issue" style="flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:24px">
    <div style="max-width:440px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
      <HistoryUnavailable :title="issue.title" :reason="issue.reason" />
    </div>
  </div>
  <div v-else style="flex:1;min-height:0;display:flex">
    <div data-history-scroll @scroll="onScroll" style="flex:1;min-width:0;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
      <div data-stats style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px">
        <div v-for="s in cells" :key="s.key" :data-stat="s.key" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:14px;min-width:0">
          <span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap"><MetricTip :metric="STAT_METRIC[s.key]" :value="s.value">{{ s.label }}</MetricTip></span>
          <span style="font-family:var(--font-mono);font-size:1rem;color:var(--om-text-strong);white-space:nowrap">{{ s.value }}</span>
          <span :title="s.sub" :style="{ fontSize: '.62rem', color: s.warn ? 'var(--om-warning)' : 'var(--om-text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }">{{ s.sub }}</span>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:auto minmax(0,1fr);gap:14px">
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:flex;flex-direction:column;gap:8px">
          <span data-activity style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip metric="commit_activity">Activity · 26 Weeks</MetricTip></span>
          <div style="display:flex;gap:3px">
            <div style="display:grid;grid-template-rows:repeat(7,10px);gap:3px;font-size:.55rem;color:var(--om-text-placeholder);line-height:10px;margin-right:2px"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span></div>
            <div v-for="w in weeks" :key="w.key" data-heat-week style="display:grid;grid-template-rows:repeat(7,10px);gap:3px"><span v-for="d in w.days" :key="d.date" data-heat-day :title="d.tip" :style="{ width: '10px', height: '10px', borderRadius: '2px', background: d.bg }"></span></div>
          </div>
          <div style="display:flex;align-items:center;gap:3px;font-size:.6rem;color:var(--om-text-muted)"><span style="margin-right:3px">less</span><span v-for="c in HEAT_COLORS" :key="c" :style="{ width: '10px', height: '10px', borderRadius: '2px', background: c }"></span><span style="margin-left:3px">more</span></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;min-width:0">
          <div v-for="n in cards" :key="n.key" :data-insight="n.key" :data-disabled="n.disabled ? 'true' : 'false'" :title="n.note" :style="{ flex: 1, display: 'flex', gap: '10px', alignItems: 'flex-start', background: 'var(--om-card)', border: '1px solid var(--om-border)', borderRadius: '8px', padding: '10px 14px', minWidth: 0, opacity: n.disabled ? 0.55 : 1 }">
            <span :class="'mdi ' + n.icon" :style="{ fontSize: '1rem', color: n.fg, marginTop: '1px' }"></span>
            <div style="display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-size:.8rem;font-weight:500;color:var(--om-text-strong)">{{ n.title }}</span><span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);text-wrap:pretty">{{ n.detail }}</span></div>
          </div>
        </div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden;flex-shrink:0">
        <div style="display:flex;align-items:center;gap:14px;padding:10px 16px;border-bottom:1px solid var(--om-border);font-size:.66rem;color:var(--om-text-muted)">
          <span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;margin-right:auto">Git Graph</span>
          <span style="display:flex;align-items:center;gap:5px"><span style="width:8px;height:8px;border-radius:50%;background:var(--om-mint)"></span>HEAD</span>
          <span style="display:flex;align-items:center;gap:5px"><span style="width:8px;height:8px;border-radius:50%;border:2px solid var(--om-text-muted);box-sizing:border-box"></span>merge</span>
          <span v-if="layout.truncated" style="font-family:var(--font-mono)">lanes beyond {{ layout.maxLanes }} collapsed</span>
          <span style="font-family:var(--font-mono)">{{ commits.length.toLocaleString() }} of {{ total.toLocaleString() }} loaded</span>
        </div>
        <div style="position:relative">
          <svg :width="graph.width" :height="graph.height" style="position:absolute;left:6px;top:0;pointer-events:none">
            <line v-for="l in graph.lines" :key="l.key" data-graph-line :x1="l.x1" :y1="l.y1" :x2="l.x2" :y2="l.y2" :style="{ stroke: l.c, strokeWidth: 1.8 }" />
            <path v-for="p in graph.curves" :key="p.key" data-graph-curve :d="p.d" :style="{ fill: 'none', stroke: p.c, strokeWidth: 1.8 }" />
            <template v-for="c in graph.circles" :key="c.key">
              <circle v-if="c.ring" :cx="c.cx" :cy="c.cy" :r="c.r" :style="{ fill: c.fill, stroke: c.stroke, strokeWidth: c.sw }" />
              <circle v-else data-graph-node :cx="c.cx" :cy="c.cy" :r="c.r" :style="{ fill: c.fill, stroke: c.stroke, strokeWidth: c.sw }" />
            </template>
          </svg>
          <div v-for="g in rows" :key="g.sha" data-commit-row :data-sha="g.sha" @click="g.pick" v-hover="'background:var(--om-white-04)'" :style="{ height: ROW_HEIGHT + 'px', boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 92px 84px 72px 64px', gap: '12px', alignItems: 'center', padding: '0 16px 0 ' + (graph.width + 20) + 'px', cursor: 'pointer', background: g.selected ? 'var(--om-mint-tint)' : 'transparent', borderTop: '1px solid var(--om-white-04)', fontSize: '.76rem' }">
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <OmBadge v-if="g.isRevert" kind="flag" tone="yellow" icon="undo-variant">REVERT</OmBadge>
              <span :title="g.subject" :style="{ color: g.isMerge ? 'var(--om-text-muted)' : 'var(--om-text-strong)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }">{{ g.subject }}</span>
            </div>
            <span :title="g.authorTip" style="display:flex;align-items:center;gap:4px;min-width:0"><span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ g.author }}</span><OmBadge v-if="g.badge" data-test="hc-author-badge" kind="flag" :tone="g.badge.tone" :icon="g.badge.icon" :title="g.badge.tip" style="flex-shrink:0">{{ g.badge.label }}</OmBadge></span>
            <span style="font-size:.68rem;color:var(--om-text-muted);white-space:nowrap">{{ g.when }}</span>
            <span style="font-family:var(--font-mono);font-size:.66rem;white-space:nowrap;text-align:right"><span style="color:var(--om-success)">{{ g.added }}</span> <span style="color:var(--om-danger)">{{ g.deleted }}</span></span>
            <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-blue);text-align:right">{{ g.short }}</span>
          </div>
          <div v-if="!rows.length && !loadingPage" style="padding:20px 16px;font-size:.74rem;color:var(--om-text-muted)">No commits.</div>
        </div>
        <div v-if="hasMore" style="display:flex;justify-content:center;padding:10px;border-top:1px solid var(--om-white-04)">
          <button data-load-more class="om-btn om-btn--secondary" :disabled="loadingPage" @click="loadMore">{{ loadingPage ? 'Loading…' : 'Load more commits' }}</button>
        </div>
      </div>
    </div>
    <div data-inspector style="width:340px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);overflow:auto;display:flex;flex-direction:column">
      <div v-if="!inspector" style="padding:20px 16px;font-size:.74rem;color:var(--om-text-muted)">Select a commit to inspect it.</div>
      <template v-else>
        <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;align-items:center;gap:8px;font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-source-commit"></span><span data-inspector-sha :title="inspector.sha" style="color:var(--om-blue)">{{ inspector.short }}</span><span>·</span><span data-inspector-branch title="Branch refs are not analysed" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ inspector.branch }}</span></div>
          <span style="font-size:.9rem;font-weight:600;color:var(--om-text-strong);line-height:1.4">{{ inspector.subject }}</span>
          <span v-if="inspector.body" style="font-size:.72rem;color:var(--om-text);line-height:1.5;white-space:pre-wrap;word-break:break-word">{{ inspector.body }}</span>
          <div style="display:flex;gap:10px;font-size:.7rem;color:var(--om-text-muted)"><span :title="inspector.authorTip" style="font-family:var(--font-mono);color:var(--om-text-value)">{{ inspector.author }}</span><OmBadge v-if="inspector.badge" data-test="hc-inspector-badge" kind="flag" :tone="inspector.badge.tone" :icon="inspector.badge.icon" :title="inspector.badge.tip">{{ inspector.badge.label }}</OmBadge><span :title="inspector.date">{{ inspector.when }}</span><span style="margin-left:auto;font-family:var(--font-mono)"><span style="color:var(--om-success)">{{ inspector.added }}</span> <span style="color:var(--om-danger)">{{ inspector.deleted }}</span></span></div>
          <span v-if="inspector.committer" style="font-size:.64rem;color:var(--om-text-muted)">committed by {{ inspector.committer }}</span>
        </div>
        <div v-if="inspector.notes.length" style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
          <div v-for="n in inspector.notes" :key="n.kind" data-note style="display:flex;gap:8px;align-items:flex-start;font-size:.74rem;color:var(--om-text);line-height:1.45"><OmBadge kind="flag" :tone="n.tone">{{ n.sev }}</OmBadge><span>{{ n.text }}</span></div>
        </div>
        <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
          <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Files Changed · {{ inspector.nf }}</span>
          <div v-for="f in inspector.files" :key="f.path" data-file :data-path="f.path" @click="f.open" v-hover="f.openable ? 'color:var(--om-text-strong)' : ''" :title="f.openable ? 'Open in Files' : 'Deleted — not in HEAD'" :style="{ display: 'grid', gridTemplateColumns: '8px minmax(0,1fr) 70px 40px', gap: '8px', alignItems: 'center', padding: '4px 0', cursor: f.openable ? 'pointer' : 'default', opacity: f.openable ? 1 : 0.6 }">
            <span v-if="f.hot" data-hotspot-dot title="Hotspot at HEAD" style="width:6px;height:6px;border-radius:50%;background:var(--om-danger)"></span>
            <span v-else></span>
            <div style="min-width:0;display:flex;flex-direction:column"><span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ f.name }}</span><span style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ f.dir }}</span></div>
            <div style="display:flex;height:5px;border-radius:2px;overflow:hidden;background:var(--om-inset)"><span data-split-add :style="{ width: f.aw, background: 'var(--om-success)' }"></span><span data-split-del :style="{ width: f.dw, background: 'var(--om-danger)' }"></span></div>
            <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);text-align:right;white-space:nowrap">{{ f.a }} {{ f.d }}</span>
          </div>
        </div>
        <div style="padding:14px 16px">
          <AiExplanationBlock
            :view="whatChangedView"
            title="What changed"
            idle-text="Explain this commit from its message, diff stats and the analysed code."
            loading-text="Explaining this commit…"
            @generate="whatChanged.run()"
            @open-file="(p) => store.openFileAt(p)"
          />
        </div>
      </template>
    </div>
  </div>
</template>
