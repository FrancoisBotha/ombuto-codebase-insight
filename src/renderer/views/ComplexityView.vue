<script setup>
// Complexity screen (prototype lines 498–603; logic in more(), the S.cxTh block).
// Real data (epic 2 FR-013): the stat strip, distribution, long tail, average
// CC by module and most-complex table all come from the complexity:summary IPC
// query for HEAD. The thresholds toggle (10/20 or 15/30, S.cxTh) re-queries and
// re-colours the screen and is persisted in main's electron-store settings
// (FR-014). The detail's Open File opens Files at the function's lines (FR-017).
// Metrics the schema doesn't carry (MI, Ret, Cov, Halstead) and the 12-month
// trend (no back-fill, epic 14 §3) show "—" / "Not measured"; AI refactoring
// candidates stay empty (epic 2 §3, out of scope). The Δ column and the Rising
// filter compare each function's cyclomatic complexity with the previous
// snapshot (epic 14 FR-089, trends:complexity); Rising lists every function
// whose complexity rose, largest rise first. With a single snapshot Δ is "—"
// and Rising stays disabled.
// Each Most Complex Functions row ends in a Call graph button (CALLG-009,
// epic 19 FR-135) that opens Diagrams on that function's call graph.
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchComplexity, fetchComplexityDeltas, loadThresholds, saveThresholds } from '../data/insightData.js';
import { SEV } from '../lib/constants.js';
import { TREND_START_NOTE, complexityDeltaCell } from '../lib/trendModel.js';
import { callGraphScope } from '../lib/callGraphEntryModel.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';

const DASH = '—';
const NOT_MEASURED = 'Not measured';
const PRESETS = [['10/20', '10 / 20'], ['15/30', '15 / 30']];
const DEFAULT_PRESET = '10/20';
const TABLE_LIMIT = 100;
const isPreset = (v) => PRESETS.some(([id]) => id === v);

const store = useInsightStore();
const S = store.state;

/** Active preset and its warn/critical pair. */
const preset = computed(() => (isPreset(S.cxTh) ? S.cxTh : DEFAULT_PRESET));
const limits = computed(() => {
  const [warn, critical] = preset.value.split('/').map(Number);
  return { warn, critical };
});

const res = ref(null);
/** trends:complexity answer (every function's Δ versus the previous snapshot), or null. */
const deltas = ref(null);
const loading = ref(true);
let ready = false;
let requested = null;
let seq = 0;

async function load() {
  const s = ++seq;
  requested = preset.value;
  const { warn, critical } = limits.value;
  let r = null;
  let d = null;
  try {
    [r, d] = await Promise.all([fetchComplexity({ warn, critical, limit: TABLE_LIMIT }), fetchComplexityDeltas()]);
  } catch {
    r = null;
  }
  if (s !== seq) return;
  res.value = r;
  deltas.value = d;
  loading.value = false;
}

watch(preset, (p) => {
  if (ready && p !== requested) load();
});

onMounted(async () => {
  // FR-014: start on the persisted preset unless this session already picked one.
  if (S.cxTh === undefined) {
    const stored = await loadThresholds();
    if (S.cxTh === undefined && isPreset(stored)) store.setState({ cxTh: stored });
  }
  ready = true;
  load();
});

function pickPreset(p) {
  if (p === preset.value) return;
  store.setState({ cxTh: p });
  saveThresholds(p);
}

const fmtN = (v) => Number(v).toLocaleString();
const pct = (x) => Math.round(x * 100) + '%';

const fcol = (b) => (b === 'critical' ? 'var(--om-danger)' : b === 'warning' ? 'var(--om-warning)' : 'var(--om-blue)');
const bandAt = ({ warn: W, critical: C }) => (v) => (v > C ? 'critical' : v > W ? 'warning' : 'info');
const hasData = (R) => !!R && (R.stats?.functions ?? 0) > 0;

// CXPERF-002 (epic 54 FR-263): the screen model is split by what it depends on,
// so selecting a row or a filter pill does not rebuild the query-only panels.
//   head   — preset, loading state and the query result's commit;
//   panels — stat strip, histogram, long tail, module list: query result + thresholds;
//   table  — shaped rows, the delta lookup, Rising list and counts: query result,
//            deltas + thresholds (built once per query result);
//   view   — filter pills, visible rows and the selected function: table + cxF / cxSel.
const head = computed(() => {
  const R = res.value;
  const { warn: W, critical: C } = limits.value;
  return {
    thTabs: PRESETS.map(([id, label]) => ({
      id, label, active: id === preset.value,
      bg: id === preset.value ? 'var(--om-card-raised)' : 'transparent',
      fg: id === preset.value ? 'var(--om-text-strong)' : 'var(--om-text-muted)',
      pick: () => pickPreset(id),
    })),
    warn: W, crit: C,
    sha: R?.commitSha ? R.commitSha.slice(0, 7) : '',
    loading: loading.value,
    has: hasData(R),
    // HELP-004: the glossary's CC bands are the default 10 / 20 preset; with
    // another preset the tooltips show no band and say which thresholds apply.
    bandOk: preset.value === DEFAULT_PRESET,
    ccNote: preset.value === DEFAULT_PRESET ? '' : 'This screen colours at your ' + W + ' / ' + C + ' thresholds.',
  };
});

/** Stat strip, histogram, long tail and module list: the query result only. */
const panels = computed(() => {
  const R = res.value;
  if (!hasData(R)) return null;
  const { warn: W, critical: C } = limits.value;
  const band = bandAt(limits.value);
  const st = R.stats;
  const stats = [
    { k: 'Functions', metric: 'function_count', value: st.functions, v: fmtN(st.functions), sub: fmtN(st.files) + (st.files === 1 ? ' file' : ' files'), fg: 'var(--om-text-muted)' },
    { k: 'Median CC', metric: 'median_cc', value: st.medianCc, v: fmtN(st.medianCc), sub: 'cyclomatic', fg: 'var(--om-text-muted)' },
    { k: 'P90 CC', metric: 'p90_cc', value: st.p90Cc, v: fmtN(st.p90Cc), sub: 'cyclomatic', fg: 'var(--om-text-muted)' },
    { k: 'Over ' + W, metric: 'functions_over_threshold', value: st.overWarn, v: fmtN(st.overWarn), sub: 'warning', fg: 'var(--om-warning)' },
    { k: 'Over ' + C, metric: 'functions_over_threshold', value: st.overCritical, v: fmtN(st.overCritical), sub: 'critical', fg: 'var(--om-danger)' },
    { k: 'Avg MI', metric: null, v: DASH, sub: NOT_MEASURED, fg: 'var(--om-text-muted)', tip: NOT_MEASURED },
  ];

  const maxBucket = Math.max(1, ...R.histogram.map((b) => b.functions));
  const hist = R.histogram.map((b) => ({
    l: b.label,
    n: fmtN(b.functions),
    h: Math.max(2, Math.sqrt(b.functions / maxBucket) * 100).toFixed(1) + '%',
    bg: fcol(band(b.min)),
  }));

  const LT = R.longTail;
  const tail = {
    threshold: LT.threshold,
    any: LT.functionsOver > 0,
    n: LT.top.length,
    pct: pct(LT.topShare),
    rest: pct(1 - LT.topShare),
    others: LT.others.functions + (LT.others.functions === 1 ? ' other function' : ' other functions'),
    segs: LT.top.map((t, i) => ({ w: (t.share * 100).toFixed(2) + '%', op: i % 2 ? 0.7 : 1, tip: t.name + ' · +' + t.excess + ' over ' + LT.threshold })),
    top3: LT.top.slice(0, 3).map((t) => ({ id: t.symbolId, fn: t.name, file: t.path.split('/').pop(), share: pct(t.share) })),
  };

  const maxAvg = Math.max(1, ...R.modules.map((m) => m.avgCc));
  const mods = R.modules.map((m) => ({
    m: m.modulePath || '.',
    value: m.avgCc,
    avg: m.avgCc.toFixed(1),
    w: (m.avgCc / maxAvg) * 100 + '%',
    bg: fcol(m.avgCc > W ? 'critical' : m.avgCc > W / 2 ? 'warning' : 'info'),
    over: m.overCritical ? m.overCritical + ' over ' + C : '',
    tip: m.functions + ' functions · max CC ' + m.maxCc,
  }));

  return { stats, hist, tail, mods };
});

/** Shaped rows, delta lookup, Rising list and counts: built once per query result. */
const table = computed(() => {
  const R = res.value;
  if (!hasData(R)) return null;
  const band = bandAt(limits.value);

  // FR-089: Δ versus the previous snapshot, by symbol id (current commit's symbols).
  const D = deltas.value?.hasTrend ? deltas.value : null;
  const deltaBy = new Map((D?.functions ?? []).map((d) => [d.symbolId, d]));
  const shape = (f) => ({
    ...f,
    file: f.path.split('/').pop(),
    dir: f.path.split('/').slice(0, -1).join('/') || '.',
    range: f.endLine == null ? String(f.startLine) : f.startLine + '–' + f.endLine,
    b: band(f.cyclomatic),
    d: complexityDeltaCell(D ? deltaBy.get(f.symbolId) ?? null : null, D?.previous ?? null),
  });
  const all = R.topFunctions.map(shape);
  const top = new Map(all.map((f) => [f.symbolId, f]));
  // Rising: every function whose complexity rose (not only the most complex),
  // largest rise first; functions outside the table carry what the delta row has.
  const rising = (D?.functions ?? [])
    .filter((d) => d.rising)
    .map((d) => top.get(d.symbolId) ?? shape({
      symbolId: d.symbolId, name: d.name, qualifiedName: d.qualifiedName, kind: d.kind, path: d.path,
      startLine: d.startLine, endLine: null, lines: null, cyclomatic: d.cyclomatic, cognitive: d.cognitive, maxNesting: null, params: null,
    }));
  const counts = {
    all: all.length, critical: all.filter((f) => f.b === 'critical').length, warning: all.filter((f) => f.b === 'warning').length,
    rising: D ? D.rising : null,
  };
  const maxCc = Math.max(1, ...all.map((f) => f.cyclomatic), ...rising.map((f) => f.cyclomatic));
  // Row cells that do not depend on the selection, decorated once per shaped function.
  const rowOf = new Map();
  const decorate = (f) => {
    let r = rowOf.get(f);
    if (!r) {
      r = {
        ...f,
        key: f.symbolId,
        w: Math.min(100, (f.cyclomatic / maxCc) * 100) + '%',
        bar: fcol(f.b), sev: SEV[f.b].label, tone: SEV[f.b].tone,
        nest: f.maxNesting ?? DASH,
        par: f.params ?? DASH,
        nestFg: f.maxNesting >= 5 ? 'var(--om-warning)' : 'var(--om-text-value)',
        parFg: f.params >= 5 ? 'var(--om-warning)' : 'var(--om-text-value)',
        pick: () => store.setState({ cxSel: f.symbolId }),
        callTip: 'Call graph of ' + (f.qualifiedName || f.name) + '() (Diagrams → Call graph)',
        callGraph: () => {
          const scope = callGraphScope(f.path, f);
          if (scope) store.openDiagram('call_graph', scope);
        },
      };
      rowOf.set(f, r);
    }
    return r;
  };
  for (const f of all) decorate(f);
  for (const f of rising) decorate(f);
  const bySymbol = new Map();
  for (const f of [...all, ...rising]) if (!bySymbol.has(f.symbolId)) bySymbol.set(f.symbolId, f);
  return { all, rising, counts, rowOf, bySymbol };
});

/** Filter pills, visible rows and the selected function: depend on cxF / cxSel. */
const view = computed(() => {
  const T = table.value;
  if (!T) return null;
  const { all, rising, counts, rowOf, bySymbol } = T;
  const cf = counts[S.cxF] !== undefined && counts[S.cxF] !== null ? S.cxF : 'all';
  const fns = cf === 'rising' ? rising : all.filter((f) => cf === 'all' || f.b === cf);
  const sel = bySymbol.get(S.cxSel) || fns[0] || all[0];

  const filters = [['all', 'All'], ['critical', 'Critical'], ['warning', 'Warning'], ['rising', 'Rising']].map(([k, l]) => {
    const enabled = counts[k] !== null;
    return {
      k, l, enabled, n: enabled ? String(counts[k]) : DASH,
      tip: enabled ? (k === 'rising' ? 'Functions whose cyclomatic complexity rose since the previous snapshot' : null) : TREND_START_NOTE,
      bg: cf === k ? 'var(--om-mint-tint-strong)' : 'transparent',
      fg: cf === k ? 'var(--om-mint)' : enabled ? 'var(--om-text-muted)' : 'var(--om-text-placeholder)',
      bd: cf === k ? 'rgba(109,212,160,.35)' : 'var(--om-border)',
      pick: () => {
        if (enabled) store.setState({ cxF: k });
      },
    };
  });

  return {
    filters,
    rows: fns.map((f) => ({ ...rowOf.get(f), selected: f.symbolId === sel.symbolId })),
    empty: fns.length === 0,
    emptyText: cf === 'rising' ? 'No function’s complexity rose since the previous snapshot.' : 'No functions in this band at the current thresholds.',
    sel: {
      fn: sel.name, path: sel.path, lines: sel.range,
      tip: (sel.qualifiedName || sel.name) + ' · ' + sel.kind,
      open: () => store.openFileAt(sel.path, sel.startLine, sel.endLine),
      m: [
        ['Cyclomatic', sel.cyclomatic, 'cyclomatic_complexity'], ['Cognitive', sel.cognitive, 'cognitive_complexity'],
        ['Max nesting', sel.maxNesting, 'max_nesting'], ['Parameters', sel.params, 'param_count'],
        ['Return points', null], ['Lines', sel.lines, 'function_length'], ['Maintainability', null], ['Coverage', null],
        ['Halstead volume', null], ['Difficulty', null], ['Effort', null], ['Est. bugs', null],
      ].map(([k, v, metric]) => (v == null ? { k, v: DASH, tip: NOT_MEASURED, metric: null, value: null } : { k, v: fmtN(v), tip: null, metric: metric ?? null, value: v })),
    },
  };
});

/** The template's model: the parts above composed; each part keeps its identity. */
const cx = computed(() => {
  const base = head.value;
  if (!base.has || !panels.value || !view.value) return base;
  return { ...base, ...panels.value, ...view.value };
});

const GRID = 'minmax(0,1.2fr) minmax(0,1.2fr) 110px 40px 40px 46px 34px 40px 50px 44px 80px 24px';
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Complexity</div>
      <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Per function · cyclomatic, cognitive, nesting<template v-if="cx.sha"> · HEAD @ {{ cx.sha }}</template></div>
    </div>
    <span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Thresholds · warn / critical</span>
    <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
      <button v-for="m in cx.thTabs" :key="m.id" :data-th="m.id" :data-active="String(m.active)" @click="m.pick" :style="{ border: 'none', fontFamily: 'var(--font-mono)', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: m.bg, color: m.fg }">{{ m.label }}</button>
    </div>
  </div>

  <div v-if="!cx.has" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px 20px">
    <div v-if="cx.loading" style="font-size:.8rem;color:var(--om-text-muted)">Loading…</div>
    <div v-else data-cx-empty style="max-width:440px;display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center">
      <span class="mdi mdi-chart-histogram" style="font-size:1.8rem;color:var(--om-text-placeholder)"></span>
      <span style="font-size:.92rem;font-weight:600;color:var(--om-text-strong)">No functions analysed yet</span>
      <span style="font-size:.76rem;line-height:1.55;color:var(--om-text-muted)">Function complexity appears here once the repository has been analysed and it contains functions in a supported language (TypeScript, JavaScript, Python, Java, C#, Go, Rust, Ruby, C, C++ or SQL).</span>
    </div>
  </div>

  <div v-else style="flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:16px">
      <div v-for="s in cx.stats" :key="s.k" :data-stat="s.k" :title="s.tip || null" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:14px;min-width:0">
        <MetricTip v-if="s.metric" :metric="s.metric" :value="s.value" style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap">{{ s.k }}</MetricTip>
        <span v-else style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap">{{ s.k }}</span>
        <span style="font-family:var(--font-mono);font-size:1.1rem;color:var(--om-text-strong)">{{ s.v }}</span>
        <span :style="{ fontSize: '.62rem', color: s.fg, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }">{{ s.sub }}</span>
      </div>
    </div>
    <div style="flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1fr);gap:14px">
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0">
        <MetricTip data-cx-panel-title metric="cyclomatic_complexity" :note="cx.ccNote" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Distribution · Functions by CC</MetricTip>
        <div style="height:130px;display:flex;align-items:flex-end;gap:5px;border-bottom:1px solid var(--om-border)">
          <div v-for="b in cx.hist" :key="b.l" :data-hist-bar="b.l" style="flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:3px"><span style="font-family:var(--font-mono);font-size:.58rem;color:var(--om-text-value)">{{ b.n }}</span><div :style="{ width: '100%', height: b.h, background: b.bg, borderRadius: '2px 2px 0 0' }"></div></div>
        </div>
        <div style="display:flex;gap:5px"><span v-for="b in cx.hist" :key="b.l" style="flex:1;text-align:center;font-family:var(--font-mono);font-size:.56rem;color:var(--om-text-muted)">{{ b.l }}</span></div>
        <span style="font-size:.6rem;color:var(--om-text-muted)">Square-root scale so the long tail stays visible.</span>
      </div>
      <div data-long-tail style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0">
        <span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">The Long Tail</span>
        <template v-if="cx.tail.any">
          <div style="font-size:.95rem;line-height:1.4;color:var(--om-text);text-wrap:pretty"><span style="font-family:var(--font-mono);font-size:1.5rem;color:var(--om-text-strong)">{{ cx.tail.n }}</span> functions hold <span style="font-family:var(--font-mono);font-size:1.5rem;color:var(--om-danger)">{{ cx.tail.pct }}</span> of all complexity above {{ cx.tail.threshold }}.</div>
          <div style="display:flex;height:14px;border-radius:3px;overflow:hidden;gap:1px">
            <span v-for="(g, i) in cx.tail.segs" :key="i" :title="g.tip" :style="{ width: g.w, background: 'var(--om-danger)', opacity: g.op }"></span>
            <span style="flex:1;background:var(--om-gray-500)"></span>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:.62rem;color:var(--om-text-muted)"><span>Top {{ cx.tail.n }} · {{ cx.tail.pct }}</span><span>{{ cx.tail.others }} · {{ cx.tail.rest }}</span></div>
          <div style="display:flex;flex-direction:column;gap:4px;margin-top:2px">
            <div v-for="t in cx.tail.top3" :key="t.id" style="display:flex;gap:8px;font-family:var(--font-mono);font-size:.7rem"><span style="color:var(--om-text-strong)">{{ t.fn }}()</span><span style="color:var(--om-text-muted);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ t.file }}</span><span style="color:var(--om-danger)">{{ t.share }}</span></div>
          </div>
        </template>
        <div v-else style="font-size:.8rem;line-height:1.5;color:var(--om-text-muted)">No function has cyclomatic complexity above {{ cx.tail.threshold }}.</div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:7px;min-width:0">
        <MetricTip data-cx-panel-title metric="module_avg_cc" :note="cx.ccNote" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Average CC by Module</MetricTip>
        <div v-for="m in cx.mods" :key="m.m" :data-module="m.m" style="display:grid;grid-template-columns:78px minmax(0,1fr) 28px 62px;gap:8px;align-items:center;font-size:.68rem">
          <span :title="m.m + ' · ' + m.tip" style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ m.m }}</span>
          <div style="height:6px;border-radius:3px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: m.w, background: m.bg }"></div></div>
          <MetricTip metric="module_avg_cc" :value="cx.bandOk ? m.value : null" :note="cx.ccNote" style="font-family:var(--font-mono);text-align:right;color:var(--om-text-strong)">{{ m.avg }}</MetricTip>
          <span style="font-size:.58rem;color:var(--om-danger);white-space:nowrap">{{ m.over }}</span>
        </div>
      </div>
    </div>
    <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:8px;padding:12px 16px;flex-wrap:wrap">
        <span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-right:auto">Most Complex Functions</span>
        <button v-for="f in cx.filters" :key="f.k" :data-filter="f.k" :disabled="!f.enabled" :title="f.tip" @click="f.pick" :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'inherit', fontSize: '.7rem', fontWeight: 500, padding: '3px 10px', borderRadius: '999px', cursor: f.enabled ? 'pointer' : 'not-allowed', opacity: f.enabled ? 1 : 0.6, background: f.bg, color: f.fg, border: '1px solid ' + f.bd }"><span v-if="f.k === 'rising'" class="mdi mdi-trending-up"></span>{{ f.l }}<span style="font-family:var(--font-mono);font-size:.62rem;opacity:.75">{{ f.n }}</span></button>
      </div>
      <div data-cx-head :style="{ display: 'grid', gridTemplateColumns: GRID }" style="gap:10px;padding:6px 16px;border-top:1px solid var(--om-border);font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><span>Function</span><span>File</span><MetricTip metric="cyclomatic_complexity" :note="cx.ccNote">Cyclomatic</MetricTip><MetricTip metric="cognitive_complexity" style="text-align:right">Cog</MetricTip><MetricTip metric="max_nesting" style="text-align:right">Nest</MetricTip><MetricTip metric="param_count" style="text-align:right">Params</MetricTip><span style="text-align:right" title="Return points · Not measured">Ret</span><span style="text-align:right" title="Maintainability index · Not measured">MI</span><MetricTip metric="trend_delta" note="Cyclomatic change since the previous snapshot." style="text-align:right">Δ</MetricTip><span style="text-align:right" title="Test coverage · Not measured">Cov</span><MetricTip metric="cyclomatic_complexity" :note="'Severity is the cyclomatic band at the ' + cx.warn + ' / ' + cx.crit + ' thresholds.'">Severity</MetricTip><span></span></div>
      <div v-for="r in cx.rows" :key="r.key" data-cx-row :data-selected="String(r.selected)" @click="r.pick" v-hover="'background:var(--om-card-raised)'" :style="{ display: 'grid', gridTemplateColumns: GRID, gap: '10px', padding: '7px 16px', borderTop: '1px solid var(--om-border)', alignItems: 'center', fontFamily: 'var(--font-mono)', fontSize: '.72rem', cursor: 'pointer', background: r.selected ? 'var(--om-mint-tint)' : 'transparent' }">
        <span data-col="fn" :title="(r.qualifiedName || r.name) + ' · ' + r.kind" style="color:var(--om-text-strong);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.name }}()</span>
        <div data-col="file" :title="r.path" style="min-width:0;display:flex;flex-direction:column"><span style="color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.file }}</span><span style="font-size:.6rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.dir }} · {{ r.range }}</span></div>
        <span style="display:flex;align-items:center;gap:6px"><span data-col="cc" style="width:22px;text-align:right;color:var(--om-text-strong)">{{ r.cyclomatic }}</span><span style="flex:1;height:5px;border-radius:2px;background:var(--om-inset);overflow:hidden"><span :style="{ display: 'block', height: '100%', width: r.w, background: r.bar }"></span></span></span>
        <span data-col="cog" style="text-align:right;color:var(--om-text-value)">{{ r.cognitive }}</span>
        <span data-col="nest" :style="{ textAlign: 'right', color: r.nestFg }">{{ r.nest }}</span>
        <span data-col="params" :style="{ textAlign: 'right', color: r.parFg }">{{ r.par }}</span>
        <span data-col="ret" title="Not measured" style="text-align:right;color:var(--om-text-muted)">—</span>
        <span data-col="mi" title="Not measured" style="text-align:right;color:var(--om-text-muted)">—</span>
        <span data-col="delta" :title="r.d.tip" :style="{ textAlign: 'right', color: r.d.fg }">{{ r.d.text }}</span>
        <span data-col="cov" title="Not measured" style="text-align:right;color:var(--om-text-muted)">—</span>
        <span data-col="sev"><OmBadge kind="flag" :tone="r.tone">{{ r.sev }}</OmBadge></span>
        <button data-test="cx-call-graph" class="om-ghost-icon" :title="r.callTip" :aria-label="'Call graph of ' + r.name" @click.stop="r.callGraph" style="padding:1px;font-size:.9rem;color:var(--om-text-muted)"><span class="mdi mdi-sitemap-outline"></span></button>
      </div>
      <div v-if="cx.empty" style="padding:24px;text-align:center;font-size:.76rem;color:var(--om-text-muted);border-top:1px solid var(--om-border)">{{ cx.emptyText }}</div>
    </div>
    <div style="flex-shrink:0;display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1fr);gap:14px">
      <div data-cx-detail style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0">
        <div style="display:flex;align-items:center;gap:8px">
          <div style="flex:1;min-width:0;display:flex;flex-direction:column"><span :title="cx.sel.tip" style="font-family:var(--font-mono);font-size:.86rem;font-weight:500;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ cx.sel.fn }}()</span><span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ cx.sel.path }} · {{ cx.sel.lines }}</span></div>
          <OmButton data-open-file variant="secondary" icon="file-eye-outline" @click="cx.sel.open">Open File</OmButton>
        </div>
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 8px">
          <div v-for="m in cx.sel.m" :key="m.k" :data-metric="m.k" :title="m.tip" style="display:flex;flex-direction:column;gap:1px;min-width:0"><MetricTip v-if="m.metric" :metric="m.metric" :value="m.metric === 'cyclomatic_complexity' && !cx.bandOk ? null : m.value" :note="m.metric === 'cyclomatic_complexity' ? cx.ccNote : ''" style="font-size:.56rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ m.k }}</MetricTip><span v-else style="font-size:.56rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ m.k }}</span><span :style="{ fontFamily: 'var(--font-mono)', fontSize: '.9rem', color: m.tip ? 'var(--om-text-muted)' : 'var(--om-text-strong)' }">{{ m.v }}</span></div>
        </div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:8px;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><MetricTip data-cx-panel-title metric="functions_over_threshold" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Over {{ cx.crit }} · 12 Months</MetricTip><span title="Not measured" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">—</span></div>
        <div style="flex:1;min-height:54px;display:flex;align-items:center;justify-content:center;font-size:.72rem;color:var(--om-text-muted);text-align:center">Not measured · trends start from the first analysed snapshot; earlier history is not back-filled.</div>
      </div>
      <div data-ai-candidates style="border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:8px;min-width:0">
        <span style="display:flex;align-items:center;gap:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)"><span class="mdi mdi-creation"></span>Refactoring candidates · AI</span>
        <span style="font-size:.78rem;line-height:1.55;color:var(--om-text-muted);text-wrap:pretty">No candidates yet. AI refactoring suggestions are not part of this analysis.</span>
      </div>
    </div>
  </div>
</template>
