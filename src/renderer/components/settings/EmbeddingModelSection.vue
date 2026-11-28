<script setup>
// Settings → Embedding model (epic 16 FR-100, SEMRET-007; epic 33 §3,
// REPSET-005). The embedding model is one file on disk, shared by every
// repository, so it stays app-wide in Settings; each repo's Semantic search
// switch is in its Analysis options (AnalysisOptions.vue), and Repository
// Settings links here when no model is downloaded (`sanchor`).
// The download state, with Download / progress / Cancel, reuses the Epic 10
// model manager (ASK-008, LocalEmbeddedPane.vue): the same models data seam
// (fetchModels → embeddingModels, downloadModel, cancelModelDownload,
// onModelDownloadEvent) and its size, progress and download-error helpers
// (lib/localAiModel.js via lib/semanticSearchModel.js).
// NPX-006: on-device embeddings need the local AI runtime (node-llama-cpp);
// when it is missing the "Install local AI runtime" panel sits above the
// model, and a successful install refreshes the retrieval modes.
import { computed, onBeforeUnmount, ref } from 'vue';
import {
  fetchModels, downloadModel, cancelModelDownload, onModelDownloadEvent, fetchRetrievalModes,
} from '../../data/insightData.js';
import { downloadErrorText } from '../../lib/localAiModel.js';
import { embeddingModelView } from '../../lib/semanticSearchModel.js';
import OmButton from '../ds/OmButton.vue';
import LocalRuntimeInstall from './LocalRuntimeInstall.vue';

const model = ref(null);
const modelsLoaded = ref(false);
/** { receivedBytes, totalBytes } while this window follows a download. */
const progress = ref(null);
const error = ref('');
/** main's retrieval modes: names the embedding model in use. */
const modes = ref(null);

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
}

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

/** NPX-006: the local AI runtime was installed; the model download step follows. */
const onRuntimeInstalled = () => refreshModes().then(refreshModel);

const row = computed(() => embeddingModelView(model.value, progress.value, error.value));
</script>

<template>
  <div data-embedding-model-section style="padding:12px 14px;display:flex;flex-direction:column;gap:6px">
    <LocalRuntimeInstall @installed="onRuntimeInstalled" />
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
</template>
