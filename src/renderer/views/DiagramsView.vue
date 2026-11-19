<script setup>
// Diagrams screen (prototype lines 1065–1158; design handoff §12) on real data
// (epic 17 FR-112, FR-113, FR-116, NFR-031, NFR-032; CDIAG-009). The 260px
// gallery lists the computed diagrams of the analysed commit from
// diagrams:list, grouped by type, with an empty state that says what each type
// needs and why unavailable types are unavailable. The selected diagram comes
// from diagrams:get. Box diagrams (ERD, class, infrastructure) are laid out by
// elkjs in the layout web worker (src/renderer/lib/moduleLayout.js) and drawn
// by the box renderer below (src/renderer/lib/boxDiagramModel.js), with zoom,
// pan and fit; clicking a box or row opens Files at its declaration line.
// Mermaid Source shows the CDIAG-008 text. The canvas footer shows the
// model's completeness notes.
//
// Every repo-derived string is rendered through Vue text interpolation or
// attribute binding, which escape it; there is no v-html and no
// foreignObject (NFR-032).
//
// Graph diagrams (module graph, import neighbourhood, co-change, package
// tree; FR-114, CDIAG-010) are laid out by the same worker and drawn by the
// graph renderer (src/renderer/lib/graphDiagramModel.js); clicking a node
// opens that module (Architecture), file (Files) or package (Dependencies).
// The import neighbourhood switches between 1 and 2 hops. The git graph
// (FR-115) is drawn in lanes (src/renderer/lib/gitDiagramModel.js) for a
// chosen commit count up to GIT_GRAPH_MAX_COMMITS; clicking a commit opens it
// in Commit History. A diagram opened from another screen
// (store.openDiagram: Files Dependencies, Hotspots Changes Together With,
// Architecture Class diagram) loads even when the gallery has no card for it.
//
// Not here yet: the exports and "+ Generate diagram" (CDIAG-011). The
// prototype's AI-assisted and request-flow sample cards and the Prototype
// banner are gone.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchDiagramList, fetchDiagram } from '@/data/insightData.js';
import { tabs } from '../lib/viewHelpers.js';
import { layoutDiagram } from '../lib/moduleLayout.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, DEFAULT_GIT_COMMITS, GIT_GRAPH_MAX_COMMITS, importHops, gitCommitLimit } from '../../shared/diagrams/diagramModel.js';
import { toMermaid } from '../../shared/diagrams/diagramSource.js';
import {
  HEADER_HEIGHT, ROW_HEIGHT, ZOOM_MAX, ZOOM_MIN, buildBoxView, completenessNotes, fitView,
} from '../lib/boxDiagramModel.js';
import { galleryGroups, hasAnyDiagram, emptyStateItems, firstCard, cardKey, TYPE_ICONS } from '../lib/diagramGalleryModel.js';
import { buildGraphView, nodeTarget } from '../lib/graphDiagramModel.js';
import { buildGitView, gitCountChoices, GIT_ROW_HEIGHT } from '../lib/gitDiagramModel.js';
import OmButton from '../components/ds/OmButton.vue';

const store = useInsightStore();
const S = store.state;

const NO_REPO = 'No analysed repository is open';
const fallbackList = () => ({
  commitSha: null,
  groups: DIAGRAM_TYPES.map((type) => ({ type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], available: false, reason: NO_REPO, diagrams: [] })),
});

// --- gallery ----------------------------------------------------------------------

const list = ref(null);
const listLoading = ref(true);
let alive = true;

onMounted(async () => {
  const l = await fetchDiagramList();
  if (!alive) return;
  list.value = l ?? fallbackList();
  listLoading.value = false;
});
onBeforeUnmount(() => {
  alive = false;
});

// A diagram opened from another screen (store.openDiagram) that may have no
// gallery card (import neighbourhood, co-change, a module's class diagram).
const openedCard = computed(() => {
  const o = S.dgOpen;
  if (!o || !o.type) return null;
  const key = cardKey(o.type, o.scope);
  if (key !== S.diagram) return null;
  const label = DIAGRAM_LABELS[o.type] ?? String(o.type);
  return {
    key, type: o.type, scope: o.scope ?? null, title: label, typeLabel: label, source: o.scope?.path ?? '', counts: '',
    computed: 'Computed', icon: 'mdi-function-variant', thumb: `mdi-${TYPE_ICONS[o.type] ?? 'shape-outline'}`, selected: true,
  };
});
const groups = computed(() => galleryGroups(list.value, selectedKey.value));
const allCards = computed(() => groups.value.flatMap((g) => g.cards));
const selectedCard = computed(() => allCards.value.find((c) => c.key === S.diagram) ?? openedCard.value ?? firstCard(groups.value));
const selectedKey = computed(() => {
  const cards = galleryGroups(list.value, null).flatMap((g) => g.cards);
  return (cards.find((c) => c.key === S.diagram) ?? openedCard.value ?? cards[0])?.key ?? null;
});
const isEmpty = computed(() => !listLoading.value && !openedCard.value && !hasAnyDiagram(list.value));
const emptyItems = computed(() => emptyStateItems(list.value));
const pick = (c) => store.setState({ diagram: c.key, exportOpen: false });

// --- the selected diagram ---------------------------------------------------------

const model = ref(null);
const modelLoading = ref(false);
let modelSeq = 0;

// Import neighbourhood hops (1 or 2) and the git graph commit count (up to
// the documented cap). A diagram opened with options starts from them.
const hops = ref(1);
const gitCount = ref(DEFAULT_GIT_COMMITS);
watch(
  () => S.dgOpen?.key ?? null,
  () => {
    const o = S.dgOpen?.options ?? {};
    hops.value = importHops(o.hops);
    gitCount.value = gitCommitLimit(o.commits);
  },
  { immediate: true },
);

function optionsFor(type) {
  if (type === 'import_neighbourhood') return { hops: hops.value };
  if (type === 'git_graph') return { commits: gitCount.value };
  return {};
}

watch(
  () => {
    const c = selectedCard.value;
    return c ? JSON.stringify([c.key, optionsFor(c.type)]) : null;
  },
  async () => {
    const c = selectedCard.value;
    const s = ++modelSeq;
    if (!c) {
      model.value = null;
      return;
    }
    modelLoading.value = true;
    const m = await fetchDiagram(c.type, c.scope, optionsFor(c.type));
    if (s !== modelSeq || !alive) return;
    model.value = m;
    modelLoading.value = false;
  },
  { immediate: true },
);

const isBox = computed(() => model.value?.kind === 'box');
const isGraph = computed(() => model.value?.kind === 'graph');
const isGit = computed(() => model.value?.kind === 'git');
const isHops = computed(() => model.value?.type === 'import_neighbourhood');
const hopChoices = computed(() => [1, 2].map((h) => ({ h, label: h === 1 ? '1 hop' : '2 hops', on: hops.value === h, pick: () => { hops.value = h; } })));
const countChoices = gitCountChoices();
const pickCount = (e) => { gitCount.value = gitCommitLimit(e.target.value); };
const countTitle = `Commits to show, newest first (at most ${GIT_GRAPH_MAX_COMMITS}, the git graph cap)`;
const elementCount = (m) => (m.kind === 'box' ? (m.boxes?.length ?? 0) : (m.nodes?.length ?? 0));
const mermaid = computed(() => (model.value ? toMermaid(model.value).text : ''));
const footer = computed(() => (model.value && model.value.available !== false ? completenessNotes(model.value) : []));

const header = computed(() => {
  const m = model.value;
  const c = selectedCard.value;
  const type = m?.type ?? c?.type ?? null;
  const sha = m?.commitSha ? String(m.commitSha).slice(0, 7) : '';
  return {
    title: m?.title ?? c?.title ?? 'Diagrams',
    type: type ? DIAGRAM_LABELS[type] ?? type : '',
    source: m?.source ?? c?.source ?? '',
    sha,
  };
});

const vtabs = computed(() => tabs([['canvas', 'Canvas'], ['source', 'Mermaid Source']], S.dtab, 'dtab', store.setState));
const isSource = computed(() => S.dtab === 'source');

// --- layout (elkjs in the web worker) ----------------------------------------------

const layout = ref(null);
const laying = ref(false);
const layoutError = ref(null);
let layoutSeq = 0;

watch(model, async (m) => {
  const s = ++layoutSeq;
  layoutError.value = null;
  layout.value = null;
  if (!m || m.available === false || (m.kind !== 'box' && m.kind !== 'graph') || elementCount(m) === 0) {
    laying.value = false;
    return;
  }
  laying.value = true;
  try {
    const l = await layoutDiagram(m);
    if (s !== layoutSeq || !alive) return;
    layout.value = l;
    fit();
  } catch (err) {
    if (s !== layoutSeq || !alive) return;
    layoutError.value = err?.message || 'Layout failed';
  } finally {
    if (s === layoutSeq) laying.value = false;
  }
});

const boxView = computed(() => (isBox.value && layout.value?.kind === 'box' ? buildBoxView(model.value, layout.value) : null));
const graphView = computed(() => (isGraph.value && layout.value?.kind === 'graph' ? buildGraphView(model.value, layout.value) : null));
const canvasView = computed(() => boxView.value ?? graphView.value);
const gitView = computed(() => (isGit.value && model.value.available !== false ? buildGitView(model.value, S.gsel ?? null) : null));

// --- zoom, pan and fit --------------------------------------------------------------

const viewport = ref(null);
const view = ref({ zoom: 1, x: 0, y: 0 });
const viewportSize = () => ({ width: viewport.value?.clientWidth || 1000, height: viewport.value?.clientHeight || 620 });
const transform = computed(() => `translate(${view.value.x} ${view.value.y}) scale(${view.value.zoom})`);
const zoomPct = computed(() => `${Math.round(view.value.zoom * 100)}%`);

function fit() {
  if (!layout.value) return;
  view.value = fitView(layout.value, viewportSize());
}
function zoomBy(factor) {
  const { width, height } = viewportSize();
  const v = view.value;
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +(v.zoom * factor).toFixed(3)));
  const k = zoom / v.zoom;
  // keep the viewport centre still
  view.value = { zoom, x: width / 2 - (width / 2 - v.x) * k, y: height / 2 - (height / 2 - v.y) * k };
}
const zin = () => zoomBy(1.2);
const zout = () => zoomBy(1 / 1.2);
const onWheel = (e) => (e.deltaY < 0 ? zin() : zout());
let drag = null;
const onDown = (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  drag = { x: e.clientX, y: e.clientY, vx: view.value.x, vy: view.value.y, moved: false };
};
const onMove = (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
  view.value = { ...view.value, x: drag.vx + dx, y: drag.vy + dy };
};
let suppressClick = false;
const onUp = () => {
  suppressClick = !!drag?.moved;
  drag = null;
};

// --- click-through --------------------------------------------------------------------

function openSource(source) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  if (!source?.path) return;
  store.openFileAt(source.path, source.line, source.line);
}

/** Graph node click: the module in Architecture, the file in Files, the package in Dependencies. */
function openNode(id) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  const t = nodeTarget((model.value?.nodes ?? []).find((n) => n.id === id));
  if (!t) return;
  if (t.kind === 'module') store.openModule(t.path);
  else if (t.kind === 'file') store.openFileAt(t.path);
  else if (t.kind === 'package') store.openPackage(t.path);
}

/** Git graph commit click: open it in Commit History (FR-115). */
const openCommit = (sha) => store.openCommit(sha);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const closeExport = () => S.exportOpen && store.setState({ exportOpen: false });
</script>

<template>
  <div style="flex:1;min-height:0;display:flex">
    <div data-test="dg-gallery" style="width:260px;flex-shrink:0;border-right:1px solid var(--om-border);background:var(--om-surface);display:flex;flex-direction:column;min-height:0">
      <div style="padding:12px 14px;border-bottom:1px solid var(--om-border);display:flex;align-items:center;justify-content:space-between">
        <span style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Diagrams</span>
        <button class="om-ghost-icon" title="Generate diagram is not available yet" disabled style="color:var(--om-text-muted);opacity:.5;cursor:default"><span class="mdi mdi-plus"></span></button>
      </div>
      <div style="flex:1;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px">
        <div v-if="listLoading" style="font-size:.74rem;color:var(--om-text-muted);padding:4px">Loading diagrams…</div>
        <div v-for="g in groups" :key="g.type" data-test="dg-group" style="display:flex;flex-direction:column;gap:6px">
          <div data-test="dg-group-label" style="font-size:.64rem;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--om-text-label);padding:4px 2px 0">{{ g.label }}</div>
          <div v-if="g.note" data-test="dg-group-note" :style="{ fontSize: '.68rem', color: g.available ? 'var(--om-text-muted)' : 'var(--om-text-placeholder)', padding: '0 2px', display: 'flex', gap: '5px' }">
            <span v-if="!g.available" class="mdi mdi-lock-outline"></span><span>{{ g.note }}</span>
          </div>
          <div
            v-for="c in g.cards" :key="c.key" data-test="dg-card" @click="pick(c)" v-hover="'border-color:var(--om-border-hover)'"
            :style="{ border: '1px solid ' + (c.selected ? 'var(--om-mint)' : 'var(--om-border)'), background: c.selected ? 'var(--om-card-raised)' : 'var(--om-card)', borderRadius: '6px', padding: '10px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '8px', transition: 'border-color .15s' }"
          >
            <div style="height:54px;border-radius:4px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span :class="'mdi ' + c.thumb" style="font-size:1.4rem;color:var(--om-text-muted)"></span></div>
            <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
              <span style="font-size:.8rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="c.title">{{ c.title }}</span>
              <span data-test="dg-card-source" style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="c.source">{{ c.source }}</span>
              <span data-test="dg-card-counts" style="font-size:.64rem;color:var(--om-text-value)">{{ c.counts }}</span>
              <div style="display:flex;justify-content:space-between;gap:6px;font-size:.64rem;color:var(--om-text-muted)">
                <span data-test="dg-card-type">{{ c.typeLabel }}</span>
                <span data-test="dg-card-computed" style="display:flex;align-items:center;gap:3px;color:var(--om-text-muted)"><span :class="'mdi ' + c.icon"></span>{{ c.computed }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div style="flex:1;min-width:0;display:flex;flex-direction:column;min-height:0">
      <div v-if="isEmpty" data-test="dg-empty" style="flex:1;overflow:auto;padding:32px;display:flex;justify-content:center;background:var(--om-inset)">
        <div style="max-width:620px;width:100%;display:flex;flex-direction:column;gap:14px">
          <div style="display:flex;flex-direction:column;gap:4px">
            <span style="font-size:1rem;font-weight:600;color:var(--om-text-strong)">No diagrams for this repository yet</span>
            <span style="font-size:.78rem;color:var(--om-text-muted)">Diagrams are computed from the analysed commit. Each type appears when the repository has what it needs and the analysis stage it reads from has finished.</span>
          </div>
          <div v-for="it in emptyItems" :key="it.type" data-test="dg-empty-item" style="display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:1px solid var(--om-border);border-radius:6px;background:var(--om-card)">
            <span style="font-size:.8rem;font-weight:600;color:var(--om-text-strong)">{{ it.label }}</span>
            <span style="font-size:.72rem;color:var(--om-text-value)">{{ it.needs }}</span>
            <span v-if="it.reason" style="font-size:.7rem;color:var(--om-text-placeholder);display:flex;gap:5px"><span class="mdi mdi-lock-outline"></span>{{ it.reason }}</span>
          </div>
        </div>
      </div>

      <template v-else>
        <div style="display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--om-border);flex-wrap:wrap">
          <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;min-width:0">
              <span data-test="dg-title" style="font-size:.95rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ header.title }}</span>
              <span v-if="header.type" data-test="dg-type-pill" style="font-size:.66rem;padding:0 7px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg);white-space:nowrap">{{ header.type }}</span>
            </div>
            <span data-test="dg-source" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">from {{ header.source }}<template v-if="header.sha"> · {{ header.sha }}</template></span>
          </div>
          <div v-if="isHops" style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)" title="Imports and importers this many steps from the file">
            <button v-for="h in hopChoices" :key="h.h" data-test="dg-hops" :data-hops="h.h" @click="h.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: h.on ? 'var(--om-card-raised)' : 'transparent', color: h.on ? 'var(--om-mint)' : 'var(--om-text-muted)' }">{{ h.label }}</button>
          </div>
          <label v-if="isGit" style="display:flex;align-items:center;gap:6px;font-size:.72rem;color:var(--om-text-muted)">Commits
            <select data-test="dg-git-count" class="om-select om-select--md" :value="gitCount" :title="countTitle" @change="pickCount">
              <option v-for="n in countChoices" :key="n" :value="n">{{ n === GIT_GRAPH_MAX_COMMITS ? n + ' (max)' : n }}</option>
            </select>
          </label>
          <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
            <button v-for="m in vtabs" :key="m.id" data-test="dg-tab" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: m.bg, color: m.fg }">{{ m.label }}</button>
          </div>
          <OmButton variant="primary" icon="tray-arrow-down" disabled title="Export is not available yet">Export</OmButton>
        </div>

        <div @click="closeExport" style="flex:1;min-height:0;display:flex;flex-direction:column;background:var(--om-inset);position:relative">
          <div v-if="isSource" style="flex:1;min-height:0;overflow:auto;padding:20px;display:flex;justify-content:center">
            <pre data-test="dg-mermaid" style="margin:0;width:100%;max-width:760px;padding:16px 18px;background:var(--om-terminal);border:1px solid var(--om-border);border-radius:6px;font-family:var(--font-mono);font-size:.74rem;line-height:1.65;color:var(--om-text-value);white-space:pre;overflow:auto">{{ mermaid }}</pre>
          </div>

          <template v-else>
            <div v-if="modelLoading || laying" style="position:absolute;top:10px;left:16px;font-size:.72rem;color:var(--om-text-muted);z-index:2">{{ modelLoading ? 'Loading diagram…' : 'Laying out…' }}</div>
            <div v-if="model && model.available === false" data-test="dg-unavailable" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)"><span class="mdi mdi-lock-outline"></span> {{ model.reason }}</div>
            <div v-else-if="layoutError" style="padding:24px;font-size:.8rem;color:var(--om-danger)">Layout failed: {{ layoutError }}</div>
            <div v-else-if="model && (isBox || isGraph) && elementCount(model) === 0" data-test="dg-nothing" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)">Nothing to draw in this scope.</div>
            <div v-else-if="model && isGit && (model.commits?.length ?? 0) === 0" data-test="dg-nothing" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)">No commits in this range.</div>

            <div v-if="gitView && gitView.rows.length" data-test="dg-git" style="flex:1;min-height:0;overflow:auto;background:var(--om-surface)">
              <div data-test="dg-git-stats" style="position:sticky;top:0;z-index:1;display:flex;gap:14px;padding:6px 16px;border-bottom:1px solid var(--om-border);background:var(--om-surface);font-size:.7rem;color:var(--om-text-muted)">
                <span>{{ plural(gitView.stats.commits, 'commit') }}</span><span>{{ plural(gitView.stats.branches, 'branch', 'branches') }}</span><span>{{ plural(gitView.stats.merges, 'merge') }}</span>
                <span style="margin-left:auto">Click a commit to open it in Commit History</span>
              </div>
              <div style="position:relative">
                <svg :width="gitView.width" :height="gitView.height" style="position:absolute;left:6px;top:0;pointer-events:none" xmlns="http://www.w3.org/2000/svg">
                  <line v-for="l in gitView.lines" :key="l.key" data-test="dg-git-line" :x1="l.x1" :y1="l.y1" :x2="l.x2" :y2="l.y2" :style="{ stroke: l.c, strokeWidth: 1.8 }" />
                  <path v-for="p in gitView.curves" :key="p.key" data-test="dg-git-curve" :d="p.d" :style="{ fill: 'none', stroke: p.c, strokeWidth: 1.8 }" />
                  <template v-for="c in gitView.circles" :key="c.key">
                    <circle v-if="c.ring" :cx="c.cx" :cy="c.cy" :r="c.r" :style="{ fill: c.fill, stroke: c.stroke, strokeWidth: c.sw }" />
                    <circle v-else data-test="dg-git-node" :data-merge="c.merge ? 'true' : 'false'" :cx="c.cx" :cy="c.cy" :r="c.r" :style="{ fill: c.fill, stroke: c.stroke, strokeWidth: c.sw }" />
                  </template>
                </svg>
                <div
                  v-for="r in gitView.rows" :key="r.sha" data-test="dg-commit" :data-sha="r.sha" @click="openCommit(r.sha)" v-hover="'background:var(--om-white-04)'"
                  :title="r.subject + ' · ' + r.short"
                  :style="{ height: GIT_ROW_HEIGHT + 'px', boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 110px 70px', gap: '12px', alignItems: 'center', padding: '0 16px 0 ' + (gitView.width + 20) + 'px', cursor: 'pointer', background: r.selected ? 'var(--om-mint-tint)' : 'transparent', borderTop: '1px solid var(--om-white-04)', fontSize: '.76rem' }"
                >
                  <div style="display:flex;align-items:center;gap:6px;min-width:0">
                    <span v-for="rf in r.refs" :key="rf" data-test="dg-commit-ref" style="font-family:var(--font-mono);font-size:.6rem;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-mint);white-space:nowrap"><span class="mdi mdi-source-branch"></span>{{ rf }}</span>
                    <span v-if="r.isMerge" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--om-text-muted)">merge</span>
                    <span :style="{ color: r.isMerge ? 'var(--om-text-muted)' : 'var(--om-text-strong)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }">{{ r.subject }}</span>
                  </div>
                  <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.author }}</span>
                  <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-blue);text-align:right">{{ r.short }}</span>
                </div>
              </div>
            </div>

            <div
              v-else-if="canvasView" ref="viewport" data-test="dg-canvas-wrap"
              @wheel.prevent="onWheel" @mousedown="onDown" @mousemove="onMove" @mouseup="onUp" @mouseleave="onUp"
              style="flex:1;min-height:0;position:relative;overflow:hidden;cursor:grab"
            >
              <svg data-test="dg-canvas" width="100%" height="100%" style="display:block;position:absolute;inset:0" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <marker id="dg-m-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" style="fill:none;stroke:var(--om-gray-300);stroke-width:1.3" /></marker>
                  <marker id="dg-m-arrow-solid" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" style="fill:var(--om-gray-300)" /></marker>
                  <marker id="dg-m-triangle" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M1 1L11 6L1 11z" style="fill:var(--om-card);stroke:var(--om-gray-300);stroke-width:1.3" /></marker>
                  <marker id="dg-m-one" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3.5" style="fill:var(--om-gray-300)" /></marker>
                  <marker id="dg-m-many" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3.5" style="fill:var(--om-card);stroke:var(--om-gray-300);stroke-width:1.3" /></marker>
                  <marker id="dg-g-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" style="fill:var(--om-gray-500)" /></marker>
                  <marker id="dg-g-arrow-cycle" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M1 1L9 5L1 9z" style="fill:var(--om-danger)" /></marker>
                </defs>
                <g data-test="dg-viewport" :transform="transform">
                  <template v-if="graphView">
                    <g
                      v-for="e in graphView.edges" :key="e.id" data-test="dg-edge" :data-id="e.id" :data-kind="e.kind"
                      :data-cycle="String(e.inCycle)" :data-no-import="String(e.noImport)" :data-direction="e.direction || null"
                    >
                      <title>{{ e.title }}</title>
                      <path
                        :d="e.d" :stroke-width="e.width" :stroke-dasharray="e.dash || null"
                        :marker-end="e.markerEnd ? 'url(#' + e.markerEnd + ')' : null"
                        :style="{ fill: 'none', stroke: e.stroke }"
                      />
                      <text
                        v-if="e.label || e.tag" :x="e.lx" :y="e.ly - 4" text-anchor="middle"
                        :style="{ fontFamily: 'var(--font-mono)', fontSize: '9px', fontWeight: e.tag ? 700 : 400, fill: e.tag ? 'var(--om-tone-yellow-fg)' : 'var(--om-text-muted)', paintOrder: 'stroke', stroke: 'var(--om-inset)', strokeWidth: 3 }"
                      >{{ e.tag ? e.tag + ' · ' + e.label : e.label }}</text>
                    </g>
                    <g
                      v-for="n in graphView.nodes" :key="n.id" data-test="dg-node" :data-id="n.id" :data-tone="n.tone"
                      :data-direct="n.isDirect === null ? null : String(n.isDirect)"
                      @click.stop="openNode(n.id)" :style="{ cursor: n.clickable ? 'pointer' : 'default' }"
                    >
                      <title>{{ n.title }}</title>
                      <rect :x="n.x" :y="n.y" :width="n.w" :height="n.h" rx="6" :stroke-dasharray="n.dash || null" :style="{ fill: n.fill, stroke: n.stroke, strokeWidth: n.tone === 'default' ? 1 : 1.6 }" />
                      <text data-test="dg-node-label" :x="n.x + n.w / 2" :y="n.y + (n.sub || n.badges.length ? 15 : 22)" text-anchor="middle" style="font-family:var(--font-mono);font-size:11px;fill:var(--om-text-strong)">{{ n.label }}</text>
                      <text v-if="n.sub || n.badges.length" :x="n.x + n.w / 2" :y="n.y + 29" text-anchor="middle" style="font-family:var(--font-mono);font-size:9px;fill:var(--om-text-muted)">
                        <tspan v-for="b in n.badges" :key="b.text" data-test="dg-node-badge" :style="{ fontWeight: 700, fill: b.tone === 'red' ? 'var(--om-danger)' : 'var(--om-tone-yellow-fg)' }">{{ b.text }} </tspan><tspan v-if="n.sub">{{ n.sub }}</tspan>
                      </text>
                    </g>
                  </template>
                  <template v-if="boxView">
                  <path
                    v-for="c in boxView.connectors" :key="c.id" data-test="dg-connector" :d="c.d"
                    :stroke-dasharray="c.dash || null"
                    :marker-start="c.markerStart ? 'url(#' + c.markerStart + ')' : null"
                    :marker-end="c.markerEnd ? 'url(#' + c.markerEnd + ')' : null"
                    style="fill:none;stroke:var(--om-gray-300);stroke-width:1.3"
                  ><title>{{ c.title }}</title></path>
                  <g v-for="b in boxView.boxes" :key="b.id" data-test="dg-box">
                    <title>{{ b.title }}</title>
                    <rect data-test="dg-box-frame" :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="6" style="fill:var(--om-card);stroke:var(--om-border)" />
                    <g @click.stop="openSource(b.source)" :style="{ cursor: b.source ? 'pointer' : 'default' }">
                      <rect data-test="dg-box-header" :x="b.x" :y="b.y" :width="b.w" :height="HEADER_HEIGHT" rx="6" style="fill:var(--om-card-raised)" />
                      <rect :x="b.x" :y="b.y + HEADER_HEIGHT / 2" :width="b.w" :height="HEADER_HEIGHT / 2" style="fill:var(--om-card-raised)" />
                      <line :x1="b.x" :x2="b.x + b.w" :y1="b.y + HEADER_HEIGHT" :y2="b.y + HEADER_HEIGHT" style="stroke:var(--om-border)" />
                      <text data-test="dg-box-label" :x="b.x + 10" :y="b.y + 19" style="font-family:var(--font-mono);font-size:12px;font-weight:600;fill:var(--om-text-strong)">{{ b.label }}</text>
                      <text v-if="b.stereotype" :x="b.x + b.w - 10" :y="b.y + 19" text-anchor="end" style="font-family:var(--font-mono);font-size:10px;fill:var(--om-text-muted)">{{ b.stereotype }}</text>
                    </g>
                    <g v-for="r in b.rows" :key="r.id" data-test="dg-row" @click.stop="openSource(r.source)" :style="{ cursor: r.source ? 'pointer' : 'default' }">
                      <title>{{ r.title }}</title>
                      <rect :x="b.x + 1" :y="r.y" :width="b.w - 2" :height="ROW_HEIGHT" :style="{ fill: r.rowFill }" />
                      <line v-if="r.index > 0" :x1="b.x" :x2="b.x + b.w" :y1="r.y" :y2="r.y" style="stroke:var(--om-white-04)" />
                      <text data-test="dg-row-key" :x="b.x + 8" :y="r.y + 16" :style="{ fontFamily: 'var(--font-mono)', fontSize: '9px', fontWeight: 700, fill: r.keyFg }">{{ r.key }}</text>
                      <text :x="b.x + 32" :y="r.y + 16" style="font-family:var(--font-mono);font-size:11px;fill:var(--om-text-value)">{{ r.label }}</text>
                      <text :x="b.x + b.w - 10" :y="r.y + 16" text-anchor="end" style="font-family:var(--font-mono);font-size:11px;fill:var(--om-text-muted)">{{ r.type }}</text>
                    </g>
                  </g>
                  </template>
                </g>
              </svg>
              <div style="position:absolute;right:12px;bottom:12px;display:flex;align-items:center;gap:2px;padding:2px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border)" @mousedown.stop>
                <button class="om-ghost-icon" data-test="dg-zoom-out" title="Zoom out" @click="zout"><span class="mdi mdi-minus"></span></button>
                <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);min-width:38px;text-align:center">{{ zoomPct }}</span>
                <button class="om-ghost-icon" data-test="dg-zoom-in" title="Zoom in" @click="zin"><span class="mdi mdi-plus"></span></button>
                <button class="om-ghost-icon" data-test="dg-fit" title="Fit" @click="fit"><span class="mdi mdi-fit-to-screen-outline"></span></button>
              </div>
            </div>
            <div v-else style="flex:1"></div>
          </template>

          <div v-if="footer.length" data-test="dg-footer" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:6px 16px;border-top:1px solid var(--om-border);background:var(--om-surface);font-size:.7rem;color:var(--om-text-muted)">
            <span v-for="(f, i) in footer" :key="i" style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-information-outline"></span>{{ f }}</span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
