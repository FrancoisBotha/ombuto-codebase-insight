<script setup>
// Architecture → C4 · Containers on real AI data (epic 18 AIDIAG-007, FR-123,
// FR-127, NFR-036). The latest stored C4 result for the open commit comes from
// diagrams:getAi; Generate / Regenerate run diagrams:generateAi and show the
// graph steps (building skeleton, retrieving, checking, generating,
// validating) with Cancel, like Ask's thinking steps. The canvas follows the
// handoff (people round, systems blue-bordered, external systems dashed grey,
// databases raised cards, a dashed system boundary, labelled relationships),
// and the inspector lists the selected node's relationships. Without an AI
// provider an empty state points to Settings → LLM Provider. The indigo
// notice strip names the model and adds "N items dropped by validation" and
// "out of date". Every model-written string is rendered as text, never HTML.
// The view model is lib/c4ContainersModel.js.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { cancelAiDiagram, fetchAiDiagram, generateAiDiagram, onAiDiagramEvent } from '@/data/insightData.js';
import {
  C4_NODE_H, C4_NODE_W, aiDiagramStepLabel, buildC4View, c4Notice, c4NodeStyle, c4Relationships, defaultC4Selection,
} from '../../lib/c4ContainersModel.js';
import OmButton from '../ds/OmButton.vue';

const store = useInsightStore();
const S = store.state;

const answer = ref(null);
const loading = ref(true);
const noProvider = ref(false);
const run = ref(null); // { requestId, steps: [{ step, state }] }
const message = ref(null); // { kind: 'cancelled'|'error', text }
const viewport = ref(null);
let alive = true;
let off = () => {};

async function load() {
  const a = await fetchAiDiagram('c4', null, null);
  if (!alive) return;
  answer.value = a?.ok ? a : null;
  noProvider.value = !!(a?.ok && a.available === false && a.code === 'no_provider');
  if (a && !a.ok) message.value = { kind: 'error', text: a.message || 'The C4 result could not be read.' };
  loading.value = false;
}

function onEvent(event) {
  const r = run.value;
  if (!r || !event || (r.requestId !== null && event.requestId !== r.requestId)) return;
  if (event.type === 'node') {
    const last = r.steps[r.steps.length - 1];
    if (last?.step === event.step) return;
    for (const s of r.steps) s.state = 'done';
    r.steps.push({ step: event.step, state: 'active' });
    return;
  }
  if (event.type === 'done') {
    run.value = null;
    load();
  } else if (event.type === 'cancelled') {
    run.value = null;
    message.value = { kind: 'cancelled', text: 'Generation cancelled. Nothing was saved.' };
  } else if (event.type === 'error') {
    run.value = null;
    message.value = { kind: 'error', text: event.error?.message || 'The diagram could not be generated.' };
  } else if (event.type === 'unavailable') {
    run.value = null;
    if (event.code === 'no_provider') noProvider.value = true;
    else message.value = { kind: 'error', text: event.reason || 'A C4 view is not available for this repository.' };
  }
}

async function generate() {
  if (run.value) return;
  message.value = null;
  run.value = { requestId: null, steps: [] };
  const res = await generateAiDiagram('c4', null, null);
  if (!alive) return;
  if (!res?.ok) {
    run.value = null;
    if (res?.code === 'no_provider') noProvider.value = true;
    else message.value = { kind: 'error', text: res?.message || 'The diagram could not be generated.' };
    return;
  }
  if (run.value) run.value.requestId = res.requestId;
}

async function cancel() {
  const id = run.value?.requestId;
  if (id) await cancelAiDiagram(id);
}

const toSettings = () => store.go('settings');

onMounted(() => {
  off = onAiDiagramEvent(onEvent);
  load();
});
onBeforeUnmount(() => {
  alive = false;
  off();
  const id = run.value?.requestId;
  if (id) cancelAiDiagram(id);
});

// --- view model -------------------------------------------------------------------

const result = computed(() => answer.value?.result ?? null);
const view = computed(() => buildC4View(result.value));
const notice = computed(() => c4Notice(result.value));
const state = computed(() => {
  if (loading.value) return 'loading';
  if (run.value) return 'generating';
  if (view.value) return 'loaded';
  if (noProvider.value) return 'no-provider';
  return 'none';
});
const sel = computed(() => (view.value?.nodes.some((n) => n.id === S.c4sel) ? S.c4sel : defaultC4Selection(view.value)));
const selected = computed(() => view.value?.nodes.find((n) => n.id === sel.value) ?? null);
const rels = computed(() => c4Relationships(view.value, sel.value));
const nodes = computed(() => (view.value?.nodes ?? []).map((n) => ({
  ...n,
  style: {
    ...c4NodeStyle(n.kind, n.id === sel.value),
    position: 'absolute', left: n.x + 'px', top: n.y + 'px', transform: 'translate(-50%,-50%)',
    width: C4_NODE_W + 'px', minHeight: C4_NODE_H + 'px', boxSizing: 'border-box', padding: '8px 12px',
    borderWidth: '1.5px', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'center',
    justifyContent: 'center', textAlign: 'center', gap: '2px',
  },
})));
const pick = (id) => store.setState({ c4sel: id });

const ZOOM_MIN = 0.4;
const ZOOM_MAX = 1.6;
const setZoom = (z) => store.setState({ zoom: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, +z.toFixed(3))) });
const zin = () => setZoom(S.zoom * 1.2);
const zout = () => setZoom(S.zoom / 1.2);
function fit() {
  const v = view.value;
  if (!v) return;
  const w = viewport.value?.clientWidth || 1000;
  const h = viewport.value?.clientHeight || 620;
  setZoom(Math.min(1, (w - 40) / v.width, (h - 40) / v.height));
}
const canvasStyle = computed(() => ({
  position: 'absolute', left: '50%', top: '50%', width: (view.value?.width ?? 0) + 'px', height: (view.value?.height ?? 0) + 'px',
  transform: `translate(-50%,-50%) scale(${S.zoom})`, transition: 'transform .2s ease',
}));
const svgStyle = { position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' };
const actionStyle = 'display:flex;align-items:center;gap:6px;padding:6px 12px;border-radius:6px;border:1px solid var(--ai-line);background:transparent;color:var(--ai);font-family:inherit;font-size:.74rem;font-weight:500;cursor:pointer';
</script>

<template>
  <div data-c4 :data-c4-state="state" style="flex:1;min-height:0;display:flex;flex-direction:column">
    <div v-if="notice && state !== 'generating'" data-c4-notice style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 16px;font-size:.7rem;color:var(--ai);background:var(--ai-bg);border-bottom:1px dashed var(--ai-line)">
      <span class="mdi mdi-creation"></span><span>{{ notice.text }}</span>
      <span v-if="notice.dropped" data-c4-dropped style="font-weight:600">· {{ notice.dropped }}</span>
      <span v-if="notice.outOfDate" data-c4-out-of-date title="The code changed since this view was generated. Regenerate to match the current commit." style="display:flex;align-items:center;gap:4px;font-weight:600;color:var(--om-warning, var(--ai))"><span class="mdi mdi-update"></span>· out of date</span>
    </div>
    <div style="flex:1;min-height:0;display:flex">
      <div ref="viewport" style="flex:1;min-width:0;position:relative;overflow:hidden;background:var(--om-inset)">
        <div v-if="state === 'loaded'" style="position:absolute;right:12px;top:12px;z-index:5;display:flex;align-items:center;gap:2px;background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:2px">
          <button class="om-ghost-icon" @click="zout" title="Zoom out  −" style="color:var(--om-text-muted)"><span class="mdi mdi-minus"></span></button>
          <span style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);width:38px;text-align:center">{{ Math.round(S.zoom * 100) }}%</span>
          <button class="om-ghost-icon" @click="zin" title="Zoom in  +" style="color:var(--om-text-muted)"><span class="mdi mdi-plus"></span></button>
          <button class="om-ghost-icon" @click="fit" title="Fit  ⌘0" style="color:var(--om-text-muted)"><span class="mdi mdi-fit-to-screen-outline"></span></button>
        </div>

        <div v-if="state !== 'loaded'" style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:0 40px">
          <template v-if="state === 'loading'">
            <span style="font-size:.9rem;font-weight:500;color:var(--om-text-strong)">Loading C4 view…</span>
          </template>
          <template v-else-if="state === 'no-provider'">
            <span class="mdi mdi-creation" style="font-size:1.6rem;color:var(--ai)"></span>
            <span style="font-size:.9rem;font-weight:500;color:var(--om-text-strong)">No AI provider is set up</span>
            <span style="font-size:.74rem;color:var(--om-text-muted);max-width:440px">The C4 view groups your modules, infrastructure and external systems into containers with AI. Set up a provider in Settings → LLM Provider to generate it.</span>
            <OmButton data-c4-settings variant="secondary" icon="cog-outline" @click="toSettings">Open Settings → LLM Provider</OmButton>
          </template>
          <template v-else-if="state === 'generating'">
            <span style="font-size:.9rem;font-weight:500;color:var(--om-text-strong)">Generating the C4 view…</span>
            <div data-c4-steps style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;min-width:240px">
              <div v-for="(s, i) in run.steps" :key="i" data-c4-step :data-step="s.step" :data-state="s.state" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.state === 'done' ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ aiDiagramStepLabel(s.step) }}</div>
              <div v-if="!run.steps.length" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
            </div>
            <OmButton data-c4-cancel variant="secondary" icon="stop" :disabled="!run.requestId" @click="cancel">Cancel</OmButton>
          </template>
          <template v-else>
            <span class="mdi mdi-creation" style="font-size:1.6rem;color:var(--ai)"></span>
            <span style="font-size:.9rem;font-weight:500;color:var(--om-text-strong)">No C4 view for this commit yet</span>
            <span style="font-size:.74rem;color:var(--om-text-muted);max-width:440px">AI groups the modules, infrastructure and known external systems traced from the code into containers. Nothing that isn't in the code is added.</span>
            <button data-c4-generate :style="actionStyle" @click="generate"><span class="mdi mdi-creation"></span>Generate C4 view</button>
          </template>
          <div v-if="message && state !== 'generating'" data-c4-error :data-kind="message.kind" role="alert" style="font-size:.72rem;color:var(--om-text-muted);max-width:440px;overflow-wrap:anywhere">{{ message.text }}</div>
        </div>

        <div v-if="state === 'loaded'" :style="canvasStyle">
          <div data-c4-boundary :style="{ position: 'absolute', left: view.boundary.x + 'px', top: view.boundary.y + 'px', width: view.boundary.w + 'px', height: view.boundary.h + 'px', border: '1.5px dashed var(--om-blue)', borderRadius: '12px' }">
            <span style="position:absolute;left:12px;bottom:8px;font-size:.7rem;color:var(--om-blue)">{{ view.title }} · System boundary</span>
          </div>
          <svg :width="view.width" :height="view.height" :style="svgStyle">
            <defs>
              <marker id="c4a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" style="fill:var(--om-gray-300)" /></marker>
            </defs>
            <g v-for="e in view.edges" :key="e.key" data-c4-edge :data-from="e.from" :data-to="e.to">
              <line :x1="e.x1" :y1="e.y1" :x2="e.x2" :y2="e.y2" marker-end="url(#c4a)" style="stroke:var(--om-gray-400);stroke-width:1.2" />
              <text v-if="e.label" :x="e.tx" :y="e.ty" text-anchor="middle" style="fill:var(--om-text-muted);font-size:11px;font-family:Roboto, sans-serif">{{ e.label }}</text>
            </g>
          </svg>
          <div v-for="n in nodes" :key="n.id" :data-c4-node="n.id" :data-kind="n.kind" :title="n.title" @click="pick(n.id)" :style="n.style">
            <span style="font-size:.82rem;font-weight:600;color:var(--om-text-strong);overflow-wrap:anywhere">{{ n.title }}</span>
            <span style="font-size:.6rem;color:var(--om-text-label)">[{{ n.sub }}]</span>
            <span v-if="n.desc" style="font-size:.64rem;color:var(--om-text-muted);overflow-wrap:anywhere">{{ n.desc }}</span>
          </div>
        </div>
      </div>

      <div data-c4-inspector style="width:320px;flex-shrink:0;border-left:1px solid var(--om-border);background:var(--om-surface);overflow:auto">
        <template v-if="state === 'loaded' && selected">
          <div style="padding:14px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:4px">
            <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong);overflow-wrap:anywhere">{{ selected.title }}</span>
            <span style="font-size:.7rem;color:var(--om-text-muted)">{{ selected.sub }}</span>
            <span v-if="selected.desc" style="font-size:.74rem;color:var(--om-text-value);line-height:1.45;overflow-wrap:anywhere">{{ selected.desc }}</span>
          </div>
          <div style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Relationships</span>
            <div v-for="(r, i) in rels" :key="i" data-c4-rel style="display:flex;gap:8px;font-size:.74rem;align-items:baseline"><span style="font-family:var(--font-mono);color:var(--om-teal)">{{ r.dir }}</span><span style="color:var(--om-text-strong);font-weight:500">{{ r.other }}</span><span style="color:var(--om-text-muted)">{{ r.label }}</span></div>
            <span v-if="!rels.length" style="font-size:.7rem;color:var(--om-text-muted)">None</span>
          </div>
          <div v-if="selected.members && selected.members.length" style="padding:12px 16px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Contains</span>
            <div style="display:flex;flex-wrap:wrap;gap:5px">
              <span v-for="m in selected.members" :key="m" data-c4-member style="font-family:var(--font-mono);font-size:.68rem;padding:2px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ m }}</span>
            </div>
          </div>
          <div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px;font-size:.72rem;color:var(--om-text-muted);line-height:1.5">
            <div style="display:flex;gap:6px"><span class="mdi mdi-function-variant"></span><span>Modules, infrastructure files and package imports traced from code.</span></div>
            <div style="display:flex;gap:6px;color:var(--ai)"><span class="mdi mdi-creation"></span><span>Grouping, names and descriptions are AI-written.</span></div>
            <span data-c4-meta :title="notice.meta" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);overflow-wrap:anywhere">{{ notice.meta }}</span>
            <div v-if="message" data-c4-error :data-kind="message.kind" role="alert" style="overflow-wrap:anywhere">{{ message.text }}</div>
            <button v-if="!noProvider" data-c4-regenerate :style="actionStyle + ';align-self:flex-start'" title="Replace this view with a new AI result" @click="generate"><span class="mdi mdi-refresh"></span>Regenerate</button>
            <button v-else data-c4-settings :style="actionStyle + ';align-self:flex-start'" @click="toSettings"><span class="mdi mdi-cog-outline"></span>Set up an AI provider in Settings → LLM Provider</button>
          </div>
        </template>
        <div v-else style="padding:14px 16px;font-size:.76rem;color:var(--om-text-muted)">{{ state === 'loading' ? 'Loading…' : 'No container selected' }}</div>
      </div>
    </div>
  </div>
</template>
