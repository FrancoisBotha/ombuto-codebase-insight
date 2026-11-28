<script setup>
// Settings → LLM Provider → Local · Embedded (epic 10 FR-061, FR-099; ASK-008).
// Lists the bundled registry's models with size, licence and the RAM
// recommendation, and downloads (progress / Cancel), selects and deletes them
// through the models data seam. Shows the runtime backend in use and the
// "Use CPU only" switch. Real data: no Prototype banner.
// NPX-006: when the local AI runtime (node-llama-cpp) is missing, the
// "Install local AI runtime" panel sits above the models; a successful
// install refreshes the runtime status and the models.
import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import {
  fetchModels, downloadModel, cancelModelDownload, deleteModel, selectModel, onModelDownloadEvent,
  fetchProviderSettings, saveProviderSettings, fetchRuntimeStatus,
} from '../../data/insightData.js';
import { formatModelSize, recommendationLabel, backendLabel, downloadErrorText, progressPercent } from '../../lib/localAiModel.js';
import OmButton from '../ds/OmButton.vue';
import OmBadge from '../ds/OmBadge.vue';
import LocalRuntimeInstall from './LocalRuntimeInstall.vue';

const props = defineProps({
  /** Embedded is the active provider. */
  isActive: { type: Boolean, default: false },
});
const emit = defineEmits(['activated']);

const list = ref(null);
const loaded = ref(false);
/** modelId → { receivedBytes, totalBytes } for downloads this pane is following. */
const progress = reactive({});
/** modelId → readable error line. */
const errors = reactive({});
const busy = reactive({});
const runtime = ref(null);
const cpuOnly = ref(false);
const cpuOnlySaving = ref(false);
const activating = ref(false);
const activateError = ref('');

async function refresh() {
  list.value = await fetchModels();
  loaded.value = true;
  for (const m of list.value?.models ?? []) {
    if (m.state !== 'downloading') delete progress[m.id];
  }
}

refresh();
const refreshRuntime = () => fetchRuntimeStatus().then((status) => { runtime.value = status; });
refreshRuntime();

/** NPX-006: the local AI runtime was installed; the model download step follows. */
async function onRuntimeInstalled() {
  await Promise.all([refresh(), refreshRuntime()]);
}
fetchProviderSettings().then((settings) => {
  if (settings) cpuOnly.value = settings.cpuOnly === true;
});

const unsubscribe = onModelDownloadEvent((event) => {
  const id = event?.modelId;
  if (!id) return;
  if (event.type === 'progress') {
    progress[id] = { receivedBytes: event.receivedBytes ?? 0, totalBytes: event.totalBytes ?? 0 };
    delete errors[id];
    return;
  }
  delete progress[id];
  if (event.type === 'error') errors[id] = downloadErrorText(event);
  refresh();
});
onBeforeUnmount(() => unsubscribe());

async function download(m) {
  delete errors[m.id];
  progress[m.id] = { receivedBytes: m.downloadedBytes ?? 0, totalBytes: m.sizeBytes ?? 0 };
  const res = await downloadModel(m.id);
  if (!res?.ok) {
    delete progress[m.id];
    errors[m.id] = downloadErrorText(res ?? {});
  }
}

async function cancel(m) {
  await cancelModelDownload(m.id);
  delete progress[m.id];
  await refresh();
}

async function runAction(m, call, failText) {
  if (busy[m.id]) return;
  busy[m.id] = true;
  delete errors[m.id];
  try {
    const res = await call(m.id);
    if (!res?.ok) errors[m.id] = res?.message || failText;
    await refresh();
  } finally {
    delete busy[m.id];
  }
}

const use = (m) => runAction(m, selectModel, `Could not select ${m.name}.`);
const remove = (m) => runAction(m, deleteModel, `Could not delete ${m.name}.`);

async function toggleCpuOnly() {
  if (cpuOnlySaving.value) return;
  cpuOnlySaving.value = true;
  try {
    const res = await saveProviderSettings({ cpuOnly: !cpuOnly.value });
    if (res?.ok) cpuOnly.value = res.settings?.cpuOnly === true;
  } finally {
    cpuOnlySaving.value = false;
  }
}

async function activate() {
  if (activating.value) return;
  activating.value = true;
  activateError.value = '';
  try {
    const res = await saveProviderSettings({ activeProvider: 'embedded' });
    if (res?.ok) emit('activated', res.settings);
    else activateError.value = res?.message || 'Could not make Embedded the active provider.';
  } finally {
    activating.value = false;
  }
}

const rows = computed(() => (list.value?.models ?? []).map((m) => {
  const p = progress[m.id];
  const downloading = !!p || m.state === 'downloading';
  const received = p ? p.receivedBytes : m.downloadedBytes ?? 0;
  const total = p?.totalBytes || m.sizeBytes || 0;
  const ready = !downloading && m.state === 'ready';
  return {
    id: m.id,
    name: m.name,
    size: formatModelSize(m.sizeBytes),
    licence: m.licence || '—',
    isDefault: m.default === true,
    recommended: m.recommended === true,
    recommendation: recommendationLabel(m),
    downloading,
    pct: progressPercent(received, total),
    progressText: `${formatModelSize(received)} of ${formatModelSize(total)}`,
    canDownload: !downloading && (m.state === 'not_downloaded' || m.state === 'corrupt'),
    ready,
    active: ready && m.active === true,
    canUse: ready && m.active !== true,
    busy: !!busy[m.id],
    error: errors[m.id] || (!downloading && m.state === 'corrupt' ? 'The file failed verification. Download it again.' : ''),
    raw: m,
  };
}));

const backend = computed(() => backendLabel(runtime.value?.backend ?? null));
const cpuOnlyPending = computed(() => runtime.value?.cpuOnlyInUse != null && runtime.value.cpuOnlyInUse !== cpuOnly.value);
const cpuToggle = computed(() => ({ bg: cpuOnly.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: cpuOnly.value ? '16px' : '2px' }));
const toggleStyle = (t) => ({ width: '34px', height: '18px', borderRadius: '999px', background: t.bg, position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (t) => ({ position: 'absolute', top: '2px', left: t.kl, width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div data-local-embedded style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;border-bottom:1px solid var(--om-border);display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:200px">
        <span :style="label">Runtime</span>
        <span data-runtime-backend style="display:flex;align-items:center;gap:6px;font-size:.8rem;color:var(--om-text-strong)"><span class="mdi mdi-chip" style="color:var(--om-text-muted)"></span>{{ backend }}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:3px;align-items:flex-end">
        <div style="display:flex;align-items:center;gap:10px">
          <span style="font-size:.8rem;color:var(--om-text)">Use CPU only</span>
          <div data-cpu-only-toggle role="switch" :aria-checked="String(cpuOnly)" aria-label="Use CPU only" @click="toggleCpuOnly" :style="toggleStyle(cpuToggle)"><div :style="knobStyle(cpuToggle)"></div></div>
        </div>
        <span v-if="cpuOnlyPending" style="font-size:.66rem;color:var(--om-text-muted)">Applies the next time the model loads</span>
      </div>
    </div>

    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <LocalRuntimeInstall @installed="onRuntimeInstalled" />
      <span :style="label">Models</span>
      <div v-if="loaded && !list" data-models-unavailable style="padding:14px;text-align:center;font-size:.76rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:6px">The model list isn't available right now.</div>
      <div v-for="r in rows" :key="r.id" :data-model-row="r.id" :data-model-state="r.raw.state" style="display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:6px;background:var(--om-card-raised);border:1px solid var(--om-border)">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:200px;display:flex;flex-direction:column;gap:3px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:.84rem;font-weight:500;color:var(--om-text-strong)">{{ r.name }}</span>
              <OmBadge v-if="r.isDefault" kind="flag" tone="blue">DEFAULT</OmBadge>
              <OmBadge v-if="r.active" data-model-active kind="flag" tone="green" icon="check">IN USE</OmBadge>
            </div>
            <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ r.size }} · {{ r.licence }}</span>
            <span :style="{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '.7rem', color: r.recommended ? 'var(--om-success)' : 'var(--om-warning)' }"><span :class="'mdi ' + (r.recommended ? 'mdi-check-circle-outline' : 'mdi-alert-outline')"></span>{{ r.recommendation }}</span>
          </div>
          <OmButton v-if="r.canDownload" data-model-action="download" variant="primary" icon="download" @click="download(r.raw)">Download</OmButton>
          <OmButton v-if="r.downloading" data-model-action="cancel" variant="secondary" icon="close" @click="cancel(r.raw)">Cancel</OmButton>
          <OmButton v-if="r.canUse" data-model-action="use" variant="primary" icon="check" :disabled="r.busy" @click="use(r.raw)">Use</OmButton>
          <OmButton v-if="r.ready" data-model-action="delete" variant="secondary" icon="trash-can-outline" :disabled="r.busy" @click="remove(r.raw)">Delete</OmButton>
        </div>
        <div v-if="r.downloading" style="display:flex;align-items:center;gap:10px">
          <div data-model-progress role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="String(r.pct)" :aria-label="'Downloading ' + r.name" style="flex:1;height:6px;border-radius:999px;background:var(--om-gray-600);overflow:hidden">
            <div :style="{ width: r.pct + '%', height: '100%', background: 'var(--om-mint)', transition: 'width .2s' }"></div>
          </div>
          <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ r.pct }}% · {{ r.progressText }}</span>
        </div>
        <div v-if="r.error" data-model-error role="alert" style="display:flex;gap:6px;font-size:.72rem;line-height:1.45;color:var(--om-danger)"><span class="mdi mdi-alert-circle-outline"></span><span>{{ r.error }}</span></div>
      </div>
      <span v-if="list?.modelsDir" style="font-size:.66rem;color:var(--om-text-muted)">Models are stored in <span style="font-family:var(--font-mono)">{{ list.modelsDir }}</span> and verified against SHA-256 before first use.</span>
    </div>

    <div v-if="!props.isActive" style="padding:12px 14px;border-top:1px solid var(--om-border);display:flex;align-items:center;gap:10px">
      <span style="flex:1;font-size:.74rem;color:var(--om-text-muted)">Runs the model inside the app. Nothing is sent over the network.</span>
      <span v-if="activateError" style="font-size:.72rem;color:var(--om-danger)">{{ activateError }}</span>
      <OmButton data-use-local="embedded" variant="primary" icon="swap-horizontal" :disabled="activating" @click="activate">Use Embedded</OmButton>
    </div>
  </div>
</template>
