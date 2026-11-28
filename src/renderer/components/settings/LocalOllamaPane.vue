<script setup>
// Settings → LLM Provider → Local · Ollama (epic 10 FR-098; ASK-008).
// Sets the endpoint and the model (listed from the server's /api/tags through
// the Test call), tests the connection and makes Ollama the active provider.
// A non-loopback endpoint is accepted (epic 11, GUARD-006): the pane says it
// will be treated as remote and guarded. Main validates again on save.
// While "Local LLM only" is on (epic 43 LOCLLM-002, `localOnly`), the pane says
// a remote endpoint can't be used; with one entered, the guarded notice gives
// way to that and Save / Use Ollama are disabled (main refuses it too).
// Real data: no Prototype banner.
import { computed, ref } from 'vue';
import { fetchProviderSettings, saveProviderSettings, testOllamaConnection } from '../../data/insightData.js';
import { endpointKind, REMOTE_OLLAMA_NOTE } from '../../lib/localAiModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** Ollama is the active provider. */
  isActive: { type: Boolean, default: false },
  /** "Local LLM only" is on (epic 43): a remote endpoint can't be used. */
  localOnly: { type: Boolean, default: false },
});
const emit = defineEmits(['activated', 'saved']);

const DEFAULT_ENDPOINT = 'http://127.0.0.1:11434';
const endpoint = ref(DEFAULT_ENDPOINT);
const model = ref('');
const serverModels = ref([]);
const testing = ref(false);
const testResult = ref(null);
const saving = ref(false);
const saveError = ref('');

const kind = computed(() => endpointKind(endpoint.value));
const remote = computed(() => kind.value === 'remote');
const blocked = computed(() => kind.value === 'invalid');
// "Local LLM only" (epic 43): a remote endpoint can't be saved or used.
const localOnlyBlocked = computed(() => props.localOnly && remote.value);
const LOCAL_ONLY_NOTE = '"Local LLM only" is on: a remote endpoint can’t be used. Use an Ollama server on this machine (localhost, 127.0.0.1 or ::1).';
const modelOptions = computed(() => {
  const list = [...serverModels.value];
  if (model.value && !list.includes(model.value)) list.unshift(model.value);
  return list;
});

async function test() {
  if (blocked.value || testing.value) return;
  testing.value = true;
  try {
    const res = await testOllamaConnection({ endpoint: endpoint.value.trim(), model: model.value });
    testResult.value = { ok: res?.ok === true, message: res?.message || (res?.ok ? 'Connected.' : "Ollama isn't responding.") };
    if (Array.isArray(res?.models)) {
      serverModels.value = res.models;
      if (!model.value && res.models.length) model.value = res.models[0];
    }
  } finally {
    testing.value = false;
  }
}

fetchProviderSettings().then((settings) => {
  if (settings?.ollama) {
    endpoint.value = settings.ollama.endpoint || DEFAULT_ENDPOINT;
    model.value = settings.ollama.model || '';
  }
  // Fill the model list from the server (only lists models; sends no code).
  if (!blocked.value) test();
});

async function save(activate) {
  if (blocked.value || localOnlyBlocked.value || saving.value) return;
  saving.value = true;
  saveError.value = '';
  try {
    const patch = { ...(activate ? { activeProvider: 'ollama' } : {}), ollama: { endpoint: endpoint.value.trim(), model: model.value } };
    const res = await saveProviderSettings(patch);
    if (!res?.ok) {
      saveError.value = res?.message || 'Could not save the Ollama settings.';
      return;
    }
    emit(activate ? 'activated' : 'saved', res.settings);
  } finally {
    saving.value = false;
  }
}

const onEndpoint = (e) => { endpoint.value = e.target.value; saveError.value = ''; testResult.value = null; };
const onModel = (e) => { model.value = e.target.value; };
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div data-local-ollama style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:14px;display:flex;flex-direction:column;gap:10px">
    <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:10px;align-items:end">
      <label style="display:flex;flex-direction:column;gap:4px"><span :style="label">Endpoint</span><input data-ollama-endpoint class="om-input" :value="endpoint" @input="onEndpoint" spellcheck="false" placeholder="http://127.0.0.1:11434" style="font-family:var(--font-mono);font-size:.76rem"></label>
      <label style="display:flex;flex-direction:column;gap:4px"><span :style="label">Model</span>
        <select data-ollama-model class="om-select om-select--md" :value="model" @change="onModel" style="height:36px;font-family:var(--font-mono)">
          <option v-if="!modelOptions.length" value="" disabled>No models listed — run Test</option>
          <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
        </select>
      </label>
      <OmButton data-ollama-test variant="secondary" icon="lan-connect" :disabled="blocked || testing" @click="test">Test</OmButton>
    </div>
    <div v-if="props.localOnly" data-ollama-local-only-notice :data-remote="String(remote)" role="status" :style="{ display: 'flex', gap: '8px', padding: '8px 12px', borderRadius: '6px', fontSize: '.72rem', lineHeight: 1.45, background: remote ? 'var(--om-tone-yellow-bg)' : 'var(--om-mint-tint)', color: remote ? 'var(--om-tone-yellow-fg)' : 'var(--om-mint)' }"><span :class="'mdi ' + (remote ? 'mdi-shield-off-outline' : 'mdi-shield-lock-outline')"></span><span>{{ LOCAL_ONLY_NOTE }}</span></div>
    <div v-else-if="remote" data-ollama-remote-notice role="status" style="display:flex;gap:8px;padding:8px 12px;border-radius:6px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);font-size:.72rem;line-height:1.45"><span class="mdi mdi-shield-alert-outline"></span><span>{{ REMOTE_OLLAMA_NOTE }}</span></div>
    <span v-if="testResult" data-ollama-test-result :data-ok="String(testResult.ok)" :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '.72rem', color: testResult.ok ? 'var(--om-success)' : 'var(--om-danger)' }"><span :class="'mdi ' + (testResult.ok ? 'mdi-check-circle-outline' : 'mdi-alert-circle-outline')"></span>{{ testResult.message }}</span>
    <span v-if="testing" style="font-size:.72rem;color:var(--om-text-muted)">Testing the connection…</span>
    <div style="display:flex;align-items:center;gap:10px;border-top:1px solid var(--om-border);padding-top:10px">
      <span v-if="saveError" data-ollama-save-error role="alert" style="flex:1;font-size:.72rem;color:var(--om-danger)">{{ saveError }}</span>
      <span v-else-if="localOnlyBlocked" style="flex:1;font-size:.72rem;color:var(--om-text-muted)">Remote Ollama server · turned off while "Local LLM only" is on.</span>
      <span v-else-if="remote" style="flex:1;font-size:.72rem;color:var(--om-text-muted)">Remote Ollama server · guarded like OpenRouter and the Direct API.</span>
      <span v-else style="flex:1;font-size:.72rem;color:var(--om-text-muted)">Optional. Uses an Ollama server running on this machine.</span>
      <OmButton v-if="props.isActive" data-ollama-save variant="secondary" icon="content-save-outline" :disabled="blocked || localOnlyBlocked || saving" @click="save(false)">Save</OmButton>
      <OmButton v-else data-use-local="ollama" variant="primary" icon="swap-horizontal" :disabled="blocked || localOnlyBlocked || saving" @click="save(true)">Use Ollama</OmButton>
    </div>
  </div>
</template>
