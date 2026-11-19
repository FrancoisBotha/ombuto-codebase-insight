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
// C4 · Containers is out of the PRD and stays on sample data with the
// Prototype banner. See docs/Architecture/prototype-port.md.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { C4, C4E, fetchModuleGraph } from '@/data/insightData.js';
import { seg, tabs } from '../lib/viewHelpers.js';
import {
  ZOOM_MAX, ZOOM_MIN, buildElkGraph, defaultModule, fitZoom, graphSummary, inspectorModel, moduleLabel,
  readLayout, unresolvedShareText, visibleGraph,
} from '../lib/moduleGraphModel.js';
import { layoutModuleGraph } from '../lib/moduleLayout.js';
import OmBadge from '../components/ds/OmBadge.vue';
import ModuleSummaryBlock from '../components/ModuleSummaryBlock.vue';
import OmPrototypeBanner from '../components/ds/OmPrototypeBanner.vue';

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

onMounted(async () => {
  let g = null;
  try {
    g = await fetchModuleGraph();
  } catch {
    g = null;
  }
  if (!alive) return;
  graph.value = g;
  loading.value = false;
});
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
const pick = (path) => store.setState({ node: path });
/** Module inspector → Class diagram (epic 17, CDIAG-010). */
const openClassDiagram = (path) => { if (path) store.openDiagram('class', { kind: 'module', path }); };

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

const c4p = Object.fromEntries(C4.map((c) => [c.id, c]));
const KS = { person: ['var(--om-tone-blue-bg)', '999px'], sys: ['var(--om-tone-eval-bg)', '8px'], db: ['var(--om-card-raised)', '8px'], ext: ['var(--om-tone-neutral-bg)', '8px'], 'ext-sys': ['var(--om-tone-neutral-bg)', '8px'] };
const markers = [['ar', 'var(--om-gray-400)'], ['arc', 'var(--om-danger)'], ['arm', 'var(--om-mint)']];

const moduleView = computed(() => {
  const L = layout.value;
  const sel = selPath.value;
  const hl = !!S.cycles;
  if (!L) return { nodes: [], edges: [], clusters: [], w: 1000, h: 620 };
  const v = visible.value;
  const pairs = new Set(v.edges.map((e) => e.from + '>' + e.to));
  const edges = [];
  for (const e of v.edges) {
    const A = L.nodes[e.from];
    const B = L.nodes[e.to];
    if (!A || !B) continue;
    const c = hl && e.inCycle;
    const touch = e.from === sel || e.to === sel;
    const s = seg(A, B, (A.w + B.w) / 4, (A.h + B.h) / 4, pairs.has(e.to + '>' + e.from) ? 5 : 0);
    const col = touch ? 'var(--om-mint)' : c ? 'var(--om-danger)' : 'var(--om-gray-500)';
    edges.push({
      key: e.from + '>' + e.to, ...s, cycle: c,
      markerEnd: 'url(#' + (touch ? 'arm' : c ? 'arc' : 'ar') + ')',
      style: { stroke: col, strokeWidth: touch || c ? 1.6 : 1, strokeDasharray: c && !touch ? '5 4' : undefined, opacity: !touch && !c ? 0.55 : 1 },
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
  const c4edges = C4E.map(([a, b, l, tech], i) => {
    const pair = (a === 'api' && b === 'stripe') || (a === 'stripe' && b === 'api');
    const L = seg(c4p[a], c4p[b], 96, 42, pair ? 8 : 0);
    const mx = (L.x1 + L.x2) / 2, my = (L.y1 + L.y2) / 2;
    return { key: i, L, tx: mx, ty: my + (pair && a === 'stripe' ? 14 : -6), text: l + (tech ? ' [' + tech + ']' : '') };
  });
  const c4s = c4p[S.c4sel] || c4p.api;
  const isModule = S.arch === 'module';
  const mv = moduleView.value;
  return {
    isModule,
    isC4: S.arch === 'c4',
    subtitle: isModule ? (loading.value ? 'Loading…' : graphSummary(graph.value)) : 'Sample containers',
    viewTabs: tabs([['module', 'Module Graph'], ['c4', 'C4 · Containers']], S.arch, 'arch', store.setState),
    chips: [['cycles', 'Highlight cycles', 'sync'], ['clusters', 'Cluster by folder', 'select-group'], ['hideShared', 'Hide shared/', 'eye-off-outline']].map(([k, l, ic]) => ({
      key: k, label: l, icon: ic,
      title: k === 'hideShared' ? 'Hide shared-layer modules (shared, common, utils, helpers folders)' : undefined,
      bg: S[k] ? 'var(--om-mint-tint-strong)' : 'transparent',
      fg: S[k] ? 'var(--om-mint)' : 'var(--om-text-muted)',
      bd: S[k] ? 'rgba(109,212,160,.35)' : 'var(--om-border)',
      pick: () => store.setState((s) => ({ [k]: !s[k] })),
    })),
    zoomPct: Math.round(S.zoom * 100) + '%',
    canvas: isModule
      ? { w: mv.w + 'px', h: mv.h + 'px', xf: `translate(calc(-50% + ${pan.value.x}px), calc(-50% + ${pan.value.y}px)) scale(${S.zoom})` }
      : { w: '1000px', h: '620px', xf: 'translate(-50%,-50%) scale(' + S.zoom + ')' },
    svgW: isModule ? mv.w : 1000,
    svgH: isModule ? mv.h : 620,
    footer: unresolvedShareText(graph.value?.unresolvedImports ?? null),
    showFooterShare: hasModules.value,
    c4edges,
    c4: C4.map((c) => {
      const sel = c.id === S.c4sel, ext = c.kind.startsWith('ext');
      return {
        ...c, l: c.x + 'px', tp: c.y + 'px', bg: KS[c.kind][0], rad: KS[c.kind][1],
        bd: sel ? 'var(--om-mint)' : ext ? 'var(--om-gray-400)' : 'var(--om-blue)',
        bs: ext ? 'dashed' : 'solid',
        pick: () => store.setState({ c4sel: c.id }),
      };
    }),
    c: {
      t: c4s.t, s: c4s.s, d: c4s.d,
      rels: C4E.filter((e) => e[0] === c4s.id || e[1] === c4s.id).map(([a, b, l, tech]) => ({ dir: a === c4s.id ? '→' : '←', other: c4p[a === c4s.id ? b : a].t, l: l + (tech ? ' · ' + tech : '') })),
    },
  };
});

const insp = computed(() => (selPath.value ? inspectorModel(graph.value, selPath.value) : null));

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
  <OmPrototypeBanner v-if="ar.isC4" />
  <div style="flex:1;min-height:0;display:flex">
    <div ref="viewport" @wheel.prevent="onWheel" @pointerdown="onDown" @pointermove="onMove" @pointerup="onUp" @pointerleave="onUp" style="flex:1;min-width:0;position:relative;overflow:hidden;background:var(--om-inset)">
      <div style="position:absolute;left:12px;top:12px;z-index:5;display:flex;gap:6px;flex-wrap:wrap">
        <template v-if="ar.isModule">
          <button v-for="c in ar.chips" :key="c.key" @click="c.pick" :title="c.title" :style="{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'inherit', fontSize: '.7rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: c.bg, color: c.fg, border: '1px solid ' + c.bd }"><span :class="'mdi mdi-' + c.icon"></span>{{ c.label }}</button>
        </template>
      </div>
      <div style="position:absolute;right:12px;top:12px;z-index:5;display:flex;align-items:center;gap:2px;background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:2px">
        <button class="om-ghost-icon" @click="zout" title="Zoom out  −" style="color:var(--om-text-muted)"><span class="mdi mdi-minus"></span></button>
        <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);width:38px;text-align:center">{{ ar.zoomPct }}</span>
        <button class="om-ghost-icon" @click="zin" title="Zoom in  +" style="color:var(--om-text-muted)"><span class="mdi mdi-plus"></span></button>
        <button class="om-ghost-icon" @click="ar.isModule ? fit() : store.setState({ zoom: 0.8 })" title="Fit  ⌘0" style="color:var(--om-text-muted)"><span class="mdi mdi-fit-to-screen-outline"></span></button>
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
            <line v-for="e in moduleView.edges" :key="e.key" data-edge :data-cycle="String(e.cycle)" :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" :marker-end="e.markerEnd" :style="e.style" />
          </svg>
          <div v-for="n in moduleView.nodes" :key="n.id" :data-module="n.id" :data-cycle="String(n.cycle)" :title="n.id" @click="pick(n.id)" v-hover="'border-color:var(--om-border-hover)'" :style="{ position: 'absolute', left: n.l, top: n.t, width: n.w, boxSizing: 'border-box', transform: 'translate(-50%,-50%)', padding: '6px 10px', borderRadius: '6px', border: '1px solid ' + n.bd, background: n.bg, boxShadow: '0 1px 2px rgba(0,0,0,.3)', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '1px', transition: 'border-color .15s' }">
            <div style="display:flex;align-items:center;gap:6px;min-width:0"><span :style="{ width: '6px', height: '6px', borderRadius: '50%', background: n.dot, flexShrink: 0 }"></span><span style="font-family:var(--font-mono);font-size:.76rem;font-weight:500;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ n.label }}</span></div>
            <span style="font-size:.6rem;color:var(--om-text-muted);padding-left:12px;white-space:nowrap">{{ n.meta }}</span>
          </div>
        </template>
        <template v-if="ar.isC4">
          <div style="position:absolute;left:150px;top:150px;width:780px;height:440px;border:1.5px dashed var(--om-blue);border-radius:12px"><span style="position:absolute;left:12px;bottom:8px;font-size:.7rem;color:var(--om-blue)">harbor-api · System boundary</span></div>
          <svg width="1000" height="620" :style="svgStyle">
            <defs>
              <marker id="c4a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" style="fill:var(--om-gray-300)" /></marker>
            </defs>
            <g v-for="e in ar.c4edges" :key="e.key">
              <line :x1="e.L.x1" :y1="e.L.y1" :x2="e.L.x2" :y2="e.L.y2" marker-end="url(#c4a)" style="stroke:var(--om-gray-400);stroke-width:1.2" />
              <text :x="e.tx" :y="e.ty" text-anchor="middle" style="fill:var(--om-text-muted);font-size:11px;font-family:Roboto, sans-serif">{{ e.text }}</text>
            </g>
          </svg>
          <div v-for="c in ar.c4" :key="c.id" @click="c.pick" :style="{ position: 'absolute', left: c.l, top: c.tp, transform: 'translate(-50%,-50%)', width: '180px', minHeight: '74px', padding: '8px 12px', borderRadius: c.rad, border: '1.5px ' + c.bs + ' ' + c.bd, background: c.bg, cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: '2px' }">
            <span style="font-size:.82rem;font-weight:600;color:var(--om-text-strong)">{{ c.t }}</span>
            <span style="font-size:.6rem;color:var(--om-text-label)">[{{ c.s }}]</span>
            <span style="font-size:.64rem;color:var(--om-text-muted)">{{ c.d }}</span>
          </div>
        </template>
      </div>
      <div v-if="ar.isModule" data-footer style="position:absolute;left:12px;bottom:12px;display:flex;gap:14px;flex-wrap:wrap;font-size:.66rem;color:var(--om-text-muted);background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:5px 10px">
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1.5px dashed var(--om-danger)"></span>Cycle</span>
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1.5px solid var(--om-mint)"></span>Selected</span>
        <span style="display:flex;align-items:center;gap:5px"><span style="width:16px;border-top:1px solid var(--om-gray-500)"></span>Import</span>
        <span v-if="ar.showFooterShare" style="display:flex;align-items:center;gap:4px" title="In-repo imports the analysis could not resolve to a file are left out of the graph"><span class="mdi mdi-link-variant-off"></span>{{ ar.footer }}</span>
        <span>Scroll to zoom · drag to pan</span>
      </div>
    </div>
    <div style="width:320px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);overflow:auto">
      <div v-if="ar.isModule" data-inspector>
        <div v-if="!insp" style="padding:14px 16px;font-size:.76rem;color:var(--om-text-muted)">No module selected</div>
        <template v-else>
          <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <div style="display:flex;align-items:center;gap:8px"><span class="mdi mdi-cube-outline" style="color:var(--om-text-muted)"></span><span style="font-family:var(--font-mono);font-size:.95rem;font-weight:500;color:var(--om-text-strong);flex:1;overflow:hidden;text-overflow:ellipsis">{{ insp.label }}</span>
              <OmBadge v-if="insp.inCycle" kind="flag" tone="red" icon="sync">IN CYCLE</OmBadge>
            </div>
            <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);word-break:break-all">{{ insp.path === '.' ? '(repository root)' : insp.path + '/' }}</span>
            <span v-if="insp.inCycle && insp.cycleWith.length" style="font-size:.72rem;color:var(--om-tone-red-fg)">In a cycle with {{ insp.cycleWith.join(', ') }}</span>
            <div style="display:flex;margin-top:4px">
              <button data-test="ar-class-diagram" class="om-btn om-btn--secondary" title="Open the classes of this module as a diagram (Diagrams → Class diagram)" @click="openClassDiagram(insp.path)"><span class="mdi mdi-family-tree"></span>Class diagram</button>
            </div>
          </div>
          <div style="padding:12px 16px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 8px;border-bottom:1px solid var(--om-border)">
            <div v-for="m in insp.stats" :key="m.k" :data-stat="m.k" style="display:flex;flex-direction:column;gap:1px"><span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">{{ m.k }}</span><span style="font-family:var(--font-mono);font-size:.92rem;color:var(--om-text-strong)">{{ m.v }}</span></div>
          </div>
          <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Imports →</span>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              <span v-for="i in insp.imports" :key="i.path" :data-import="i.path" :title="i.path + ' · ' + i.importCount + ' import' + (i.importCount === 1 ? '' : 's')" @click="pick(i.path)" :style="chipStyle">{{ i.path }}<span v-if="i.inCycle" class="mdi mdi-sync" style="color:var(--om-danger)"></span></span>
              <span v-if="!insp.imports.length" style="font-size:.7rem;color:var(--om-text-muted)">None</span>
            </div>
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-top:6px">← Imported By</span>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              <span v-for="i in insp.importedBy" :key="i.path" :data-importer="i.path" :title="i.path + ' · ' + i.importCount + ' import' + (i.importCount === 1 ? '' : 's')" @click="pick(i.path)" :style="chipStyle">{{ i.path }}<span v-if="i.inCycle" class="mdi mdi-sync" style="color:var(--om-danger)"></span></span>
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
      <template v-if="ar.isC4">
        <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:4px">
          <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">{{ ar.c.t }}</span>
          <span style="font-size:.7rem;color:var(--om-text-muted)">{{ ar.c.s }}</span>
        </div>
        <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
          <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Relationships</span>
          <div v-for="(r, i) in ar.c.rels" :key="i" style="display:flex;gap:8px;font-size:.74rem;align-items:baseline"><span style="font-family:var(--font-mono);color:var(--om-teal)">{{ r.dir }}</span><span style="color:var(--om-text-strong);font-weight:500">{{ r.other }}</span><span style="color:var(--om-text-muted)">{{ r.l }}</span></div>
        </div>
        <div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px;font-size:.72rem;color:var(--om-text-muted);line-height:1.5">
          <div style="display:flex;gap:6px"><span class="mdi mdi-function-variant"></span><span>Containers and links inferred from <span style="font-family:var(--font-mono)">docker-compose.yml</span>, <span style="font-family:var(--font-mono)">k8s/</span> and package imports.</span></div>
          <div style="display:flex;gap:6px;color:var(--ai)"><span class="mdi mdi-creation"></span><span>Descriptions are AI-written.</span></div>
        </div>
      </template>
    </div>
  </div>
</template>
