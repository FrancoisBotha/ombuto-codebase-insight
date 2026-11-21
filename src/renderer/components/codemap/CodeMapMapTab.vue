<script setup>
// The Code Map Map tab (epic 26 §3 "Map tab (sandboxed)", FR-165, NFR-049).
// - The model's HTML runs in an iframe sandboxed with allow-scripts only (no
//   allow-same-origin, top navigation, popups or forms), loaded from main's
//   codemap-frame scheme: CSP meta + window.CODEMAP + the model's HTML
//   (src/shared/codemap/frameDocument.js). Main cancels every other request
//   from the frame at the session level (src/main/shell/codemapFrame.js).
// - The only message acted on is {type: 'openFile', path, line?} from this
//   frame's own window, with a file of the analysed tree (lib/codemapFrame.js).
// - Missing, oversized or failing HTML: a message pointing to the other tabs.
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { acceptFrameMessage, mapFrameState, MAP_LOAD_FAILED, CODEMAP_FRAME_SANDBOX } from '../../lib/codemapFrame.js';

const props = defineProps({ row: { type: Object, default: null } });
const sets = inject('codemapPaths', null);
const open = inject('codemapOpen', () => {});

const frame = ref(null);
const failed = ref(false);
const state = computed(() => mapFrameState(props.row));

// A frame that does not finish loading in time counts as failed (Chromium fires
// no error event on iframes; a missing map answers main's 404 message page).
const LOAD_TIMEOUT_MS = 20_000;
let timer = null;
function armTimer() {
  clearTimeout(timer);
  timer = state.value.kind === 'frame' ? setTimeout(() => (failed.value = true), LOAD_TIMEOUT_MS) : null;
}
const loaded = () => {
  clearTimeout(timer);
  timer = null;
};
watch(() => state.value.kind === 'frame' ? state.value.url : null, () => {
  failed.value = false;
  armTimer();
});

function onMessage(e) {
  const el = frame.value;
  const win = el?.contentWindow ?? null;
  if (!win || e.source !== win) return;
  const m = acceptFrameMessage(e.data, sets?.value?.files ?? null);
  if (m) open({ kind: 'file', path: m.path, line: m.line });
}
onMounted(() => {
  window.addEventListener('message', onMessage);
  armTimer();
});
onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage);
  clearTimeout(timer);
});
</script>

<template>
  <div data-cm-map style="display:flex;flex-direction:column;gap:8px">
    <iframe v-if="state.kind === 'frame' && !failed" ref="frame" data-cm-frame title="Code map" :sandbox="CODEMAP_FRAME_SANDBOX" :src="state.url" referrerpolicy="no-referrer" allow=""
      @load="loaded"
      style="width:100%;height:calc(100vh - 230px);min-height:420px;border:1px solid var(--om-border);border-radius:6px;background:var(--om-surface)"></iframe>
    <div v-else data-cm-map-message style="display:flex;gap:10px;align-items:flex-start;padding:14px;border-radius:8px;border:1px dashed var(--om-border);color:var(--om-text-muted)">
      <span class="mdi mdi-graph-outline" aria-hidden="true" style="font-size:1.1rem"></span>
      <span style="white-space:pre-wrap;word-break:break-word">{{ failed ? MAP_LOAD_FAILED : state.message }}</span>
    </div>
  </div>
</template>
