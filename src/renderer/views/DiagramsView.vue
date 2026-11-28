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
// Exports (FR-117, CDIAG-011): the Export menu (Mermaid .mmd, PlantUML,
// SVG, PNG 2×, Copy Mermaid; src/shared/diagrams/diagramExport.js) builds
// each file here (the text from diagramSource, a standalone SVG and a PNG
// rasterised from it at 2x by src/renderer/lib/diagramSvg.js) and writes it
// through diagrams:export, whose native save dialog is in main, as
// <repo>-<diagram>-<short sha>.<ext>. Copy Mermaid goes through
// diagrams:copy. PlantUML is disabled with the reason for the git graph. The
// prototype shortcuts work while this screen is open: ⌘⇧M, ⌘⇧S, ⌘⇧P and ⌘C
// (Ctrl on Windows and Linux; ⌘C leaves a text selection or a field alone).
// Nothing here makes a network request.
// AI-assisted diagrams (AIDIAG-008, NFR-036; models with `aiAssisted`) get an
// AI-assisted header comment in .mmd / .puml / Copy Mermaid
// (src/shared/diagrams/aiMarker.js) and a footer note in .svg and .png
// (diagramSvg); computed diagrams export as before.
//
// "+ Generate diagram" (FR-118, CDIAG-011) opens
// src/renderer/components/diagrams/GenerateDiagramDialog.vue: pick a type and
// a scope it allows and the result opens through store.openDiagram. A result
// over the box / node limit says "Showing N of M" and offers to narrow the
// scope. The prototype's AI-assisted and request-flow sample cards and the
// Prototype banner are gone.
//
// AI-assisted diagrams (AIDIAG-006, epic 18 FR-121, FR-122, FR-124..FR-127,
// NFR-036): the gallery's AI-assisted group lists the repo domain map and the
// AI diagrams generated this session as cards in the --ai colour with the
// sparkle icon. "+ Generate diagram" also offers sequence, domain map and
// question types (disabled with the reason when unavailable). Opening an AI
// diagram shows the indigo notice strip (provider and model, items dropped by
// validation, "out of date" with Regenerate, the privacy badge and Guard
// bypassed state as in Ask, citations for question diagrams) and draws the
// stored result with the Epic 17 graph renderer (src/renderer/lib/aiDiagramModel.js
// aiResultToModel). Generation shows the graph steps like Ask's thinking steps,
// with Cancel (stores/aiDiagramStore.js). Computed diagrams get an Annotate
// action: the caption and notes appear in a side panel
// (components/diagrams/AnnotatePanel.vue) and the computed diagram is not
// changed. Model-written text is only ever rendered by text interpolation.
//
// Call graph and request flow (CALLG-008, epic 19 FR-131, FR-132, FR-134;
// src/renderer/lib/callDiagramViewModel.js): the call graph is drawn by the
// graph renderer with edges styled by resolution (solid exact / import,
// dashed typed receiver, dotted name only) and a legend; a depth control
// (1-3) and an external-calls toggle (grey leaf nodes) re-request it; the
// footer shows the unresolved share. Request flows are drawn by the sequence
// renderer (src/renderer/lib/sequenceDiagramModel.js) on the same zoomable
// canvas, with the depth / cap message in the footer. Clicking a call graph
// edge or a request flow message opens the call site in Files. The gallery's
// Request flows group lists the detected routes (method pill in the
// Dependencies tone colours, path, framework), and "+ Generate diagram"
// offers both. Both export like any Epic 17 diagram.
//
// Test map (STAPI-005, epic 20 FR-139; src/renderer/lib/testMapViewModel.js):
// drawn by the graph renderer with files (module / folder scope) or modules
// (repo view, with the tested share) in the Code Quality missing-tests tones,
// a legend in the same tones and the note that "has a test" is not line
// coverage. Clicking a file opens it in Files; clicking a module of the repo
// view opens that module's test map. The gallery's Test map group lists the
// repo view and one card per module. Exports like any Epic 17 diagram.
//
// Module API (STAPI-006, epic 20 FR-141; src/renderer/lib/moduleApiViewModel.js):
// the gallery's Module API group lists one card per module with exported
// symbols (diagrams:list apiGroups). The diagram is drawn by the box renderer
// above: one box listing the module's public API (kind key, name, signature;
// the full signature and its consumers on hover) and one box per consuming
// module linked to it. Clicking a symbol opens its definition line in Files;
// it exports like any Epic 17 diagram.
//
// State machines (STAPI-004, epic 20 FR-138; src/renderer/lib/stateDiagramViewModel.js):
// the gallery's State machines group lists one card per machine
// (diagrams:list stateGroups); an inferred machine's card reads "Computed ·
// inferred" and has a dashed border. The graph renderer draws a filled start
// dot, rounded state boxes and labelled transition arrows; states with no
// incoming or outgoing transitions get a coloured border and a badge; an
// inferred machine has dashed states and transitions, "· inferred" in the
// header pill and "inferred from N assignments" in the footer. Clicking a
// transition opens its line in Files; it exports like any Epic 17 diagram.
//
// Route surface (STAPI-008, epic 20 FR-140, FR-142;
// src/renderer/lib/routeSurfaceViewModel.js): the gallery's Route surface
// group lists the repo card (diagrams:list surfaceGroups). The graph renderer
// draws the route tree: path prefixes linked to their routes, each route with
// a method pill in the Epic 19 method colours, its path, handler and module;
// undocumented routes carry an amber tag and OpenAPI operations no route
// matches a grey one, with a legend; the footer states the counts ("3 OpenAPI
// paths not matched"). Clicking a route opens its handler in Files (an
// inline handler at the route's line), clicking a declared operation opens
// the spec at its line, and a route's "flow" action opens its Epic 19
// request flow. It exports like any Epic 17 diagram.
//
// Git graph rows badge bot and AI agent commits "Bot" / "AI agent" beside the
// author (AUTHID-011, epic 46 FR-229; lib/gitDiagramModel.js).
//
// Epic 20 gallery and Generate (STAPI-009, FR-143; src/renderer/lib/stateTestApiModel.js):
// the State machines, Test map and API surface (Route surface, Module API)
// groups appear only when they have cards; "+ Generate diagram" offers the four
// types with their scope picker, disabled with the reason when there is no data.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { fetchDiagramList, fetchDiagram, exportDiagram, copyDiagramText } from '@/data/insightData.js';
import { tabs } from '../lib/viewHelpers.js';
import { layoutDiagram } from '../lib/moduleLayout.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, DEFAULT_GIT_COMMITS, GIT_GRAPH_MAX_COMMITS, importHops, gitCommitLimit } from '../../shared/diagrams/diagramModel.js';
import { exportMenu, exportFileName, exportShortcut } from '../../shared/diagrams/diagramExport.js';
import { exportSource } from '../../shared/diagrams/aiMarker.js';
import { diagramSvg, svgToPng } from '../lib/diagramSvg.js';
import { truncationNotice } from '../lib/generateDiagramModel.js';
import GenerateDiagramDialog from '../components/diagrams/GenerateDiagramDialog.vue';
import {
  HEADER_HEIGHT, ROW_HEIGHT, ZOOM_MAX, ZOOM_MIN, buildBoxView, completenessNotes, fitView,
} from '../lib/boxDiagramModel.js';
import { galleryGroups, hasAnyDiagram, emptyStateItems, firstCard, cardKey, TYPE_ICONS } from '../lib/diagramGalleryModel.js';
import { buildGraphView, nodeTarget } from '../lib/graphDiagramModel.js';
import { buildGitView, gitCountChoices, GIT_ROW_HEIGHT } from '../lib/gitDiagramModel.js';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import AiNoticeStrip from '../components/diagrams/AiNoticeStrip.vue';
import AiDiagramProgress from '../components/diagrams/AiDiagramProgress.vue';
import AnnotatePanel from '../components/diagrams/AnnotatePanel.vue';
import { useAiDiagramStore } from '../stores/aiDiagramStore.js';
import { usePrivacyStore } from '../stores/privacyStore.js';
import { privacyBadge, privacyModeFromState } from '../lib/privacyModel.js';
import { aiGalleryGroup, aiResultToModel, aiRunKey, aiTypeStatus, AI_KIND_LABELS } from '../lib/aiDiagramModel.js';
import { buildSequenceView } from '../lib/sequenceDiagramModel.js';
import { CALL_DIAGRAM_LABELS, callGraphDepth, isCallDiagramType } from '../../shared/diagrams/callDiagramModel.js';
import { requestFlowGroup, callFooterNotes, CALL_EDGE_LEGEND, CALL_DEPTH_CHOICES } from '../lib/callDiagramViewModel.js';
import { testMapGroup, testMapLegend, TEST_MAP_NOTE } from '../lib/testMapViewModel.js';
import { moduleApiGroup } from '../lib/moduleApiViewModel.js';
import { stateMachineGroup, stateTypeLabel } from '../lib/stateDiagramViewModel.js';
import { routeSurfaceGroup, routeFlowScope, ROUTE_SURFACE_LEGEND, ROUTE_SURFACE_HINT } from '../lib/routeSurfaceViewModel.js';
import { stateTestApiGroups } from '../lib/stateTestApiModel.js';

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
  const label = DIAGRAM_LABELS[o.type] ?? CALL_DIAGRAM_LABELS[o.type] ?? String(o.type);
  return {
    key, type: o.type, scope: o.scope ?? null, title: label, typeLabel: label, source: o.scope?.path ?? '', counts: '',
    computed: 'Computed', icon: 'mdi-function-variant', thumb: `mdi-${TYPE_ICONS[o.type] ?? 'shape-outline'}`, selected: true,
  };
});
const ai = useAiDiagramStore();
const privacy = usePrivacyStore();
onMounted(() => {
  ai.start();
  privacy.start();
});
onBeforeUnmount(() => privacy.stop());

// The Request flows group (CALLG-008): after the computed types, only when main reports call groups.
const routeGroup = computed(() => requestFlowGroup(list.value, selectedKey.value));
// The State machines group (STAPI-004): after Request flows, only when main reports state groups.
const stateGroup = computed(() => stateMachineGroup(list.value, selectedKey.value));
// The Test map group (STAPI-005): after State machines, only when main reports test groups.
const testGroup = computed(() => testMapGroup(list.value, selectedKey.value));
// The Module API group (STAPI-006): after the test map, only when main reports API groups.
const apiGroup = computed(() => moduleApiGroup(list.value, selectedKey.value));
// The Route surface group (STAPI-008): after Module API, only when main reports surface groups.
const surfaceGroup = computed(() => routeSurfaceGroup(list.value, selectedKey.value));
// The Epic 20 groups in gallery order (STAPI-009, FR-143): State machines, Test
// map, then the API surface section (Route surface, Module API), each only when it has cards.
const stateTestApi = computed(() => stateTestApiGroups(list.value, selectedKey.value));
const computedGroups = computed(() => [
  ...galleryGroups(list.value, selectedKey.value),
  ...[routeGroup.value].filter(Boolean),
  ...stateTestApi.value,
]);
// The AI-assisted group (AIDIAG-006): last, only when main reports AI types.
const aiGroup = computed(() => aiGalleryGroup(list.value, ai.recent, S.diagram));
const groups = computed(() => (aiGroup.value ? [...computedGroups.value, aiGroup.value] : computedGroups.value));
const allCards = computed(() => groups.value.flatMap((g) => g.cards));
const selectedAiCard = computed(() => (aiGroup.value?.cards ?? []).find((c) => c.key === S.diagram) ?? null);
const selectedCard = computed(() => allCards.value.find((c) => c.key === S.diagram) ?? openedCard.value ?? firstCard(computedGroups.value));
const selectedKey = computed(() => {
  const cards = [
    ...galleryGroups(list.value, null).flatMap((g) => g.cards),
    ...(requestFlowGroup(list.value, null)?.cards ?? []),
    ...(stateMachineGroup(list.value, null)?.cards ?? []),
    ...(testMapGroup(list.value, null)?.cards ?? []),
    ...(moduleApiGroup(list.value, null)?.cards ?? []),
    ...(routeSurfaceGroup(list.value, null)?.cards ?? []),
  ];
  return (cards.find((c) => c.key === S.diagram) ?? openedCard.value ?? cards[0])?.key ?? null;
});
const isEmpty = computed(
  () =>
    !listLoading.value &&
    !openedCard.value &&
    !hasAnyDiagram(list.value) &&
    !(routeGroup.value?.cards.length) &&
    !(stateGroup.value?.cards.length) &&
    !(testGroup.value?.cards.length) &&
    !(apiGroup.value?.cards.length) &&
    !(surfaceGroup.value?.cards.length) &&
    !(aiGroup.value?.cards.length),
);
const emptyItems = computed(() => emptyStateItems(list.value));
const pick = (c) => store.setState({ diagram: c.key, exportOpen: false });

// --- the selected diagram ---------------------------------------------------------

// The selected AI card's request and stored result (AIDIAG-006); defined before
// the model watch below, which reads them on its first (immediate) run.
const aiRequest = (c) => ({ kind: c.aiKind, scopeRef: c.scopeRef ?? '', question: c.question ?? null });
const aiSelectedKey = computed(() => (selectedAiCard.value ? aiRunKey(aiRequest(selectedAiCard.value)) : null));
const aiResult = computed(() => (aiSelectedKey.value ? ai.results[aiSelectedKey.value] ?? null : null));

const model = ref(null);
const modelLoading = ref(false);
let modelSeq = 0;

// Import neighbourhood hops (1 or 2) and the git graph commit count (up to
// the documented cap). A diagram opened with options starts from them.
const hops = ref(1);
const gitCount = ref(DEFAULT_GIT_COMMITS);
// Call graph depth (1-3) and whether external packages are shown (CALLG-008).
const callDepth = ref(callGraphDepth());
const callExternal = ref(false);
watch(
  () => S.dgOpen?.key ?? null,
  () => {
    const o = S.dgOpen?.options ?? {};
    hops.value = importHops(o.hops);
    gitCount.value = gitCommitLimit(o.commits);
    callDepth.value = callGraphDepth(o.depth);
    callExternal.value = o.external === true;
  },
  { immediate: true },
);

function optionsFor(type) {
  if (type === 'import_neighbourhood') return { hops: hops.value };
  if (type === 'git_graph') return { commits: gitCount.value };
  if (type === 'call_graph') return { depth: callDepth.value, external: callExternal.value };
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
    if (c.ai) {
      // An AI diagram: the latest stored result, kept in step by the watch on aiResult.
      model.value = aiResultToModel(aiResult.value);
      modelLoading.value = false;
      if (!(aiSelectedKey.value in ai.results)) await ai.load(aiRequest(c));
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

// --- AI-assisted diagrams (AIDIAG-006) ---------------------------------------------

const aiRun =computed(() => (aiSelectedKey.value && ai.run?.key === aiSelectedKey.value ? ai.run : null));
const aiRunning = computed(() => Boolean(aiRun.value && (aiRun.value.status === 'starting' || aiRun.value.status === 'running')));
const aiBusy = computed(() => Boolean(ai.run && (ai.run.status === 'starting' || ai.run.status === 'running')));
const aiAvailable = computed(() => (selectedAiCard.value ? aiTypeStatus(list.value, selectedAiCard.value.aiKind) : null));
watch(aiResult, (r) => {
  if (selectedAiCard.value) model.value = aiResultToModel(r);
});
const badge = computed(() => privacyBadge(privacyModeFromState({ llm: S.llm, localProvider: S.localProvider, privacyMode: privacy.mode })));
const generateAiSelected = () => {
  if (selectedAiCard.value) ai.generate(aiRequest(selectedAiCard.value));
};
const openSent = (id) => store.go('settings', { guardLogSel: id });
const openCite = (c) => store.openFileAt(c.path, c.startLine, c.endLine);

// Annotate (FR-125): the annotation of the open computed diagram, in a side panel.
// Shown only when main reports AI types (diagrams:list aiGroups), like the AI gallery group.
const aiEnabled = computed(() => Array.isArray(list.value?.aiGroups) && list.value.aiGroups.length > 0);
const annotateOpen = ref(false);
const annotateRef = computed(() => (selectedCard.value && !selectedCard.value.ai && model.value && model.value.available !== false ? cardKey(model.value.type, model.value.scope) : null));
const annotateReq = computed(() => (annotateRef.value ? { kind: 'annotation', scopeRef: annotateRef.value, question: null } : null));
const annotateKey = computed(() => (annotateReq.value ? aiRunKey(annotateReq.value) : null));
const annotation = computed(() => (annotateKey.value ? ai.results[annotateKey.value] ?? null : null));
const annotateRun = computed(() => (annotateKey.value && ai.run?.key === annotateKey.value ? ai.run : null));
const annotateLoading = computed(() => Boolean(annotateKey.value && ai.loading[annotateKey.value]));
/** Why Annotate is off, or null. */
const annotateBlocked = computed(() => {
  if (!annotateRef.value) return 'No computed diagram is open';
  if (model.value?.kind === 'git') return 'The git graph shows commits, not source lines, so it cannot be annotated.';
  const st = aiTypeStatus(list.value, 'annotation');
  return st.available ? null : st.reason;
});
async function annotate() {
  closeExport();
  if (annotateBlocked.value) {
    store.toast(annotateBlocked.value);
    return;
  }
  annotateOpen.value = true;
  const req = annotateReq.value;
  const key = annotateKey.value;
  const stored = key in ai.results ? ai.results[key] : await ai.load(req);
  if (!stored && !ai.isRunning(key) && annotateKey.value === key) ai.generate(req);
}
const generateAnnotation = () => {
  if (annotateReq.value) ai.generate(annotateReq.value);
};
watch(annotateKey, (k) => {
  if (!k) annotateOpen.value = false;
  else if (annotateOpen.value && !(k in ai.results)) ai.load(annotateReq.value);
});

const isBox = computed(() => model.value?.kind === 'box');
const isGraph = computed(() => model.value?.kind === 'graph');
const isGit = computed(() => model.value?.kind === 'git');
const isSequence = computed(() => model.value?.kind === 'sequence');
const isCallGraph = computed(() => model.value?.type === 'call_graph');
const depthChoices = computed(() => CALL_DEPTH_CHOICES.map((d) => ({ d, on: callDepth.value === d, pick: () => { callDepth.value = d; } })));
const callLegend = CALL_EDGE_LEGEND;
const isTestMap = computed(() => model.value?.type === 'test_map' && model.value.available !== false);
const testLegend = computed(() => (isTestMap.value ? testMapLegend(model.value) : []));
const testNote = TEST_MAP_NOTE;
const isRouteSurface = computed(() => model.value?.type === 'route_surface' && model.value.available !== false);
const routeLegend = ROUTE_SURFACE_LEGEND;
const routeHint = ROUTE_SURFACE_HINT;
const isHops = computed(() => model.value?.type === 'import_neighbourhood');
const hopChoices = computed(() => [1, 2].map((h) => ({ h, label: h === 1 ? '1 hop' : '2 hops', on: hops.value === h, pick: () => { hops.value = h; } })));
const countChoices = gitCountChoices();
const pickCount = (e) => { gitCount.value = gitCommitLimit(e.target.value); };
const countTitle = `Commits to show, newest first (at most ${GIT_GRAPH_MAX_COMMITS}, the git graph cap)`;
const elementCount = (m) => (m.kind === 'box' ? (m.boxes?.length ?? 0) : (m.nodes?.length ?? 0));
const mermaid = computed(() => (model.value ? exportSource(model.value, 'mermaid') : ''));
const footer = computed(() => {
  const m = model.value;
  if (!m || m.available === false) return [];
  if (isCallDiagramType(m.type)) return callFooterNotes(m, { depth: m.type === 'call_graph' ? callDepth.value : undefined });
  return completenessNotes(m);
});

const header = computed(() => {
  const m = model.value;
  const c = selectedCard.value;
  const type = m?.type ?? c?.type ?? null;
  const sha = m?.commitSha ? String(m.commitSha).slice(0, 7) : '';
  if (c?.ai) {
    return { title: m?.title ?? c.title, type: AI_KIND_LABELS[c.aiKind] ?? c.typeLabel, source: m?.source ?? c.source, sha, ai: true };
  }
  return {
    title: m?.title ?? c?.title ?? 'Diagrams',
    // A state machine's pill says when it is inferred (STAPI-004).
    type: type === 'state_machine' ? stateTypeLabel(m) : type ? DIAGRAM_LABELS[type] ?? CALL_DIAGRAM_LABELS[type] ?? type : '',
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
// Request flows (CALLG-008): the sequence renderer lays them out itself, without elkjs.
const seqView = computed(() => {
  if (!isSequence.value || model.value.available === false) return null;
  const v = buildSequenceView(model.value);
  return v.participants.length > 0 ? v : null;
});
const canvasAny = computed(() => canvasView.value ?? seqView.value);
watch(seqView, async (v) => {
  if (!v) return;
  await nextTick();
  fit();
});

// --- zoom, pan and fit --------------------------------------------------------------

const viewport = ref(null);
const view = ref({ zoom: 1, x: 0, y: 0 });
const viewportSize = () => ({ width: viewport.value?.clientWidth || 1000, height: viewport.value?.clientHeight || 620 });
const transform = computed(() => `translate(${view.value.x} ${view.value.y}) scale(${view.value.zoom})`);
const zoomPct = computed(() => `${Math.round(view.value.zoom * 100)}%`);

function fit() {
  const size = layout.value ?? seqView.value;
  if (!size) return;
  view.value = fitView(size, viewportSize());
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

/** A call graph edge click: its call site in Files (CALLG-008). */
const openEdge = (e) => openSource(e.source);

/** Graph node click: the module in Architecture, the file in Files, the package in Dependencies, a function at its line. */
function openNode(id) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  const t = nodeTarget((model.value?.nodes ?? []).find((n) => n.id === id));
  if (!t) return;
  // A module of the test map's repo view opens that module's test map (STAPI-005).
  if (t.kind === 'module' && model.value?.type === 'test_map') store.openDiagram('test_map', { kind: 'module', path: t.path });
  else if (t.kind === 'module') store.openModule(t.path);
  // A file ref may carry a line (a route surface's declared OpenAPI operation, STAPI-008).
  else if (t.kind === 'file') store.openFileAt(t.path, t.line, t.line);
  else if (t.kind === 'package') store.openPackage(t.path);
  else if (t.kind === 'function') store.openFileAt(t.path, t.line, t.line);
}

/** A route's secondary action (STAPI-008): its Epic 19 request flow. */
function openFlow(id) {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  const scope = routeFlowScope((model.value?.nodes ?? []).find((n) => n.id === id));
  if (scope) store.openDiagram('request_flow', scope);
}

/** Git graph commit click: open it in Commit History (FR-115). */
const openCommit = (sha) => store.openCommit(sha);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const closeExport = () => S.exportOpen && store.setState({ exportOpen: false });

// --- exports and Copy Mermaid (FR-117) --------------------------------------------------

const repoStore = useRepoStore();
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');

/** Why the Export button is off, or null when it is on. */
const exportBlocked = computed(() => {
  const m = model.value;
  if (!m) return 'No diagram is open';
  if (m.available === false) return m.reason || 'This diagram is not available yet';
  return null;
});
/** Why SVG / PNG are off (nothing drawn yet), or null. */
const pictureReason = computed(() => {
  const m = model.value;
  if (!m || exportBlocked.value) return exportBlocked.value;
  if (m.kind === 'git') return (m.commits?.length ?? 0) === 0 ? 'No commits to draw' : null;
  // Sequence diagrams (request flows, CALLG-006) are laid out by diagramSvg itself, without elkjs.
  if (m.kind === 'sequence') return (m.participants?.length ?? 0) === 0 ? 'Nothing to draw in this scope' : null;
  if (elementCount(m) === 0) return 'Nothing to draw in this scope';
  if (layoutError.value) return 'The layout failed';
  if (!layout.value) return 'Laying out…';
  return null;
});
const exportItems = computed(() => (model.value ? exportMenu(model.value.type, { mac: isMac, pictureReason: pictureReason.value }) : []));
const toggleExport = () => store.setState((s) => ({ exportOpen: !s.exportOpen }));

/** The file contents for a format: text for .mmd / .puml / .svg, PNG bytes rasterised from the SVG. */
async function exportData(m, format) {
  if (format === 'mmd') return mermaid.value;
  if (format === 'puml') return exportSource(m, 'plantuml');
  const pic = diagramSvg(m, { layout: layout.value });
  if (!pic) return null;
  if (format === 'svg') return pic.svg;
  return svgToPng(pic.svg, pic.width, pic.height);
}

function savedMessage(filePath) {
  const p = String(filePath ?? '');
  const cut = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return cut < 0 ? `Saved ${p}` : `Saved ${p.slice(cut + 1)} to ${p.slice(0, cut)}`;
}

let exporting = false;
async function runExport(id) {
  closeExport();
  const m = model.value;
  if (!m || exportBlocked.value || exporting) return;
  const it = exportItems.value.find((x) => x.id === id);
  if (!it) return;
  if (it.disabled) {
    store.toast(it.reason);
    return;
  }
  if (id === 'copy') {
    const ok = await copyDiagramText(mermaid.value);
    store.toast(ok ? 'Mermaid source copied to clipboard' : 'Could not copy to the clipboard');
    return;
  }
  exporting = true;
  try {
    const data = await exportData(m, id);
    if (data === null || data === undefined) {
      store.toast(pictureReason.value || 'Nothing to export');
      return;
    }
    const fileName = exportFileName({ repoName: repoStore.repo?.name, title: m.title, type: m.type, commitSha: m.commitSha }, id);
    const r = await exportDiagram({ format: id, fileName, data });
    if (r?.ok) store.toast(savedMessage(r.path));
    else if (!r?.canceled) store.toast(`Export failed: ${r?.error || 'unknown error'}`);
  } catch (err) {
    store.toast(`Export failed: ${err?.message || err}`);
  } finally {
    exporting = false;
  }
}

const isEditable = (t) => !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName ?? ''));
function hasTextSelection() {
  try {
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    return !!sel && String(sel.toString?.() ?? '') !== '';
  } catch {
    return false;
  }
}

/** ⌘⇧M / ⌘⇧S / ⌘⇧P export and ⌘C copies Mermaid (Ctrl on Windows and Linux). */
function onShortcut(e) {
  const id = exportShortcut(e);
  if (!id || S.pal || genOpen.value || exportBlocked.value) return;
  if (id === 'copy' && (isEditable(e.target) || hasTextSelection())) return;
  e.preventDefault();
  runExport(id);
}
onMounted(() => window.addEventListener('keydown', onShortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', onShortcut));

// --- "+ Generate diagram" (FR-118) --------------------------------------------------------

const genOpen = ref(false);
const genInitial = ref(null);
function openGenerate(initial = null) {
  closeExport();
  genInitial.value = initial;
  genOpen.value = true;
}
const closeGenerate = () => { genOpen.value = false; };
function generate({ type, scope }) {
  genOpen.value = false;
  store.openDiagram(type, scope);
}
/** An AI type from the dialog: start it and open its card, which shows the progress. */
function generateAi(req) {
  genOpen.value = false;
  store.setState({ diagram: aiRunKey(req), dtab: 'canvas', exportOpen: false });
  ai.generate(req);
}
const truncation = computed(() => (model.value && model.value.available !== false ? truncationNotice(model.value) : null));
const narrowScope = () => openGenerate(model.value ? { type: model.value.type, scope: model.value.scope } : null);
</script>

<template>
  <div style="flex:1;min-height:0;display:flex">
    <div data-test="dg-gallery" style="width:260px;flex-shrink:0;border-right:1px solid var(--om-border);background:var(--om-surface);display:flex;flex-direction:column;min-height:0">
      <div style="padding:12px 14px;border-bottom:1px solid var(--om-border);display:flex;align-items:center;justify-content:space-between">
        <span style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Diagrams</span>
        <button class="om-ghost-icon" data-test="dg-generate" title="Generate diagram" aria-label="Generate diagram" style="color:var(--om-text-muted)" @click="openGenerate()"><span class="mdi mdi-plus"></span></button>
      </div>
      <div style="flex:1;overflow:auto;padding:10px;display:flex;flex-direction:column;gap:8px">
        <div v-if="listLoading" style="font-size:.74rem;color:var(--om-text-muted);padding:4px">Loading diagrams…</div>
        <div v-for="g in groups" :key="g.type" data-test="dg-group" style="display:flex;flex-direction:column;gap:6px">
          <div v-if="g.heading" data-test="dg-section-label" style="font-size:.66rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--om-text-strong);padding:8px 2px 0;border-top:1px solid var(--om-border);display:flex;align-items:center;gap:4px"><span class="mdi mdi-api"></span>{{ g.heading }}</div>
          <div data-test="dg-group-label" :style="{ fontSize: '.64rem', fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase', color: g.ai ? 'var(--ai)' : 'var(--om-text-label)', padding: '4px 2px 0', display: 'flex', alignItems: 'center', gap: '4px' }"><span v-if="g.ai" class="mdi mdi-creation"></span>{{ g.label }}</div>
          <div v-if="g.note" data-test="dg-group-note" :style="{ fontSize: '.68rem', color: g.available ? 'var(--om-text-muted)' : 'var(--om-text-placeholder)', padding: '0 2px', display: 'flex', gap: '5px' }">
            <span v-if="!g.available" class="mdi mdi-lock-outline"></span><span>{{ g.note }}</span>
          </div>
          <div
            v-for="c in g.cards.filter((x) => x.route)" :key="c.key" data-test="dg-route-card" :data-selected="c.selected ? 'true' : 'false'" @click="pick(c)" v-hover="'border-color:var(--om-border-hover)'"
            :title="c.title + ' · ' + c.source" :style="{ border: '1px solid ' + (c.selected ? 'var(--om-mint)' : 'var(--om-border)'), background: c.selected ? 'var(--om-card-raised)' : 'var(--om-card)', borderRadius: '6px', padding: '7px 9px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '3px', transition: 'border-color .15s' }"
          >
            <div style="display:flex;align-items:center;gap:6px;min-width:0">
              <span data-test="dg-route-method" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.6rem', fontWeight: 700, padding: '0 6px', borderRadius: '999px', background: c.method.bg, color: c.method.fg, whiteSpace: 'nowrap' }">{{ c.method.text }}</span>
              <span data-test="dg-route-path" style="font-family:var(--font-mono);font-size:.74rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.path }}</span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:6px;font-size:.64rem;color:var(--om-text-muted);min-width:0">
              <span data-test="dg-route-source" style="font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.source }}</span>
              <span data-test="dg-route-framework" style="white-space:nowrap">{{ c.framework }}</span>
            </div>
          </div>
          <div
            v-for="c in g.cards.filter((x) => !x.route)" :key="c.key" data-test="dg-card" :data-ai="c.ai ? 'true' : null" :data-inferred="c.inferred ? 'true' : null" @click="pick(c)" v-hover="c.ai ? 'border-color:var(--ai)' : 'border-color:var(--om-border-hover)'"
            :style="{ border: (c.ai || c.inferred ? '1px dashed ' : '1px solid ') + (c.selected ? (c.ai ? 'var(--ai)' : 'var(--om-mint)') : (c.ai ? 'var(--ai-line)' : 'var(--om-border)')), background: c.ai ? 'var(--ai-bg)' : c.selected ? 'var(--om-card-raised)' : 'var(--om-card)', borderRadius: '6px', padding: '10px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: '8px', transition: 'border-color .15s' }"
          >
            <div style="height:54px;border-radius:4px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span :class="'mdi ' + c.thumb" :style="{ fontSize: '1.4rem', color: c.ai ? 'var(--ai)' : 'var(--om-text-muted)' }"></span></div>
            <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
              <span style="font-size:.8rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="c.title">{{ c.title }}</span>
              <span data-test="dg-card-source" style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="c.source">{{ c.source }}</span>
              <span style="font-size:.64rem;color:var(--om-text-value)"><MetricTip v-if="c.counts" metric="diagram_counts"><span data-test="dg-card-counts">{{ c.counts }}</span></MetricTip><span v-else data-test="dg-card-counts"></span></span>
              <div style="display:flex;justify-content:space-between;gap:6px;font-size:.64rem;color:var(--om-text-muted)">
                <span data-test="dg-card-type">{{ c.typeLabel }}</span>
                <span data-test="dg-card-computed" :style="{ display: 'flex', alignItems: 'center', gap: '3px', color: c.ai ? 'var(--ai)' : 'var(--om-text-muted)' }"><span :class="'mdi ' + c.icon"></span>{{ c.computed }}</span>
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
              <span v-if="header.type" data-test="dg-type-pill" :style="{ fontSize: '.66rem', padding: '0 7px', borderRadius: '999px', background: header.ai ? 'var(--ai-bg)' : 'var(--om-tone-neutral-bg)', color: header.ai ? 'var(--ai)' : 'var(--om-tone-neutral-fg)', border: header.ai ? '1px solid var(--ai-line)' : 'none', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: '3px' }"><span v-if="header.ai" class="mdi mdi-creation"></span>{{ header.ai ? 'AI-assisted · ' + header.type : header.type }}</span>
            </div>
            <span data-test="dg-source" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">from {{ header.source }}<template v-if="header.sha"> · {{ header.sha }}</template></span>
          </div>
          <div v-if="isHops" style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)" title="Imports and importers this many steps from the file">
            <button v-for="h in hopChoices" :key="h.h" data-test="dg-hops" :data-hops="h.h" @click="h.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: h.on ? 'var(--om-card-raised)' : 'transparent', color: h.on ? 'var(--om-mint)' : 'var(--om-text-muted)' }">{{ h.label }}</button>
          </div>
          <div v-if="isCallGraph" style="display:flex;align-items:center;gap:6px;font-size:.72rem;color:var(--om-text-muted)" title="Levels of callers and callees to show">Depth
            <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
              <button v-for="c in depthChoices" :key="c.d" data-test="dg-call-depth" :data-depth="c.d" :aria-pressed="c.on ? 'true' : 'false'" @click="c.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 9px', borderRadius: '4px', cursor: 'pointer', background: c.on ? 'var(--om-card-raised)' : 'transparent', color: c.on ? 'var(--om-mint)' : 'var(--om-text-muted)' }">{{ c.d }}</button>
            </div>
          </div>
          <label v-if="isCallGraph" style="display:flex;align-items:center;gap:5px;font-size:.72rem;color:var(--om-text-muted);cursor:pointer" title="Show calls into external packages as grey leaf nodes">
            <input v-model="callExternal" type="checkbox" data-test="dg-call-external">External calls
          </label>
          <label v-if="isGit" style="display:flex;align-items:center;gap:6px;font-size:.72rem;color:var(--om-text-muted)">Commits
            <select data-test="dg-git-count" class="om-select om-select--md" :value="gitCount" :title="countTitle" @change="pickCount">
              <option v-for="n in countChoices" :key="n" :value="n">{{ n === GIT_GRAPH_MAX_COMMITS ? n + ' (max)' : n }}</option>
            </select>
          </label>
          <div style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
            <button v-for="m in vtabs" :key="m.id" data-test="dg-tab" @click="m.pick" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: m.bg, color: m.fg }">{{ m.label }}</button>
          </div>
          <OmButton
            v-if="!header.ai && aiEnabled" variant="secondary" icon="creation" data-test="dg-annotate" :disabled="!!annotateBlocked" :title="annotateBlocked || 'AI caption and notes on this diagram, in a side panel; the diagram is not changed'"
            :aria-pressed="annotateOpen ? 'true' : 'false'" @click="annotate"
          >Annotate</OmButton>
          <div style="position:relative">
            <OmButton
              variant="primary" icon="tray-arrow-down" data-test="dg-export" :disabled="!!exportBlocked" :title="exportBlocked || 'Export this diagram'"
              aria-haspopup="menu" :aria-expanded="S.exportOpen ? 'true' : 'false'" @click="toggleExport"
            >Export</OmButton>
            <div v-if="S.exportOpen && !exportBlocked" data-test="dg-export-menu" role="menu" style="position:absolute;right:0;top:calc(100% + 4px);width:270px;background:var(--om-dialog);border:1px solid var(--om-border);border-radius:6px;box-shadow:0 4px 20px rgba(0,0,0,.5);padding:4px;z-index:50">
              <div
                v-for="x in exportItems" :key="x.id" data-test="dg-export-item" :data-id="x.id" role="menuitem" :aria-disabled="x.disabled ? 'true' : 'false'"
                :title="x.reason || null" @click="runExport(x.id)" v-hover="x.disabled ? '' : 'background:var(--om-gray-700)'"
                :style="{ display: 'flex', alignItems: 'center', gap: '10px', padding: '7px 10px', borderRadius: '4px', cursor: x.disabled ? 'not-allowed' : 'pointer', fontSize: '.78rem', color: 'var(--om-text)', opacity: x.disabled ? 0.55 : 1 }"
              >
                <span :class="'mdi mdi-' + x.icon" style="color:var(--om-text-muted)"></span>
                <span style="flex:1;display:flex;flex-direction:column;gap:1px;min-width:0">
                  <span><span data-test="dg-export-label">{{ x.label }}</span> <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ x.ext }}</span></span>
                  <span v-if="x.reason" data-test="dg-export-reason" style="font-size:.64rem;color:var(--om-text-muted);white-space:normal">{{ x.reason }}</span>
                </span>
                <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)">{{ x.shortcut }}</span>
              </div>
            </div>
          </div>
        </div>

        <div v-if="truncation" data-test="dg-truncated" style="display:flex;align-items:center;gap:10px;padding:6px 16px;border-bottom:1px solid var(--om-border);background:var(--om-tone-yellow-bg);font-size:.72rem;color:var(--om-tone-yellow-fg)">
          <span class="mdi mdi-filter-variant"></span>
          <span style="flex:1">{{ truncation.text }}</span>
          <button data-test="dg-narrow" class="om-btn om-btn--secondary" style="font-size:.7rem;padding:2px 10px" @click="narrowScope">Narrow scope…</button>
        </div>

        <AiNoticeStrip
          v-if="header.ai && aiResult && !aiRunning" :result="aiResult" :badge="badge" :busy="aiBusy" :citations="selectedAiCard?.aiKind === 'question'"
          @regenerate="generateAiSelected" @sent="openSent" @cite="openCite"
        />

        <div style="flex:1;min-height:0;display:flex">
        <div @click="closeExport" style="flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background:var(--om-inset);position:relative">
          <div v-if="header.ai && (aiRun || !aiResult)" data-test="dg-ai-state" style="padding:24px;display:flex;flex-direction:column;gap:12px">
            <AiDiagramProgress v-if="aiRun" :run="aiRun" @cancel="ai.cancel()" @retry="generateAiSelected" @dismiss="ai.dismiss()" />
            <div v-if="!aiResult && !aiRunning && !(aiSelectedKey && ai.loading[aiSelectedKey])" data-test="dg-ai-empty" style="display:flex;flex-direction:column;gap:10px;max-width:520px;font-size:.78rem;color:var(--om-text-muted)">
              <span v-if="aiAvailable && !aiAvailable.available" style="display:flex;gap:5px"><span class="mdi mdi-lock-outline"></span>{{ aiAvailable.reason }}</span>
              <template v-else>
                <span>Not generated yet for this commit. The code supplies every element; the AI model groups, orders and labels them.</span>
                <div><OmButton data-test="dg-ai-generate" variant="primary" icon="creation" :disabled="aiBusy" @click="generateAiSelected">Generate</OmButton></div>
              </template>
            </div>
          </div>
          <div v-if="isSource" style="flex:1;min-height:0;overflow:auto;padding:20px;display:flex;justify-content:center">
            <pre data-test="dg-mermaid" style="margin:0;width:100%;max-width:760px;padding:16px 18px;background:var(--om-terminal);border:1px solid var(--om-border);border-radius:6px;font-family:var(--font-mono);font-size:.74rem;line-height:1.65;color:var(--om-text-value);white-space:pre;overflow:auto">{{ mermaid }}</pre>
          </div>

          <template v-else>
            <div v-if="modelLoading || laying" style="position:absolute;top:10px;left:16px;font-size:.72rem;color:var(--om-text-muted);z-index:2">{{ modelLoading ? 'Loading diagram…' : 'Laying out…' }}</div>
            <div v-if="model && model.available === false" data-test="dg-unavailable" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)"><span class="mdi mdi-lock-outline"></span> {{ model.reason }}</div>
            <div v-else-if="layoutError" style="padding:24px;font-size:.8rem;color:var(--om-danger)">Layout failed: {{ layoutError }}</div>
            <div v-else-if="model && (isBox || isGraph) && elementCount(model) === 0" data-test="dg-nothing" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)">Nothing to draw in this scope.</div>
            <div v-else-if="model && isGit && (model.commits?.length ?? 0) === 0" data-test="dg-nothing" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)">No commits in this range.</div>
            <div v-else-if="model && isSequence && !seqView" data-test="dg-nothing" style="padding:24px;font-size:.8rem;color:var(--om-text-muted)">Nothing to draw in this scope.</div>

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
                  <span style="display:flex;align-items:center;gap:4px;min-width:0"><span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.author }}</span><OmBadge v-if="r.badge" data-test="dg-commit-badge" kind="flag" :tone="r.badge.tone" :icon="r.badge.icon" :title="r.badge.tip" style="flex-shrink:0">{{ r.badge.label }}</OmBadge></span>
                  <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-blue);text-align:right">{{ r.short }}</span>
                </div>
              </div>
            </div>

            <div
              v-else-if="canvasAny" ref="viewport" data-test="dg-canvas-wrap"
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
                      :data-resolution="e.resolution || null" :data-inferred="e.inferred === undefined ? null : String(e.inferred)" @click="e.source && openEdge(e)" :style="{ cursor: e.source ? 'pointer' : 'default' }"
                    >
                      <title>{{ e.title }}</title>
                      <path
                        :d="e.d" :stroke-width="e.width" :stroke-dasharray="e.dash || null"
                        :marker-end="e.markerEnd ? 'url(#' + e.markerEnd + ')' : null"
                        :style="{ fill: 'none', stroke: e.stroke }"
                      />
                      <path v-if="e.source" :d="e.d" style="fill:none;stroke:transparent;stroke-width:10" />
                      <text
                        v-if="e.label || e.tag" :x="e.lx" :y="e.ly - 4" text-anchor="middle"
                        :style="{ fontFamily: 'var(--font-mono)', fontSize: '9px', fontWeight: e.tag ? 700 : 400, fill: e.tag ? 'var(--om-tone-yellow-fg)' : 'var(--om-text-muted)', paintOrder: 'stroke', stroke: 'var(--om-inset)', strokeWidth: 3 }"
                      >{{ e.tag ? e.tag + ' · ' + e.label : e.label }}</text>
                    </g>
                    <g
                      v-for="n in graphView.nodes" :key="n.id" data-test="dg-node" :data-id="n.id" :data-tone="n.tone" :data-kind="n.kind || null" :data-flag="n.flag || null"
                      :data-direct="n.isDirect === null ? null : String(n.isDirect)"
                      @click.stop="openNode(n.id)" :style="{ cursor: n.clickable ? 'pointer' : 'default' }"
                    >
                      <title>{{ n.title }}</title>
                      <!-- A state machine's start dot (STAPI-004). -->
                      <circle v-if="n.shape === 'dot'" data-test="dg-state-start" :cx="n.x + n.w / 2" :cy="n.y + n.h / 2" :r="Math.min(n.w, n.h) / 2" :style="{ fill: n.fill }" />
                      <template v-else>
                        <rect :x="n.x" :y="n.y" :width="n.w" :height="n.h" :rx="n.rx" :stroke-dasharray="n.dash || null" :style="{ fill: n.fill, stroke: n.stroke, strokeWidth: n.tone === 'default' ? 1 : 1.6 }" />
                        <template v-if="n.pill">
                          <!-- Route surface (STAPI-008): method pill, path, tag + handler · module, and the "flow" action. -->
                          <g data-test="dg-route-pill" :data-method="n.pill.text" :data-tone="n.pill.tone">
                            <rect :x="n.x + 8" :y="n.y + 5" :width="n.pill.w" height="13" rx="6.5" :style="{ fill: n.pill.bg }" />
                            <text :x="n.x + 8 + n.pill.w / 2" :y="n.y + 15" text-anchor="middle" :style="{ fontFamily: 'var(--font-mono)', fontSize: '8px', fontWeight: 700, fill: n.pill.fg }">{{ n.pill.text }}</text>
                          </g>
                          <text data-test="dg-node-label" :x="n.x + 14 + n.pill.w" :y="n.y + 15" style="font-family:var(--font-mono);font-size:11px;fill:var(--om-text-strong)">{{ n.label }}</text>
                          <text :x="n.x + 8" :y="n.y + 29" style="font-family:var(--font-mono);font-size:9px;fill:var(--om-text-muted)">
                            <tspan v-if="n.tag" data-test="dg-route-tag" :data-doc="n.tag.doc" :style="{ fontWeight: 700, fill: n.tag.fg }">{{ n.tag.text }} </tspan><tspan v-if="n.sub">{{ n.sub }}</tspan>
                          </text>
                          <g v-if="n.flow" data-test="dg-route-flow" role="button" aria-label="Open the request flow" @click.stop="openFlow(n.id)" style="cursor:pointer">
                            <title>Open the request flow of this route</title>
                            <rect :x="n.x + n.w - 36" :y="n.y + 20" width="32" height="13" rx="3" style="fill:transparent" />
                            <text :x="n.x + n.w - 6" :y="n.y + 29" text-anchor="end" style="font-family:var(--font-mono);font-size:9px;font-weight:600;fill:var(--om-blue)">flow ›</text>
                          </g>
                        </template>
                        <template v-else>
                          <text data-test="dg-node-label" :x="n.x + n.w / 2" :y="n.y + (n.sub || n.badges.length ? 15 : 22)" text-anchor="middle" style="font-family:var(--font-mono);font-size:11px;fill:var(--om-text-strong)">{{ n.label }}</text>
                          <text v-if="n.sub || n.badges.length" :x="n.x + n.w / 2" :y="n.y + 29" text-anchor="middle" style="font-family:var(--font-mono);font-size:9px;fill:var(--om-text-muted)">
                            <tspan v-for="b in n.badges" :key="b.text" data-test="dg-node-badge" :style="{ fontWeight: 700, fill: b.tone === 'red' ? 'var(--om-danger)' : 'var(--om-tone-yellow-fg)' }">{{ b.text }} </tspan><tspan v-if="n.sub">{{ n.sub }}</tspan>
                          </text>
                        </template>
                      </template>
                    </g>
                  </template>
                  <template v-if="seqView">
                    <line v-for="l in seqView.lifelines" :key="'life:' + l.id" :x1="l.x" :x2="l.x" :y1="l.y1" :y2="l.y2" :stroke-dasharray="l.dash" style="stroke:var(--om-gray-500);stroke-width:1" />
                    <g v-for="b in seqView.blocks" :key="'block:' + b.id" data-test="dg-seq-block" :data-kind="b.kind">
                      <title>{{ b.title }}</title>
                      <rect :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="4" stroke-dasharray="3 3" style="fill:none;stroke:var(--om-tone-yellow-fg);stroke-width:1" />
                      <text :x="b.x + 6" :y="b.y + 12" style="font-family:var(--font-mono);font-size:9px;font-weight:700;fill:var(--om-tone-yellow-fg)">{{ b.kind }} {{ b.label }}</text>
                    </g>
                    <g
                      v-for="p in seqView.participants" :key="'p:' + p.id" data-test="dg-seq-participant" :data-kind="p.kind"
                      @click.stop="openSource(p.source)" :style="{ cursor: p.source ? 'pointer' : 'default' }"
                    >
                      <title>{{ p.title }}</title>
                      <rect :x="p.x" :y="p.y" :width="p.w" :height="p.h" rx="6" :stroke-dasharray="p.kind === 'external' ? '4 3' : null" style="fill:var(--om-card-raised);stroke:var(--om-border)" />
                      <text :x="p.cx" :y="p.y + p.h / 2 + 4" text-anchor="middle" :style="{ fontFamily: 'var(--font-mono)', fontSize: '11px', fontWeight: 600, fill: p.kind === 'external' ? 'var(--om-text-muted)' : 'var(--om-text-strong)' }">{{ p.label }}</text>
                    </g>
                    <g
                      v-for="m in seqView.messages" :key="'m:' + m.id" data-test="dg-seq-message" :data-id="m.id" :data-kind="m.kind" :data-self="String(m.self)"
                      @click.stop="openSource(m.source)" :style="{ cursor: m.source ? 'pointer' : 'default' }"
                    >
                      <title>{{ m.title }}</title>
                      <path :d="m.d" :stroke-dasharray="m.dash || null" :marker-end="'url(#' + (m.kind === 'return' ? 'dg-m-arrow' : 'dg-m-arrow-solid') + ')'" style="fill:none;stroke:var(--om-gray-300);stroke-width:1.3" />
                      <path :d="m.d" style="fill:none;stroke:transparent;stroke-width:10" />
                      <text
                        :x="m.lx" :y="m.ly" :text-anchor="m.anchor"
                        :style="{ fontFamily: 'var(--font-mono)', fontSize: '11px', fill: m.kind === 'return' ? 'var(--om-text-muted)' : 'var(--om-text-value)', paintOrder: 'stroke', stroke: 'var(--om-inset)', strokeWidth: 3 }"
                      ><tspan v-if="m.number !== null" style="font-weight:700;fill:var(--om-blue)">{{ m.number }}. </tspan>{{ m.label }}</text>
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
              <div v-if="isCallGraph && graphView" data-test="dg-call-legend" style="position:absolute;left:12px;bottom:12px;display:flex;align-items:center;gap:12px;padding:5px 10px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border);font-size:.66rem;color:var(--om-text-muted)" @mousedown.stop>
                <span v-for="l in callLegend" :key="l.style" data-test="dg-call-legend-item" :data-style="l.style" style="display:flex;align-items:center;gap:5px">
                  <svg width="26" height="8" aria-hidden="true"><line x1="1" y1="4" x2="25" y2="4" :stroke-dasharray="l.dash || null" style="stroke:var(--om-gray-300);stroke-width:1.5" /></svg>{{ l.label }}
                </span>
                <span v-if="callExternal" data-test="dg-call-legend-item" data-style="external" style="display:flex;align-items:center;gap:5px">
                  <svg width="14" height="10" aria-hidden="true"><rect x="1" y="1" width="12" height="8" rx="2" stroke-dasharray="3 2" style="fill:var(--om-inset);stroke:var(--om-gray-500)" /></svg>External package
                </span>
              </div>
              <div v-if="isTestMap && graphView" data-test="dg-test-legend" style="position:absolute;left:12px;bottom:12px;max-width:calc(100% - 200px);display:flex;flex-direction:column;gap:5px;padding:6px 10px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border);font-size:.66rem;color:var(--om-text-muted)" @mousedown.stop>
                <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
                  <span v-for="l in testLegend" :key="l.status" data-test="dg-test-legend-item" :data-status="l.status" style="display:flex;align-items:center;gap:5px">
                    <span data-test="dg-test-swatch" :style="{ width: '12px', height: '9px', borderRadius: '2px', background: l.swatch.fill, border: '1px solid ' + l.swatch.stroke }"></span>{{ l.label }}
                  </span>
                </div>
                <span data-test="dg-test-note" style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-information-outline"></span>{{ testNote }}</span>
              </div>
              <div v-if="isRouteSurface && graphView" data-test="dg-route-legend" style="position:absolute;left:12px;bottom:12px;max-width:calc(100% - 200px);display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:5px 10px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border);font-size:.66rem;color:var(--om-text-muted)" @mousedown.stop>
                <span v-for="l in routeLegend" :key="l.doc" data-test="dg-route-legend-item" :data-doc="l.doc" style="display:flex;align-items:center;gap:5px">
                  <span :style="{ fontFamily: 'var(--font-mono)', fontSize: '.6rem', fontWeight: 700, color: l.fg }">{{ l.text }}</span>{{ l.label }}
                </span>
                <span style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-cursor-default-click-outline"></span>{{ routeHint }}</span>
              </div>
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
            <span v-for="(f, i) in footer" :key="i" data-test="dg-footer-note" style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-information-outline"></span><MetricTip metric="diagram_completeness">{{ f }}</MetricTip></span>
          </div>
        </div>
        <AnnotatePanel
          v-if="annotateOpen && annotateKey && !header.ai" :model="model" :result="annotation" :run="annotateRun" :loading="annotateLoading" :badge="badge" :busy="aiBusy"
          @close="annotateOpen = false" @generate="generateAnnotation" @cancel="ai.cancel()" @sent="openSent" @dismiss="ai.dismiss()"
        />
        </div>
      </template>
    </div>

    <GenerateDiagramDialog v-if="genOpen" :list="list" :initial="genInitial" :current-file="S.fsel || null" @close="closeGenerate" @generate="generate" @generate-ai="generateAi" />
  </div>
</template>
