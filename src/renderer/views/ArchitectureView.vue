<script setup>
// Architecture screen (prototype lines 940–1063; logic in more() "// architecture").
// Module Graph on real data (epic 6 FR-037, NFR-011): modules and edges come
// from the architecture:module-graph IPC query; positions are computed by
// elkjs in a renderer web worker (src/renderer/lib/moduleLayout.js), with
// folder clusters as compound nodes (src/renderer/lib/moduleGraphModel.js).
// Cycle edges and cycle member modules are highlighted, the filter chips
// re-filter and re-lay out the real graph, zoom / fit / wheel / drag-to-pan
// work on the laid-out canvas, and the inspector shows the selected module's
// stats with Imports / Imported By chips. The footer shows the
// unresolved-import share. Not measured: the Classes table (no class metrics
// in the schema); the Layer stat comes from folder conventions or is "—". The
// inspector's AI block shows the module summary (epic 12 FR-080) with
// provider, model, commit and date, and Regenerate (components/ModuleSummaryBlock.vue).
// C4 · Containers is on real AI data (epic 18 AIDIAG-007, FR-123): the latest
// stored C4 result for the commit, Generate / Regenerate with graph steps and
// Cancel, and its own inspector (components/architecture/C4ContainersPanel.vue).
// The module inspector's "Public API" button (STAPI-009, epic 20 FR-143) opens
// the module's API diagram (Diagrams → Module API).
// "Show test-only dependencies" (epic 48 FR-237, STRAC-005): off by default;
// on, the graph is fetched with includeTestOnly and test-only edges (every
// import behind them has a test file at one end) are drawn dashed, never as
// cycle edges. Clicking one opens the edge inspector with the test files
// behind it (architecture:module importPairs), each opening Files. The toggle
// is S.testOnly, kept while the repo stays open (repoStore clears it).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchModuleDetail, fetchModuleGraph } from '@/data/insightData.js';
import { seg, tabs } from '../lib/viewHelpers.js';
import {
  ZOOM_MAX, ZOOM_MIN, buildElkGraph, defaultModule, fitZoom, graphSummary, inspectorModel, moduleLabel,
  readLayout, testOnlyEdgeFiles, unresolvedShareText, visibleGraph,
} from '../lib/moduleGraphModel.js';
import { layoutModuleGraph } from '../lib/moduleLayout.js';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import ModuleSummaryBlock from '../components/ModuleSummaryBlock.vue';
import C4ContainersPanel from '../components/architecture/C4ContainersPanel.vue';
import { moduleApiEntryScope } from '../lib/stateTestApiModel.js';

const store = useInsightStore();
const S = store.state;

// --- data and layout ------------------------------------------------------------

const graph = ref(null);
const loading = ref(true);
const layout = ref(null);
const laying = ref(false);
const layoutError = ref(null);
const viewport = ref(null);
const pan = ref({ x: 0, y: 0 });
let alive = true;
let layoutSeq = 0;
let graphSeq = 0;

/** Fetch the module graph, with the test-only edges when the toggle is on. */
async function loadGraph() {
  const s = ++graphSeq;
  let g = null;
  try {
    g = await fetchModuleGraph({ includeTestOnly: !!S.testOnly });
  } catch {
    g = null;
  }
  if (!alive || s !== graphSeq) return;
  graph.value = g;
  loading.value = false;
}

onMounted(loadGraph);
onBeforeUnmount(() => {
  alive = false;
});

const visible = computed(() => visibleGraph(graph.value, { hideShared: !!S.hideShared }));
const hasModules = computed(() => (graph.value?.modules?.length ?? 0) > 0);

const viewportSize = () => ({ width: viewport.value?.clientWidth || 1000, height: viewport.value?.clientHeight || 620 });

function fit() {
  if (!layout.value) return;
  pan.value = { x: 0, y: 0 };
  store.setState({ zoom: fitZoom(layout.value, viewportSize()) });
}

watch(
  [visible, () => !!S.clusters],
  async ([v, clusters]) => {
    const s = ++layoutSeq;
    layoutError.value = null;
    if (v.modules.length === 0) {
      layout.value = null;
      laying.value = false;
      return;
    }
    laying.value = true;
    try {
      const result = await layoutModuleGraph(buildElkGraph(v, { clusters }));
      if (s !== layoutSeq || !alive) return;
      layout.value = readLayout(result);
      fit();
    } catch (err) {
      if (s !== layoutSeq || !alive) return;
      layout.value = null;
      layoutError.value = err?.message || 'Layout failed';
    } finally {
      if (s === layoutSeq) laying.value = false;
    }
  },
);

const selPath = computed(() => {
  const mods = graph.value?.modules ?? [];
  return mods.some((m) => m.path === S.node) ? S.node : defaultModule(graph.value);
});
const pick = (path) => {
  selEdge.value = null;
  store.setState({ node: path });
};

// --- test-only edge selection (epic 48 FR-237) -----------------------------------

/** The selected test-only edge { from, to }, or null (the module inspector shows). */
const selEdge = ref(null);
/** The selected edge's test files: { key, loading, files }. */
const edgeDetail = ref(null);
let edgeSeq = 0;
const edgeKey = (e) => e.from + '>' + e.to;

async function pickEdge(e) {
  const s = ++edgeSeq;
  const key = edgeKey(e);
  selEdge.value = { from: e.from, to: e.to };
  edgeDetail.value = { key, loading: true, files: [] };
  let detail = null;
  try {
    detail = await fetchModuleDetail(e.from);
  } catch {
    detail = null;
  }
  if (!alive || s !== edgeSeq) return;
  const near = (detail?.imports ?? []).find((i) => i.path === e.to);
  edgeDetail.value = { key, loading: false, files: testOnlyEdgeFiles(near?.importPairs ?? []) };
}

/** The edge inspector, or null when no test-only edge in the graph is selected. */
const edgeInsp = computed(() => {
  const sel = selEdge.value;
  if (!sel) return null;
  const e = (graph.value?.edges ?? []).find((x) => x.testOnly && x.from === sel.from && x.to === sel.to);
  if (!e) return null;
  const d = edgeDetail.value?.key === edgeKey(e) ? edgeDetail.value : { loading: true, files: [] };
  return { from: e.from, to: e.to, importCount: e.importCount ?? 1, loading: d.loading, files: d.files };
});
const openTestFile = (path) => store.openFileAt(path);

watch(() => !!S.testOnly, (on) => {
  if (!on) selEdge.value = null;
  loadGraph();
});
/** Module inspector → Class diagram (epic 17, CDIAG-010). */
const openClassDiagram = (path) => { if (path) store.openDiagram('class', { kind: 'module', path }); };
/** Module inspector → Public API (epic 20, STAPI-009). */
const openPublicApi = (path) => {
  const scope = moduleApiEntryScope(path);
  if (scope) store.openDiagram('module_api', scope);
};

// --- zoom and pan ---------------------------------------------------------------

const setZoom = (z) => store.setState({ zoom: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +z.toFixed(3))) });
const zin = () => setZoom(S.zoom * 1.2);
const zout = () => setZoom(S.zoom / 1.2);
const onWheel = (e) => (e.deltaY < 0 ? zin() : zout());
let drag = null;
const onDown = (e) => {
  drag = { x: e.clientX, y: e.clientY, px: pan.value.x, py: pan.value.y };
};
const onMove = (e) => {
  if (!drag) return;
  pan.value = { x: drag.px + e.clientX - drag.x, y: drag.py + e.clientY - drag.y };
};
const onUp = () => {
  drag = null;
};

// --- view model -----------------------------------------------------------------

const markers = [['ar', 'var(--om-gray-400)'], ['arc', 'var(--om-danger)'], ['arm', 'var(--om-mint)']];
/** Test-only edges: a short grey dash, apart from the longer red cycle dash. */
const TEST_ONLY_DASH = '2 4';

const moduleView = computed(() => {
  const L = layout.value;
  const sel = selPath.value;
  const hl = !!S.cycles;
  if (!L) return { nodes: [], edges: [], clusters: [], w: 1000, h: 620 };
  const v = visible.value;
  const pairs = new Set(v.edges.map((e) => e.from + '>' + e.to));
  const edges = [];
  const selE = edgeInsp.value;
  for (const e of v.edges) {
    const A = L.nodes[e.from];
    const B = L.nodes[e.to];
    if (!A || !B) continue;
    const testOnly = !!e.testOnly;
    // A test-only edge is never a cycle edge (FR-235, FR-237).
    const c = hl && e.inCycle && !testOnly;
    const touch = selE ? selE.from === e.from && selE.to === e.to : e.from === sel || e.to === sel;
    const s = seg(A, B, (A.w + B.w) / 4, (A.h + B.h) / 4, pairs.has(e.to + '>' + e.from) ? 5 : 0);
    const col = touch ? 'var(--om-mint)' : c ? 'var(--om-danger)' : testOnly ? 'var(--om-gray-400)' : 'var(--om-gray-500)';
    const dash = testOnly ? TEST_ONLY_DASH : c && !touch ? '5 4' : undefined;
    edges.push({
      key: edgeKey(e), ...s, cycle: c, testOnly, from: e.from, to: e.to,
      markerEnd: 'url(#' + (touch ? 'arm' : c ? 'arc' : 'ar') + ')',
      style: { stroke: col, strokeWidth: touch || c ? 1.6 : 1, strokeDasharray: dash, opacity: !touch && !c ? 0.55 : 1 },
    });
  }
  const nodes = v.modules.filter((m) => L.nodes[m.path]).map((m) => {
    const p = L.nodes[m.path];
    const isSel = m.path === sel;
    const c = hl && m.cycleId !== null && m.cycleId !== undefined;
    return {
      id: m.path, label: moduleLabel(m.path), cycle: c,
      l: p.x + 'px', t: p.y + 'px', w: p.w + 'px',
      meta: m.fileCount + ' file' + (m.fileCount === 1 ? '' : 's') + ' · ' + Number(m.loc ?? 0).toLocaleString('en-US') + ' LOC',
      bd: isSel ? 'var(--om-mint)' : c ? 'var(--om-tone-red-border)' : 'var(--om-border)',
      bg: isSel ? 'var(--om-card-raised)' : 'var(--om-card)',
      dot: c ? 'var(--om-danger)' : 'var(--om-gray-500)',
    };
  });
  const clusters = S.clusters
    ? L.clusters.map((c) => ({ id: c.id, label: c.label, l: c.x + 'px', t: c.y + 'px', w: c.w + 'px', h: c.h + 'px' }))
    : [];
  return { nodes, edges, clusters, w: Math.max(1, L.width), h: Math.max(1, L.height) };
});

const graphState = computed(() => {
  if (loading.value) return { text: 'Loading module graph…', sub: '' };
  if (!hasModules.value) {
    return { text: 'No module graph yet', sub: 'Modules and their imports appear here once analysis has resolved in-repo imports.' };
  }
  if (layoutError.value) return { text: 'Could not lay out the module graph', sub: layoutError.value };
  if (visible.value.modules.length === 0) return { text: 'Every module is hidden by the filters', sub: '' };
  if (laying.value && !layout.value) return { text: 'Laying out ' + visible.value.modules.length + ' modules…', sub: '' };
  return null;
});

const ar = computed(() => {
  const isModule = S.arch === 'module';
  const mv = moduleView.value;
  return {
    isModule,
    isC4: S.arch === 'c4',
    subtitle: isModule ? (loading.value ? 'Loading…' : graphSummary(graph.value)) : 'C4 context and containers · AI-assisted',
    viewTabs: tabs([['module', 'Module Graph'], ['c4', 'C4 · Containers']], S.arch, 'arch', store.setState),
    chips: [
      ['cycles', 'Highlight cycles', 'sync'], ['clusters', 'Cluster by folder', 'select-group'], ['hideShared', 'Hide shared/', 'eye-off-outline'],
      ['testOnly', 'Show test-only dependencies', 'test-tube'],
    ].map(([k, l, ic]) => ({
      key: k, label: l, icon: ic, on: !!S[k],
      title: CHIP_TITLE[k],
      bg: S[k] ? 'var(--om-mint-tint-strong)' : 'transparent',
      fg: S[k] ? 'var(--om-mint)' : 'var(--om-text-muted)',
      bd: S[k] ? 'rgba(109,212,160,.35)' : 'var(--om-border)',
      pick: () => store.setState((s) => ({ [k]: !s[k] })),
    })),
    zoomPct: Math.round(S.zoom * 100) + '%',
    canvas: { w: mv.w + 'px', h: mv.h + 'px', xf: `translate(calc(-50% + ${pan.value.x}px), calc(-50% + ${pan.value.y}px)) scale(${S.zoom})` },
    svgW: mv.w,
    svgH: mv.h,
    footer: unresolvedShareText(graph.value?.unresolvedImports ?? null),
    showFooterShare: hasModules.value,
    showTestOnly: !!S.testOnly,
  };
});

const insp = computed(() => (selPath.value ? inspectorModel(graph.value, selPath.value) : null));
// Metric tooltips (epic 21 HELP-005, FR-148): the glossary id of each inspector
// stat (Layer is a name, not a metric).
const STAT_METRIC = {
  Files: 'file_count', LOC: 'lines_of_code', 'Fan-in': 'fan_in', 'Fan-out': 'fan_out',
  Instability: 'instability', 'Bus factor': 'module_bus_factor',
};

const CHIP_TITLE = {
  hideShared: 'Hide shared-layer modules (shared, common, utils, helpers folders)',
  testOnly: 'Show module dependencies that exist only through test files, as dashed edges. They never count towards cycles, fan-in or fan-out.',
};
/** A wide transparent line over each test-only edge, so it can be clicked. */
const hitStyle = { stroke: 'transparent', strokeWidth: 10, pointerEvents: 'stroke', cursor: 'pointer' };
const svgStyle = { position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' };
const chipStyle = 'font-family:var(--font-mono);font-size:.68rem;padding:2px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg);cursor:pointer;display:flex;align-items:center;gap:4px';
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Architecture</div>
      <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ ar.subtitle }}</div>
    </div>
    <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
      <button v-for="m in ar.viewTabs" :key="m.id" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.74rem', fontWeight: 500, padding: '5px 12px', borderRadius: '4px', cursor: 'pointer', background: m.bg, color: m.fg, whiteSpace: 'nowrap' }">{{ m.label }}</button>
    </div>
  </div>
  <C4ContainersPanel v-if="ar.isC4" />
  <div v-else style="flex:1;min-height:0;display:flex">
    <div ref="viewport" @wheel.prevent="onWheel" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointerleave="onUp" style="flex:1;min-width:0;position:relative;overflow:hidden;background:var(--om-inset)">
      <div style="position:absolute;left:12px;top:12px;z-index:5;display:flex;gap:6px;flex-wrap:wrap">
        <template v-if="ar.isModule">
          <button v-for="c in ar.chips" :key="c.key" :data-chip="c.key" :aria-pressed="String(c.on)" @click="c.pick" :title="c.title" :style="{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'inherit', fontSize: '.7rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: c.bg, color: c.fg, border: '1px solid ' + c.bd }"><span :class="'mdi mdi-' + c.icon"></span>{{ c.label }}</button>
        </template>
      </div>
      <div style="position:absolute;right:12px;top:12px;z-index:5;display:flex;align-items:center;gap:2px;background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:2px">
        <button class="om-ghost-icon" @click="zout" title="Zoom out  −" style="color:var(--om-text-muted)"><span class="mdi mdi-minus"></span></button>
        <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);width:38px;text-align:center">{{ ar.zoomPct }}</span>
        <button class="om-ghost-icon" @click="zin" title="Zoom in  +" style="color:var(--om-text-muted)"><span class="mdi mdi-plus"></span></button>
        <button class="om-ghost-icon" @click="fit" title="Fit  ⌘0" style="color:var(--om-text-muted)"><span class="mdi mdi-fit-to-screen-outline"></span></button>
      </div>
      <div v-if="ar.isModule && graphState" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;padding:0 40px">
        <span style="font-size:.9rem;font-weight:500;color:var(--om-text-strong)">{{ graphState.text }}</span>
        <span v-if="graphState.sub" style="font-size:.74rem;color:var(--om-text-muted);max-width:420px">{{ graphState.sub }}</span>
      </div>
      <div :style="{ position: 'absolute', left: '50%', top: '50%', width: ar.canvas.w, height: ar.canvas.h, transform: ar.canvas.xf, transition: 'transform .2s ease' }">
        <template v-if="ar.isModule && !graphState">
          <div v-for="c in moduleView.clusters" :key="c.id" :data-cluster="c.id" :style="{ position: 'absolute', left: c.l, top: c.t, width: c.w, height: c.h, border: '1px dashed var(--om-gray-500)', borderRadius: '10px', background: 'var(--om-white-04)' }"><span style="position:absolute;left:10px;top:6px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted)">{{ c.label }}</span></div>
          <svg :width="ar.svgW" :height="ar.svgH" :style="svgStyle">
            <defs>
              <marker v-for="[id, c] in markers" :key="id" :id="id" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" :style="{ fill: c }" /></marker>
            </defs>
            <line v-for="e in moduleView.edges" :key="e.key" data-edge :data-cycle="String(e.cycle)" :data-test-only="String(e.testOnly)" :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" :marker-end="e.markerEnd" :style="e.style" />
            <template v-for="e in moduleView.edges" :key="'hit:' + e.key">
              <line v-if="e.testOnly" :data-edge-hit="e.key" :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" :style="hitStyle" @click.stop="pickEdge(e)"><title>Test-only: {{ e.from }} → {{ e.to }}</title></line>
            </template>
          </svg>
          <div v-for="n in moduleView.nodes" :key="n.id" :data-module="n.id" :data-cycle="String(n.cycle)" :title="n.id" @click="pick(n.id)" v-hover="'border-color:var(--om-border-hover)'" :style="{ position: 'absolute', left: n.l, top: n.t, width: n.w, boxSizing: 'border-box', transform: 'translate(-50%,-50%)', padding: '6px 10px', borderRadius: '6px', border: '1px solid ' + n.bd, background: n.bg, boxShadow: '0 1px 2px rgba(0,0,0,.3)', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '1px', transition: 'border-color .15s' }">
            <div style="display:flex;align-items:center;gap:6px;min-width:0"><span :style="{ width: '6px', height: '6px', borderRadius: '50%', background: n.dot, flexShrink: 0 }"></span><span style="font-family:var(--font-mono);font-size:.76rem;font-weight:500;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ n.label }}</span></div>
            <span style="font-size:.6rem;color:var(--om-text-muted);padding-left:12px;white-space:nowrap">{{ n.meta }}</span>
          </div>
        </template>
      </div>
      <div v-if="ar.isModule" data-footer style="position:absolute;left:12px;bottom:12px;display:flex;gap:14px;flex-wrap:wrap;font-size:.66rem;color:var(--om-text-muted);background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:5px 10px">
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1.5px dashed var(--om-danger)"></span><span data-legend-cycle><MetricTip metric="import_cycles">Cycle</MetricTip></span></span>
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1.5px solid var(--om-mint)"></span>Selected</span>
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1px solid var(--om-gray-500)"></span>Import</span>
        <span v-if="ar.showTestOnly" data-legend-test-only style="display:flex;align-items:center;gap:5px" title="Every import behind a dashed grey edge has a test file at one end. Test-only edges are left out of cycles, fan-in and fan-out. Click one to see its test files."><span style="width:16px;border-top:1px dashed var(--om-gray-400)"></span>Test-only (imports from tests)</span>
        <span v-if="ar.showFooterShare" style="display:flex;align-items:center;gap:4px" title="In-repo imports the analysis could not resolve to a file are left out of the graph"><span class="mdi mdi-link-variant-off"></span>{{ ar.footer }}</span>
        <span>Scroll to zoom · drag to pan</span>
      </div>
    </div>
    <div style="width:320px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);overflow:auto">
      <div v-if="ar.isModule" data-inspector>
        <div v-if="edgeInsp" data-edge-inspector>
          <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;align-items:center;gap:8px"><span class="mdi mdi-test-tube" style="color:var(--om-text-muted)"></span><span style="font-size:.95rem;font-weight:500;color:var(--om-text-strong);flex:1">Test-only dependency</span></div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span data-edge-from :title="edgeInsp.from" @click="pick(edgeInsp.from)" :style="chipStyle">{{ edgeInsp.from }}</span>
              <span class="mdi mdi-arrow-right" style="color:var(--om-text-muted)"></span>
              <span data-edge-to :title="edgeInsp.to" @click="pick(edgeInsp.to)" :style="chipStyle">{{ edgeInsp.to }}</span>
            </div>
            <span style="font-size:.7rem;color:var(--om-text-muted)">{{ edgeInsp.importCount }} import{{ edgeInsp.importCount === 1 ? '' : 's' }}, each with a test file at one end. Not counted in cycles, fan-in or fan-out.</span>
          </div>
          <div style="padding:12px 16px;display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Test files</span>
            <span v-if="edgeInsp.loading" style="font-size:.7rem;color:var(--om-text-muted)">Loading…</span>
            <template v-else>
              <button v-for="f in edgeInsp.files" :key="f.path" :data-edge-test-file="f.path" :title="'Open ' + f.path + ' · ' + f.importCount + ' import' + (f.importCount === 1 ? '' : 's')" @click="openTestFile(f.path)" style="background:none;border:none;padding:0;text-align:left;cursor:pointer;font-family:var(--font-mono);font-size:.72rem;color:var(--om-mint);word-break:break-all">{{ f.path }}</button>
              <span v-if="!edgeInsp.files.length" style="font-size:.7rem;color:var(--om-text-muted)">No test files recorded</span>
            </template>
          </div>
        </div>
        <div v-else-if="!insp" style="padding:14px 16px;font-size:.76rem;color:var(--om-text-muted)">No module selected</div>
        <template v-else>
          <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;align-items:center;gap:8px"><span class="mdi mdi-cube-outline" style="color:var(--om-text-muted)"></span><span style="font-family:var(--font-mono);font-size:.95rem;font-weight:500;color:var(--om-text-strong);flex:1;overflow:hidden;text-overflow:ellipsis">{{ insp.label }}</span>
              <span v-if="insp.inCycle" data-arch-cycle><MetricTip metric="import_cycles"><OmBadge kind="flag" tone="red" icon="sync">IN CYCLE</OmBadge></MetricTip></span>
            </div>
            <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);word-break:break-all">{{ insp.path === '.' ? '(repository root)' : insp.path + '/' }}</span>
            <span v-if="insp.inCycle && insp.cycleWith.length" style="font-size:.72rem;color:var(--om-tone-red-fg)">In a cycle with {{ insp.cycleWith.join(', ') }}</span>
            <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap">
              <button data-test="ar-class-diagram" class="om-btn om-btn--secondary" title="Open the classes of this module as a diagram (Diagrams → Class diagram)" @click="openClassDiagram(insp.path)"><span class="mdi mdi-family-tree"></span>Class diagram</button>
              <button data-test="ar-public-api" class="om-btn om-btn--secondary" title="Open this module's exported symbols and their consumers as a diagram (Diagrams → Module API)" @click="openPublicApi(insp.path)"><span class="mdi mdi-api"></span>Public API</button>
            </div>
          </div>
          <div style="padding:12px 16px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 8px;border-bottom:1px solid var(--om-border)">
            <div v-for="m in insp.stats" :key="m.k" :data-stat="m.k" style="display:flex;flex-direction:column;gap:1px"><span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip v-if="STAT_METRIC[m.k]" :metric="STAT_METRIC[m.k]" :value="m.v">{{ m.k }}</MetricTip><template v-else>{{ m.k }}</template></span><span style="font-family:var(--font-mono);font-size:.92rem;color:var(--om-text-strong)">{{ m.v }}</span></div>
          </div>
          <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <span data-arch-section style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip metric="import_count">Imports →</MetricTip></span>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              <span v-for="i in insp.imports" :key="i.path" :data-import="i.path" :title="i.path + ' · ' + i.importCount + ' import' + (i.importCount === 1 ? '' : 's')" @click="pick(i.path)" :style="chipStyle">{{ i.path }}<span v-if="i.inCycle" class="mdi mdi-sync" style="color:var(--om-danger)"></span><span v-if="i.testOnly" class="mdi mdi-test-tube" title="Test-only" style="color:var(--om-text-muted)"></span></span>
              <span v-if="!insp.imports.length" style="font-size:.7rem;color:var(--om-text-muted)">None</span>
            </div>
            <span data-arch-section style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-top:6px"><MetricTip metric="import_count">← Imported By</MetricTip></span>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              <span v-for="i in insp.importedBy" :key="i.path" :data-importer="i.path" :title="i.path + ' · ' + i.importCount + ' import' + (i.importCount === 1 ? '' : 's')" @click="pick(i.path)" :style="chipStyle">{{ i.path }}<span v-if="i.inCycle" class="mdi mdi-sync" style="color:var(--om-danger)"></span><span v-if="i.testOnly" class="mdi mdi-test-tube" title="Test-only" style="color:var(--om-text-muted)"></span></span>
              <span v-if="!insp.importedBy.length" style="font-size:.7rem;color:var(--om-text-muted)">None</span>
            </div>
          </div>
          <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <div style="display:grid;grid-template-columns:minmax(0,1fr) 30px 30px 80px;gap:8px;font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><span>Classes</span><span title="Depth of inheritance">DIT</span><span title="Number of subclasses">NOC</span><span title="Lack of cohesion of methods — high means several classes glued together">LCOM</span></div>
            <span style="font-size:.7rem;color:var(--om-text-muted)">Not measured</span>
            <span style="font-size:.62rem;color:var(--om-text-muted)">Class metrics (DIT, NOC, LCOM) are not part of this analysis yet.</span>
          </div>
          <div style="padding:14px 16px">
            <ModuleSummaryBlock :module-path="insp.path" />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
