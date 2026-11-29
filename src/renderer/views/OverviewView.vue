<script setup>
// Overview screen (prototype lines 239–392) on real data (epic 5 FR-030,
// FR-031, FR-033): the summary strip, health score with sub-score bars, Top
// Hotspots, Key Risks and the mini treemap come from the overview:* IPC
// queries over the report_* layer (src/main/queries/reportQueries.js).
// States: loading (first fetch, or stages still running with no report yet —
// "n of m signals ready" from the run's stage events, re-fetched as each stage
// finishes), loaded, and empty (no report for this commit / no repository).
// Recent Activity · Last 14 Days is an AI block (epic 12 FR-078, FR-081): the
// cached summary loads without a request; Generate / Regenerate ask the AI
// service, and its file chips open Files. Coverage is the
// test:source file ratio with the untested-files count (epic 7 FR-048), and
// quality risks (duplication, untested hotspots) arrive in Key Risks. Cycles shows the commit's import-cycle count, and the
// structure risks (import cycles, hidden coupling) arrive in Key Risks with
// the other risks (epic 6 FR-041). The Dependencies sub-score bar and the
// dependency risks (advisories, deprecated direct dependencies, licence flags;
// epic 8 FR-055) open the Dependencies screen. The Secrets sub-score bar
// ("Not analysed" when the secret scan was off) and the secret risks (critical
// provider keys, warning-level entropy hits, masked previews only; epic 9
// FR-060) open the Dependencies screen's Secrets tab. Trends versus the
// previous snapshot (epic 14 FR-089): "▼/▲ n since <date>" on the health
// score and each sub-score (green better, red worse), and the Since Last
// Snapshot card with the new and resolved risks; with a single snapshot the
// card says trends start from the first analysed snapshot (no back-fill).
// Branch switch (epic 14 FR-091): with a repository open but no snapshot for
// HEAD, the empty state reads "This branch hasn't been analysed" with Analyse
// Branch (incremental re-analysis); a HEAD change on window focus re-reads it.
// Single-owner risks (epic 5 FR-150, OVHS-007): when the snapshot did not count
// them (overview.ownershipRisks.counted false), the Ownership / bus factor row
// reads "Off for this repo" with a link to Repository Settings, Key Risks and
// its counts hold no single-owner risks, and the score tooltip says the
// ownership sub-score is not counted. The health score trend shows a marker
// when the previous snapshot counted them differently.
// XLAP-027 (epic 41 §3.6, FR-212): a trend across a weights_version change is
// marked "Scoring method changed" on the health score trend and the Since Last
// Snapshot card, and the Quality bar lists its parts (Anti-patterns in place
// of smells).
// XLAP-029 (epic 41 §3.7a): "How scores are computed" by the Health Score
// title and an (i) on each score bar open Help's Assumptions & scoring.
// Layout (OVHS-008, FR-194), top to bottom: the summary strip; Health | Hotspot
// Map (the map fills the rest of the row); Top Hotspots | Key Risks; Since Last
// Snapshot; Recent Activity at full width.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import {
  fetchOverview, fetchRisks, fetchTopHotspots, fetchExplanation, generateExplanation, regenerateExplanation,
  fetchHealthTrend, fetchRiskChanges,
} from '../data/insightData.js';
import { healthTrendView, riskChangeView } from '../lib/trendModel.js';
import { createExplanationController } from '../lib/aiExplanationModel.js';
import AiExplanationBlock from '../components/AiExplanationBlock.vue';
import { SEV } from '../lib/constants.js';
import { HOTSPOT_VIEW_METRICS, buildHotspotTreemap } from '../lib/hotspotTreemap.js';
import {
  codeLanguageSegments, groupSmallLanguages, summaryCells, subscoreRows, scoreTooltip, riskLink, riskCounts, signalsReady, splitPath,
  ownershipRisksOff, visibleRisks,
} from '../lib/overviewModel.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import { requestOpenAssumptions } from '../lib/helpEvents.js';

const TOP_LIMIT = 6;
const TREEMAP_LIMIT = 200;
// The mini treemap colours tiles by report_hotspot.score (churn × complexity ranking).
const SCORE_METRIC = { ...HOTSPOT_VIEW_METRICS[0], key: 'score', fmt: (v) => `score ${Number(v).toFixed(2)}` };

const store = useInsightStore();
const repo = useRepoStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const res = ref(null);
const loaded = ref(false);
let seq = 0;

async function load() {
  const s = ++seq;
  const [overview, risks, top, healthTrend, riskChanges] = await Promise.all([
    fetchOverview(),
    fetchRisks(),
    fetchTopHotspots({ limit: TOP_LIMIT, treemapLimit: TREEMAP_LIMIT }),
    fetchHealthTrend(),
    fetchRiskChanges(),
  ]);
  if (s !== seq) return;
  res.value = { overview, risks: risks?.risks ?? [], top, healthTrend, riskChanges };
  loaded.value = true;
}

const sig = computed(() => signalsReady(repo.run));
const ovData = computed(() => res.value?.overview ?? null);
const available = computed(() => ovData.value?.available === true);

const ov = computed(() => ({
  loaded: loaded.value && available.value,
  loading: !loaded.value || (sig.value.running && !available.value),
  empty: loaded.value && !available.value && !sig.value.running,
}));

onMounted(() => {
  repo.ensureRun?.();
  load();
});
// FR-033: fill in as stages finish (and once more when the run ends), and
// re-read when HEAD moves to another commit (epic 14 FR-091).
watch(() => [sig.value.ready, repo.run.status, repo.repo?.repoId, repo.repo?.headSha], () => load());

// --- header --------------------------------------------------------------------

const fmtDate = (seconds) =>
  new Date(seconds * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const subtitle = computed(() => {
  const o = ovData.value;
  const sha = (repo.repo?.headSha || o?.commitSha || '').slice(0, 7);
  const parts = [];
  const branch = repo.repo?.branch;
  if (branch || sha) parts.push(branch && sha ? `${branch} @ ${sha}` : branch || sha);
  if (o?.generatedAt) parts.push(`analysed ${fmtDate(o.generatedAt)}`);
  if (o?.summary?.files !== undefined && o?.summary?.files !== null) parts.push(`${Number(o.summary.files).toLocaleString()} files`);
  return parts.join(' · ');
});

// --- panels --------------------------------------------------------------------

// Code languages only (SCORE-007, epic 50 FR-247); the Lines cell's tooltip gives the source / test split.
const langs = computed(() => groupSmallLanguages(codeLanguageSegments(ovData.value?.summary?.languages)));
// Cycles reads the real count once the structure sub-score was analysed
// (epic 6 FR-041); a report without that sub-score keeps the summary's count.
const summary = computed(() => {
  const structure = (ovData.value?.subscores ?? []).find((s) => s.key === 'structure');
  return summaryCells(ovData.value?.summary, { structureAnalysed: structure ? structure.status === 'analysed' : undefined });
});
const ownershipOff = computed(() => ownershipRisksOff(ovData.value));
const subscores = computed(() => subscoreRows(ovData.value?.subscores, { ownershipOff: ownershipOff.value }));
const analysedCount = computed(() => subscores.value.filter((s) => s.analysed && !s.informationOnly).length);
// The dependency sub-score bar opens Dependencies (epic 8 FR-055), the secret
// one its Secrets tab (epic 9 FR-060).
const openSubscore = (s) => {
  if (s.repoSettings) store.openRepoSettings();
  else if (s.link) store.go(s.link.id, s.link.extra);
};
// XLAP-029: Help's Assumptions & scoring, at the health score or one sub-score.
const openAssumptions = (anchor) => requestOpenAssumptions(anchor);
// Navigation hint on the "Off for this repo" link. HELP-004: the sub-score row
// itself has no native title; its label carries the MetricTip, and "Open …"
// sits on the arrow icon.
const OWNERSHIP_OFF_TIP = 'Single-owner files are not counted as risks for this repo. Open Repository Settings';
const score = computed(() => {
  const v = ovData.value?.healthScore;
  return typeof v === 'number' ? String(Math.round(v)) : '—';
});
// The tooltips' current value: the rounded score the screen shows (HELP-004).
const scoreValue = computed(() => (typeof ovData.value?.healthScore === 'number' ? Math.round(ovData.value.healthScore) : null));
const badge = computed(() => ovData.value?.tone ?? { tone: 'neutral', label: null });
const tooltip = computed(() => scoreTooltip(ovData.value));

const topHot = computed(() =>
  (res.value?.top?.hotspots ?? []).map((h) => ({
    key: h.path,
    ...splitPath(h.path),
    path: h.path,
    reason: h.reason,
    open: () => store.go('hotspots', { sel: h.path, metric: 'cxc', explain: 'idle' }),
  })),
);

const shownRisks = computed(() => visibleRisks(res.value?.risks, { ownershipOff: ownershipOff.value }));
// A link with `lines` (security findings) opens Files at those lines.
const followRisk = (link) =>
  link.lines ? store.openFileAt(link.lines.path, link.lines.startLine, link.lines.endLine) : store.go(link.id, link.extra);
const risks = computed(() =>
  shownRisks.value.map((r) => {
    const sev = SEV[r.level] ?? SEV.info;
    const link = riskLink(r);
    return { key: `${r.rank}-${r.title}`, ...sev, sev: sev.label, title: r.title, detail: r.detail, go: () => followRisk(link) };
  }),
);
const riskSummary = computed(() => riskCounts(shownRisks.value));

// --- trends versus the previous snapshot (epic 14 FR-089) ------------------------

const trend = computed(() => healthTrendView(res.value?.healthTrend));
const riskTrend = computed(() => {
  const v = riskChangeView(res.value?.riskChanges);
  const row = (r, open) => {
    const sev = SEV[r.level] ?? SEV.info;
    const link = riskLink(r);
    return { key: `${r.rank}-${r.title}`, ...sev, sev: sev.label, title: r.title, detail: r.detail, go: open ? () => followRisk(link) : undefined };
  };
  // Resolved risks no longer exist at this commit, so they open nothing.
  return { ...v, added: v.added.map((r) => row(r, true)), resolved: v.resolved.map((r) => row(r, false)) };
});

// OVHS-008 (FR-194): the map is laid out for its tile area's measured size, so
// the tiles keep their proportions at any window size. The tile area takes its
// height from the row (its tiles are absolutely placed), so a re-layout cannot
// change the size it measures: no resize loop. Changes of a few pixels and
// zero sizes (a hidden screen) keep the last layout.
const RELAYOUT_PX = 4;
const tmBox = ref(null);
const tmSize = ref({ W: 1000, H: 330 });
let tmObserver = null;
function measureTreemap(width, height) {
  if (!(width > 0 && height > 0)) return;
  const { W, H } = tmSize.value;
  if (Math.abs(width - W) <= RELAYOUT_PX && Math.abs(height - H) <= RELAYOUT_PX) return;
  tmSize.value = { W: Math.round(width), H: Math.round(height) };
}
function stopTreemapObserver() {
  tmObserver?.disconnect();
  tmObserver = null;
}
watch(tmBox, (el) => {
  stopTreemapObserver();
  if (!el || typeof ResizeObserver === 'undefined') return;
  tmObserver = new ResizeObserver((entries) => {
    const r = entries[entries.length - 1]?.contentRect;
    if (r) measureTreemap(r.width, r.height);
  });
  tmObserver.observe(el);
}, { flush: 'post' });
onBeforeUnmount(stopTreemapObserver);

const tmSmall = computed(() =>
  buildHotspotTreemap({
    files: (res.value?.top?.treemap ?? []).map((t) => ({ path: t.path, modulePath: t.modulePath, loc: t.loc, metrics: { score: t.score } })),
    metric: SCORE_METRIC,
    sel: S.sel,
    theme: store.theme,
    W: tmSize.value.W,
    H: tmSize.value.H,
    onPick: (p) => store.setState({ sel: p, explain: 'idle' }),
  }),
);

// FR-078: the last-14-days AI summary, reloaded from the cache for each repo / commit.
const ACTIVITY_WINDOW = '14d';
const activity = createExplanationController({
  kind: 'activity', fetch: fetchExplanation, generate: generateExplanation, regenerate: regenerateExplanation,
});
const activityView = computed(() => activity.view());
watch(() => [repo.repo?.repoId, repo.repo?.headSha], () => activity.load(ACTIVITY_WINDOW), { immediate: true });

const goReport = () => store.go('report');
const goHotspots = () => store.go('hotspots');
// Epic 14 FR-091: HEAD on a branch or commit with no snapshot. Analyse Branch
// starts an incremental re-analysis (only new blobs and commits are read).
const analyse = () => (repo.repo ? repo.reanalyse() : store.go('welcome'));
const headLabel = computed(() => {
  const r = repo.repo;
  if (!r) return '';
  const sha = (r.headSha || '').slice(0, 7);
  return r.branch ? (sha ? `${r.branch} @ ${sha}` : r.branch) : sha ? `detached HEAD @ ${sha}` : '';
});
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="flex:1;display:flex;flex-direction:column;gap:2px;min-width:0">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Overview</div>
      <div v-if="subtitle" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ subtitle }}</div>
    </div>
    <div style="display:flex;align-items:center;gap:14px;font-size:.68rem;color:var(--om-text-muted)">
      <span style="display:flex;align-items:center;gap:5px"><span class="mdi mdi-function-variant" style="color:var(--om-text-label)"></span>Computed</span>
      <span style="display:flex;align-items:center;gap:5px;color:var(--ai)"><span class="mdi mdi-creation"></span>AI-interpreted</span>
    </div>
    <OmButton variant="secondary" icon="export-variant" @click="goReport">Share</OmButton>
  </div>

  <div v-if="ov.loaded" style="flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div v-if="sig.running" data-test="ov-progress" style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Updating — {{ sig.ready }} of {{ sig.total }} signals ready</div>

    <div data-test="ov-summary" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:minmax(220px,1.6fr) repeat(7,minmax(0,1fr));gap:16px;align-items:center">
      <div style="display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;height:6px;border-radius:3px;overflow:hidden;gap:2px;background:var(--om-inset)">
          <div v-for="l in langs" :key="l.key" :title="l.title" :style="{ width: l.w, background: l.c }"></div>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:4px 10px;font-size:.66rem;color:var(--om-text-muted)">
          <span v-for="l in langs" :key="l.key" data-test="ov-lang" :title="l.title" style="display:flex;align-items:center;gap:4px"><span :style="{ width: '6px', height: '6px', borderRadius: '2px', background: l.c }"></span>{{ l.name }} <span style="font-family:var(--font-mono)">{{ l.pct }}</span></span>
          <span v-if="!langs.length">No languages detected</span>
        </div>
      </div>
      <div v-for="s in summary" :key="s.k" data-test="ov-cell" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:14px">
        <MetricTip :metric="s.metric" :value="s.value" :note="s.tip || ''"><span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">{{ s.k }}</span></MetricTip>
        <span :style="s.na ? { fontSize: '.78rem', color: 'var(--om-text-placeholder)' } : { fontFamily: 'var(--font-mono)', fontSize: '1rem', color: 'var(--om-text-strong)' }">{{ s.v }}</span>
        <span data-test="ov-cell-sub" style="font-size:.62rem;color:var(--om-text-muted);white-space:nowrap"><MetricTip v-if="s.subMetric" :metric="s.subMetric">{{ s.sub }}</MetricTip><template v-else>{{ s.sub }}</template></span>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:minmax(260px,300px) minmax(0,1fr);gap:14px">
      <div data-test="ov-health" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:14px">
        <div style="display:flex;justify-content:space-between;align-items:center"><MetricTip metric="health_score" :value="scoreValue" :note="tooltip"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Health Score</span></MetricTip><span style="display:flex;align-items:center;gap:8px"><a data-test="ov-assumptions-link" @click="openAssumptions('health')" title="Every sub-score's weight, limit and formula, in Help" style="font-size:.64rem;cursor:pointer;white-space:nowrap">How scores are computed</a><span class="mdi mdi-function-variant" style="color:var(--om-text-muted)" :title="`Computed from ${analysedCount} deterministic signals`"></span></span></div>
        <div style="display:flex;align-items:flex-end;gap:10px">
          <MetricTip metric="health_score" :value="scoreValue" :note="tooltip" style="font-size:3.4rem;font-weight:300;line-height:.9;color:var(--om-text-strong);font-family:var(--font-mono)"><span data-test="ov-score">{{ score }}</span></MetricTip>
          <div style="display:flex;flex-direction:column;gap:4px;padding-bottom:2px">
            <OmBadge v-if="badge.label" kind="flag" :tone="badge.tone">{{ badge.label }}</OmBadge>
            <MetricTip v-if="ovData?.provisional !== false" metric="health_score" :value="scoreValue" :note="tooltip"><span data-test="ov-provisional" style="font-size:.68rem;color:var(--om-text-muted);cursor:help">Provisional</span></MetricTip>
            <MetricTip v-if="trend.health" metric="trend_delta"><span style="display:flex;align-items:center;gap:4px"><span data-test="ov-score-trend" :data-tone="trend.health.tone" :title="trend.health.tip" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.68rem', fontWeight: 500, color: trend.health.fg, whiteSpace: 'nowrap' }">{{ trend.health.text }}</span><span v-if="trend.boundary" data-test="ov-score-trend-boundary" class="mdi mdi-ruler" :title="trend.boundary.tip" style="font-size:.72rem;color:var(--om-tone-blue-fg);cursor:help"></span><span v-if="trend.ownershipMarker" data-test="ov-score-trend-marker" class="mdi mdi-account-switch-outline" :title="trend.ownershipMarker.tip" style="font-size:.72rem;color:var(--om-tone-blue-fg);cursor:help"></span></span></MetricTip>
            <span v-if="trend.scoringMarker" data-test="ov-scoring-method-changed" :title="trend.scoringMarker.tip" style="display:inline-flex;align-items:center;font-size:.62rem;color:var(--om-tone-blue-fg);border:1px dashed var(--om-tone-blue-fg);border-radius:4px;padding:0 4px;white-space:nowrap;cursor:help">{{ trend.scoringMarker.label }}</span>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:9px">
          <div v-for="s in subscores" :key="s.key" data-test="ov-subscore" :data-link="s.link ? s.link.id : s.repoSettings ? 'repo-settings' : null" @click="openSubscore(s)" :style="{ display: 'flex', flexDirection: 'column', gap: '3px', cursor: s.link || s.repoSettings ? 'pointer' : 'default' }">
            <div style="display:flex;justify-content:space-between;font-size:.72rem"><span style="color:var(--om-text-label)"><MetricTip :metric="s.metric" :value="s.value" :note="s.note">{{ s.label }}</MetricTip><span v-if="s.link" class="mdi mdi-arrow-right" :title="`Open ${s.label}`" style="margin-left:4px;color:var(--om-text-muted)"></span><button type="button" data-test="ov-subscore-assumptions" :data-anchor="`health.${s.key}`" @click.stop="openAssumptions(`health.${s.key}`)" :title="`How ${s.label} is computed`" :aria-label="`How ${s.label} is computed`" class="mdi mdi-information-outline" style="margin-left:4px;border:none;background:transparent;padding:0;font-size:.72rem;line-height:1;color:var(--om-text-muted);cursor:pointer"></button></span><a v-if="s.off" data-test="ov-subscore-off-link" @click.stop="openSubscore(s)" :title="OWNERSHIP_OFF_TIP" style="display:flex;align-items:center;gap:4px;cursor:pointer;color:var(--om-text-muted)">{{ s.v }}<span class="mdi mdi-cog-outline"></span></a><span v-else style="display:flex;align-items:baseline;gap:8px"><span v-if="s.informationOnly" data-test="ov-subscore-info-only" title="Shown for information: not part of the health score" style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap">{{ s.infoLabel }}</span><MetricTip v-if="trend.subscores[s.key]" metric="trend_delta"><span data-test="ov-subscore-trend" :data-tone="trend.subscores[s.key].tone" :title="trend.subscores[s.key].tip" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.62rem', color: trend.subscores[s.key].fg, whiteSpace: 'nowrap' }">{{ trend.subscores[s.key].text }}</span></MetricTip><span data-test="ov-subscore-value" :style="s.analysed ? { fontFamily: 'var(--font-mono)', color: s.fg } : { color: 'var(--om-text-placeholder)' }">{{ s.v }}</span></span></div>
            <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: s.w, background: s.fg }"></div></div>
            <div v-if="s.partsText" data-test="ov-subscore-parts" :title="`Quality parts: ${s.partsText}`" style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ s.partsText }}</div>
          </div>
        </div>
      </div>

      <div data-test="ov-map" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 16px;display:flex;flex-direction:column;gap:10px;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><MetricTip metric="churn_x_complexity" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Hotspot Map · Churn × Complexity</MetricTip><div style="display:flex;align-items:center;gap:14px"><div style="display:flex;align-items:center;gap:3px;font-size:.62rem;color:var(--om-text-muted)"><span>low</span><span v-for="(c, i) in tmSmall.legend" :key="i" :style="{ width: '14px', height: '8px', borderRadius: '2px', background: c }"></span><span>high</span></div><a data-test="ov-map-open" @click="goHotspots" style="font-size:.7rem;cursor:pointer;white-space:nowrap">Open Hotspots →</a></div></div>
        <div ref="tmBox" data-test="ov-treemap" @click="goHotspots" style="position:relative;flex:1;min-height:300px;border-radius:4px;overflow:hidden;cursor:pointer;background:var(--om-inset)">
          <div v-for="c in tmSmall.cells" :key="c.key" data-test="ov-tile" @click="c.pick" :style="{ position: 'absolute', left: c.l, top: c.t, width: c.w, height: c.h, background: c.bg, border: '1px solid var(--om-card)', boxSizing: 'border-box', padding: '3px 5px', overflow: 'hidden', color: c.fg, fontFamily: 'var(--font-mono)', fontSize: '.6rem', whiteSpace: 'nowrap' }" :title="c.tip">{{ c.name }}</div>
          <div v-if="!tmSmall.cells.length" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:.75rem;color:var(--om-text-muted)">No hotspots to map.</div>
        </div>
      </div>
    </div>

    <div style="display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:14px">
      <div data-test="ov-hotspots" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;display:flex;flex-direction:column;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><MetricTip metric="churn_x_complexity"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Top Hotspots</span></MetricTip><a @click="goHotspots" style="font-size:.7rem;cursor:pointer">Open Hotspots →</a></div>
        <div v-for="h in topHot" :key="h.key" data-test="ov-hotspot" @click="h.open" v-hover="'background:var(--om-card-raised)'" :title="h.path" style="display:flex;flex-direction:column;gap:2px;padding:8px 16px;border-top:1px solid var(--om-border);cursor:pointer;min-width:0">
          <div style="display:flex;align-items:baseline;gap:8px;min-width:0"><span style="font-family:var(--font-mono);font-size:.75rem;color:var(--om-text-strong);white-space:nowrap">{{ h.name }}</span><span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ h.dir }}</span></div>
          <span style="font-size:.68rem;color:var(--om-text-value);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ h.reason }}</span>
        </div>
        <div v-if="!topHot.length" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No hotspots ranked for this commit.</div>
      </div>

      <div data-test="ov-risks" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;display:flex;flex-direction:column;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><MetricTip metric="key_risk_severity"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Key Risks</span></MetricTip><span style="font-size:.68rem;color:var(--om-text-muted)">{{ riskSummary }}</span></div>
        <div v-for="r in risks" :key="r.key" data-test="ov-risk" @click="r.go" v-hover="'background:var(--om-card-raised)'" style="display:flex;gap:10px;padding:9px 16px;border-top:1px solid var(--om-border);cursor:pointer;align-items:flex-start">
          <span :class="'mdi ' + r.icon" :style="{ color: r.fg, fontSize: '.95rem', marginTop: '1px' }"></span>
          <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
            <span style="font-size:.78rem;color:var(--om-text-strong);font-weight:500">{{ r.title }}</span>
            <span :title="r.detail" style="font-family:var(--font-mono);font-size:.65rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.detail }}</span>
          </div>
          <OmBadge kind="flag" :tone="r.tone">{{ r.sev }}</OmBadge>
        </div>
        <div v-if="!risks.length" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No risks found for this commit.</div>
      </div>
    </div>

    <div data-test="ov-trend" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;display:flex;flex-direction:column;min-width:0">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Since Last Snapshot</span><span style="display:flex;align-items:center;gap:8px"><span v-if="trend.scoringMarker" data-test="ov-scoring-method-changed" :title="trend.scoringMarker.tip" style="font-size:.62rem;color:var(--om-tone-blue-fg);border:1px dashed var(--om-tone-blue-fg);border-radius:4px;padding:0 4px;white-space:nowrap;cursor:help">{{ trend.scoringMarker.label }}</span><span v-if="trend.hasTrend && riskTrend.summary" style="font-size:.68rem;color:var(--om-text-muted)">{{ riskTrend.summary }}</span></span></div>
      <div v-if="!trend.hasTrend" data-test="ov-trend-note" style="display:flex;gap:8px;align-items:flex-start;padding:10px 16px 14px;border-top:1px solid var(--om-border);font-size:.75rem;line-height:1.5;color:var(--om-text-muted)"><span class="mdi mdi-chart-timeline-variant" style="font-size:.95rem"></span><span>{{ trend.note }}</span></div>
      <div v-else style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);border-top:1px solid var(--om-border)">
        <div style="display:flex;flex-direction:column;min-width:0;border-right:1px solid var(--om-border)">
          <span style="padding:8px 16px 4px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-danger)">New risks · {{ riskTrend.added.length }}</span>
          <div v-for="r in riskTrend.added" :key="r.key" data-test="ov-new-risk" @click="r.go" v-hover="'background:var(--om-card-raised)'" style="display:flex;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);cursor:pointer;align-items:center">
            <span :class="'mdi ' + r.icon" :style="{ color: r.fg, fontSize: '.9rem' }"></span>
            <span :title="r.detail" style="flex:1;min-width:0;font-size:.76rem;color:var(--om-text-strong);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.title }}</span>
            <OmBadge kind="flag" :tone="r.tone">{{ r.sev }}</OmBadge>
          </div>
          <div v-if="!riskTrend.added.length" style="padding:8px 16px 12px;font-size:.72rem;color:var(--om-text-muted)">No new risks.</div>
        </div>
        <div style="display:flex;flex-direction:column;min-width:0">
          <span style="padding:8px 16px 4px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-success)">Resolved · {{ riskTrend.resolved.length }}</span>
          <div v-for="r in riskTrend.resolved" :key="r.key" data-test="ov-resolved-risk" style="display:flex;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);align-items:center">
            <span class="mdi mdi-check-circle-outline" style="color:var(--om-success);font-size:.9rem"></span>
            <span :title="r.detail" style="flex:1;min-width:0;font-size:.76rem;color:var(--om-text-value);text-decoration:line-through;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.title }}</span>
            <OmBadge kind="flag" :tone="r.tone">{{ r.sev }}</OmBadge>
          </div>
          <div v-if="!riskTrend.resolved.length" style="padding:8px 16px 12px;font-size:.72rem;color:var(--om-text-muted)">No resolved risks.</div>
        </div>
      </div>
    </div>

    <div data-test="ov-activity" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Recent Activity · Last 14 Days</span>
      </div>
      <AiExplanationBlock
        :view="activityView"
        title="Summary"
        idle-text="Summarise the last 14 days of commits: what changed, where, and why."
        loading-text="Summarising recent commits…"
        @generate="activity.run()"
        @open-file="(p) => store.openFileAt(p)"
      />
    </div>
  </div>

  <div v-if="ov.empty" data-test="ov-empty" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:440px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-chart-box-outline" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <template v-if="repo.repo">
        <div data-test="ov-branch-empty" style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">This branch hasn’t been analysed</div>
        <div v-if="headLabel" data-test="ov-branch-head" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-label)"><span class="mdi mdi-source-branch"></span> {{ headLabel }}</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">HEAD is on a commit with no snapshot yet. Analyse it to see its health score, hotspots and risks — only new files and commits are read.</div>
        <OmButton variant="primary" icon="play" :disabled="repo.busy" @click="analyse">Analyse Branch</OmButton>
        <span style="font-size:.68rem;color:var(--om-text-placeholder)">Turn on “Auto re-analyse on branch switch” in Settings to do this automatically.</span>
      </template>
      <template v-else>
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">No repository is open.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Open a repository to see its health score, hotspots and risks.</div>
        <OmButton variant="primary" icon="folder-open-outline" @click="analyse">Open Repository</OmButton>
      </template>
    </div>
  </div>

  <div v-if="ov.loading" data-test="ov-loading" style="flex:1;overflow:hidden;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span><template v-if="sig.running">Computing health score — {{ sig.ready }} of {{ sig.total }} signals ready</template><template v-else>Loading overview…</template></div>
    <div style="height:70px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border)"></div>
    <div style="display:grid;grid-template-columns:300px minmax(0,1fr);gap:14px">
      <div style="height:320px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border);padding:16px;display:flex;flex-direction:column;gap:12px"><div style="width:40%;height:10px;border-radius:3px;background:var(--om-inset)"></div><div style="width:50%;height:44px;border-radius:4px;background:var(--om-inset)"></div><div style="height:8px;border-radius:3px;background:var(--om-inset)"></div><div style="height:8px;border-radius:3px;background:var(--om-inset);width:80%"></div><div style="height:8px;border-radius:3px;background:var(--om-inset);width:65%"></div></div>
      <div style="height:320px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border);padding:12px 16px 16px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box"><div style="width:30%;height:10px;border-radius:3px;background:var(--om-inset)"></div><div style="flex:1;border-radius:4px;background:var(--om-inset)"></div></div>
    </div>
    <div style="display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);gap:14px">
      <div style="height:200px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border);padding:16px;display:flex;flex-direction:column;gap:14px"><div style="width:30%;height:10px;border-radius:3px;background:var(--om-inset)"></div><div style="height:12px;border-radius:3px;background:var(--om-inset)"></div><div style="height:12px;border-radius:3px;background:var(--om-inset);width:90%"></div><div style="height:12px;border-radius:3px;background:var(--om-inset);width:75%"></div></div>
      <div style="height:200px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border);padding:16px;display:flex;flex-direction:column;gap:14px"><div style="width:30%;height:10px;border-radius:3px;background:var(--om-inset)"></div><div style="height:12px;border-radius:3px;background:var(--om-inset)"></div><div style="height:12px;border-radius:3px;background:var(--om-inset);width:70%"></div></div>
    </div>
  </div>
</template>
