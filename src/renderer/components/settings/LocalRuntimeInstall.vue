<script setup>
// "Install local AI runtime" (epic 44 §3.3, NPX-006). npx installs don't ship
// node-llama-cpp (the built-in model and on-device embeddings); this panel
// shows when it is missing and installs it on the user's click through the
// localRuntime data seam (NPX-005): npm's lines stream in, Cancel stops it,
// and each typed error (npm not found, network, install failed) has its own
// message and next step. On success it emits `installed`, so the caller
// refreshes its provider status and the model download step follows.
// With a bundled runtime (source builds), or before the status is known, it
// renders nothing.
// Used by Settings → Local · Embedded, Settings → Semantic search and Ask.
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  fetchLocalRuntimeStatus, installLocalRuntime, cancelLocalRuntimeInstall, onLocalRuntimeInstallEvent,
} from '../../data/insightData.js';
import {
  RUNTIME_NOT_INSTALLED_TITLE, RUNTIME_INSTALLING_TITLE, RUNTIME_INSTALLED_TITLE, RUNTIME_SCOPE_LINE,
  RUNTIME_CANCELLED_TEXT, INSTALL_RUNTIME_LABEL, runtimeSizeLabel, platformFromNavigator, installErrorView, appendLine,
} from '../../lib/localRuntimeModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** { os, arch } for the size; defaults to the renderer's navigator. */
  platform: { type: Object, default: null },
});
const emit = defineEmits(['installed']);

/**
 * 'unknown' | 'present' (bundled or installed before this panel opened: hidden) |
 * 'missing' | 'installing' | 'cancelled' | 'failed' | 'installed' (this panel installed it).
 */
const phase = ref('unknown');
const lines = ref([]);
const error = ref(null);
const cancelling = ref(false);

function succeeded() {
  phase.value = 'installed';
  lines.value = [];
  error.value = null;
  emit('installed');
}

function failed(event) {
  phase.value = 'failed';
  error.value = installErrorView(event);
}

const unsubscribe = onLocalRuntimeInstallEvent((event) => {
  if (!event || phase.value !== 'installing') return;
  if (event.type === 'line') lines.value = appendLine(lines.value, event.line);
  else if (event.type === 'done') succeeded();
  else if (event.type === 'cancelled') phase.value = 'cancelled';
  else if (event.type === 'error') failed(event);
  if (event.type !== 'line') cancelling.value = false;
});
onBeforeUnmount(() => unsubscribe());

async function install() {
  if (phase.value === 'installing') return;
  phase.value = 'installing';
  lines.value = [];
  error.value = null;
  const res = await installLocalRuntime();
  if (!res?.ok) {
    failed({ code: res?.code, message: res?.message });
    return;
  }
  // Already there (another window finished it): nothing to stream.
  if (res.started === false && res.runtime && res.runtime.status !== 'missing') succeeded();
}

async function cancel() {
  if (cancelling.value) return;
  cancelling.value = true;
  const running = await cancelLocalRuntimeInstall();
  if (!running && phase.value === 'installing') {
    cancelling.value = false;
    phase.value = 'cancelled';
  }
}

fetchLocalRuntimeStatus().then((status) => {
  if (!status || typeof status.status !== 'string') return;
  if (status.status !== 'missing') {
    phase.value = 'present';
    return;
  }
  if (status.installing === true) install(); // join the running install's stream
  else phase.value = 'missing';
});

const visible = computed(() => !['unknown', 'present'].includes(phase.value));
const offerInstall = computed(() => ['missing', 'cancelled', 'failed'].includes(phase.value));
const title = computed(() => {
  if (phase.value === 'installing') return RUNTIME_INSTALLING_TITLE;
  if (phase.value === 'installed') return RUNTIME_INSTALLED_TITLE;
  return RUNTIME_NOT_INSTALLED_TITLE;
});
const size = computed(() => runtimeSizeLabel(props.platform ?? platformFromNavigator()));
</script>

<template>
  <div v-if="visible" data-local-runtime :data-runtime-state="phase" style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:6px;background:var(--om-card-raised);border:1px solid var(--om-border)">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span :class="'mdi ' + (phase === 'installed' ? 'mdi-check-circle-outline' : 'mdi-package-down')" :style="{ fontSize: '1rem', color: phase === 'installed' ? 'var(--om-success)' : 'var(--om-text-muted)' }"></span>
      <div style="flex:1;min-width:200px;display:flex;flex-direction:column;gap:3px">
        <span data-local-runtime-title style="font-size:.84rem;font-weight:500;color:var(--om-text-strong)">{{ title }}</span>
        <template v-if="phase !== 'installed'">
          <span data-local-runtime-size style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ size }} · node-llama-cpp</span>
          <span data-local-runtime-scope style="font-size:.7rem;line-height:1.45;color:var(--om-text-muted)">{{ RUNTIME_SCOPE_LINE }}</span>
        </template>
        <span v-else style="font-size:.7rem;color:var(--om-text-muted)">Download a model next to use it.</span>
      </div>
      <OmButton v-if="offerInstall" data-local-runtime-action="install" variant="primary" icon="download" @click="install">{{ INSTALL_RUNTIME_LABEL }}</OmButton>
      <OmButton v-if="phase === 'installing'" data-local-runtime-action="cancel" variant="secondary" icon="close" :disabled="cancelling" @click="cancel">Cancel</OmButton>
    </div>
    <div v-if="phase === 'installing'" data-local-runtime-log role="log" aria-live="polite" style="display:flex;flex-direction:column;gap:1px;max-height:9em;overflow:hidden;padding:6px 8px;border-radius:4px;background:var(--om-inset);font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)">
      <span v-if="!lines.length">Starting npm…</span>
      <span v-for="(l, i) in lines" :key="i" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ l }}</span>
    </div>
    <div v-if="phase === 'cancelled'" data-local-runtime-cancelled style="font-size:.72rem;color:var(--om-text-muted)">{{ RUNTIME_CANCELLED_TEXT }}</div>
    <div v-if="phase === 'failed' && error" data-local-runtime-error :data-error-code="error.code" role="alert" style="display:flex;flex-direction:column;gap:4px;font-size:.72rem;line-height:1.45">
      <span style="display:flex;gap:6px;color:var(--om-danger)"><span class="mdi mdi-alert-circle-outline"></span><span>{{ error.title }}</span></span>
      <span data-local-runtime-next style="color:var(--om-text-value)">{{ error.next }}</span>
      <pre v-if="error.tail" style="margin:0;max-height:9em;overflow:auto;padding:6px 8px;border-radius:4px;background:var(--om-inset);font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);white-space:pre-wrap">{{ error.tail }}</pre>
    </div>
  </div>
</template>
