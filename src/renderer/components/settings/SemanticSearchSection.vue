<script setup>
// Settings → Analysis → Semantic search (epic 16 FR-100, SEMRET-007).
// - The "Semantic search" switch: the app-wide persisted setting main reads at
//   each run start (the Embed code stage) and for each Ask.
// - The embedding model's download state, with Download / progress / Cancel.
//   It reuses the Epic 10 model manager (ASK-008, LocalEmbeddedPane.vue): the
//   same models data seam (fetchModels → embeddingModels, downloadModel,
//   cancelModelDownload, onModelDownloadEvent) and its size, progress and
//   download-error helpers (lib/localAiModel.js via lib/semanticSearchModel.js).
// - The default retrieval mode (Lexical / Semantic / Hybrid). Modes main
//   reports unavailable (ASK_RETRIEVAL_MODES) are disabled, with the reason as
//   the option's tooltip and as a note under the select.
// Rendered inside the Analysis card, as its last row.
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  fetchModels, downloadModel, cancelModelDownload, onModelDownloadEvent,
  getSemanticSearch, saveSemanticSearch, getRetrievalMode, saveRetrievalMode, fetchRetrievalModes,
} from '../../data/insightData.js';
import { downloadErrorText } from '../../lib/localAiModel.js';
import {
  SEMANTIC_SEARCH_LABEL, retrievalModeOptions, selectedRetrievalMode, embeddingModelView,
} from '../../lib/semanticSearchModel.js';
import { useInsightStore } from '../../stores/insightStore.js';
import OmButton from '../ds/OmButton.vue';

const store = useInsightStore();

// --- the switch ---
const enabled = ref(false);
const saving = ref(false);

// --- the embedding model ---
const model = ref(null);
const modelsLoaded = ref(false);
/** { receivedBytes, totalBytes } while this window follows a download. */
const progress = ref(null);
const error = ref('');

// --- the default retrieval mode ---
const modes = ref(null);
const savedMode = ref(null);
const modeSaving = ref(false);

async function refreshModel() {
  const list = await fetchModels();
  const models = Array.isArray(list?.embeddingModels) ? list.embeddingModels : [];
  const wanted = modes.value?.embeddingModel?.id;
  model.value = models.find((m) => m.id === wanted) ?? models[0] ?? null;
  modelsLoaded.value = true;
  if (model.value && model.value.state !== 'downloading') progress.value = null;
}

async function refreshModes() {
  modes.value = await fetchRetrievalModes();
  if (modes.value && 'savedDefaultMode' in modes.value) savedMode.value = modes.value.savedDefaultMode ?? null;
}

getSemanticSearch().then((value) => { enabled.value = value; });
getRetrievalMode().then((value) => { savedMode.value = value; });
refreshModes().then(refreshModel);

const unsubscribe = onModelDownloadEvent((event) => {
  const id = event?.modelId;
  if (!id || id !== model.value?.id) return;
  if (event.type === 'progress') {
    progress.value = { receivedBytes: event.receivedBytes ?? 0, totalBytes: event.totalBytes ?? 0 };
    error.value = '';
    return;
  }
  progress.value = null;
  if (event.type === 'error') error.value = downloadErrorText(event);
  refreshModel().then(refreshModes);
});
onBeforeUnmount(() => unsubscribe());

async function toggle() {
  if (saving.value) return;
  saving.value = true;
  try {
    const saved = await saveSemanticSearch(!enabled.value);
    if (saved === null) {
      store.toast('Could not save the semantic search setting');
      return;
    }
    enabled.value = saved;
    await refreshModes();
  } finally {
    saving.value = false;
  }
}

async function download() {
  const m = model.value;
  if (!m) return;
  error.value = '';
  progress.value = { receivedBytes: m.downloadedBytes ?? 0, totalBytes: m.sizeBytes ?? 0 };
  const res = await downloadModel(m.id);
  if (!res?.ok) {
    progress.value = null;
    error.value = downloadErrorText(res ?? {});
  }
}

async function cancel() {
  const m = model.value;
  if (!m) return;
  await cancelModelDownload(m.id);
  progress.value = null;
  await refreshModel();
}

async function changeMode(e) {
  const next = e.target.value;
  const previous = shownMode.value;
  if (next === previous || modeSaving.value) {
    e.target.value = previous;
    return;
  }
  modeSaving.value = true;
  try {
    const res = await saveRetrievalMode(next);
    if (!res.ok) {
      e.target.value = previous;
      store.toast('Could not save the default retrieval mode');
      return;
    }
    savedMode.value = res.mode;
    await refreshModes();
  } finally {
    modeSaving.value = false;
  }
  // Keep the DOM select in step with the model (e.g. when main changed nothing).
  e.target.value = shownMode.value;
}

const switchView = computed(() => ({ bg: enabled.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: enabled.value ? '16px' : '2px' }));
const row = computed(() => embeddingModelView(model.value, progress.value, error.value));
const options = computed(() => retrievalModeOptions(modes.value));
const shownMode = computed(() => selectedRetrievalMode({ ...(modes.value ?? {}), savedDefaultMode: savedMode.value }));
/** Why Semantic and Hybrid are disabled (they share main's reason), or null. */
const unavailableReason = computed(() => options.value.find((o) => o.disabled)?.reason ?? null);

const toggleStyle = (t) => ({ width: '34px', height: '18px', borderRadius: '999px', background: t.bg, position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (t) => ({ position: 'absolute', top: '2px', left: t.kl, width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div data-semantic-search style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">
    <div style="display:flex;align-items:center;gap:10px">
      <span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ SEMANTIC_SEARCH_LABEL }} <span style="color:var(--om-text-muted);font-size:.72rem">— lets Ask find code by meaning, with a local embedding model; applies from the next analysis</span></span>
      <div data-semantic-search-toggle role="switch" :aria-checked="String(enabled)" :aria-label="SEMANTIC_SEARCH_LABEL" @click="toggle" :style="toggleStyle(switchView)"><div :style="knobStyle(switchView)"></div></div>
    </div>

    <div style="display:flex;flex-direction:column;gap:6px">
      <span :style="label">Embedding model</span>
      <div v-if="modelsLoaded && !row" data-embedding-unavailable style="padding:10px;font-size:.74rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:6px">No embedding model is available right now.</div>
      <div v-if="row" data-embedding-model :data-model-state="row.state" style="display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:6px;background:var(--om-card-raised);border:1px solid var(--om-border)">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div style="flex:1;min-width:200px;display:flex;flex-direction:column;gap:3px">
            <span style="font-size:.84rem;font-weight:500;color:var(--om-text-strong)">{{ row.name }}</span>
            <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ row.size }} · {{ row.licence }}<template v-if="row.dimensions"> · {{ row.dimensions }} dimensions</template></span>
            <span data-embedding-state :style="{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '.7rem', color: row.ready ? 'var(--om-success)' : 'var(--om-text-muted)' }"><span :class="'mdi ' + (row.ready ? 'mdi-check-circle-outline' : row.downloading ? 'mdi-download' : 'mdi-cloud-download-outline')"></span>{{ row.stateLabel }}</span>
          </div>
          <OmButton v-if="row.canDownload" data-embedding-action="download" variant="primary" icon="download" @click="download">Download</OmButton>
          <OmButton v-if="row.downloading" data-embedding-action="cancel" variant="secondary" icon="close" @click="cancel">Cancel</OmButton>
        </div>
        <div v-if="row.downloading" style="display:flex;align-items:center;gap:10px">
          <div data-embedding-progress role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="String(row.pct)" :aria-label="'Downloading ' + row.name" style="flex:1;height:6px;border-radius:999px;background:var(--om-gray-600);overflow:hidden">
            <div :style="{ width: row.pct + '%', height: '100%', background: 'var(--om-mint)', transition: 'width .2s' }"></div>
          </div>
          <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ row.pct }}% · {{ row.progressText }}</span>
        </div>
        <div v-if="row.error" data-embedding-error role="alert" style="display:flex;gap:6px;font-size:.72rem;line-height:1.45;color:var(--om-danger)"><span class="mdi mdi-alert-circle-outline"></span><span>{{ row.error }}</span></div>
      </div>
    </div>

    <div data-retrieval-mode style="display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Default retrieval mode <span style="color:var(--om-text-muted);font-size:.72rem">— how Ask finds code; Ask can override it per question</span></span>
        <select class="om-select om-select--md" aria-label="Default retrieval mode" :value="shownMode" :disabled="modeSaving" @change="changeMode">
          <option v-for="o in options" :key="o.value" :value="o.value" :disabled="o.disabled" :title="o.reason || undefined">{{ o.label }}</option>
        </select>
      </div>
      <span v-if="unavailableReason" data-retrieval-mode-reason style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span>Semantic and Hybrid: {{ unavailableReason }}</span>
    </div>
  </div>
</template>
