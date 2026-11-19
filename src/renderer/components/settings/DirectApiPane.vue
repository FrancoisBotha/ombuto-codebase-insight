<script setup>
// Settings → LLM Provider → Direct API (epic 11 FR-069, FR-070; GUARD-006).
// Provider (Anthropic or OpenAI), that provider's API key (set / not set,
// Replace, Remove), its model id, and "Show exactly what will be sent and ask
// before each request". Every change is saved in main straight away. Making
// the Direct API the active provider is the "Use This Provider" button in the
// Settings header. Real data: no Prototype banner.
import { computed, ref } from 'vue';
import { fetchProviderSettings, saveProviderSettings, fetchApiKeyStatus } from '../../data/insightData.js';
import { DIRECT_PROVIDERS } from '../../lib/remoteAiModel.js';
import ApiKeyField from './ApiKeyField.vue';
import OmButton from '../ds/OmButton.vue';

const emit = defineEmits(['saved']);

const provider = ref('anthropic');
const models = ref({ anthropic: '', openai: '' });
const modelDraft = ref('');
const askBefore = ref(false);
const keys = ref({ anthropic: false, openai: false });
const saving = ref(false);
const error = ref('');

const current = computed(() => DIRECT_PROVIDERS.find((p) => p.id === provider.value) ?? DIRECT_PROVIDERS[0]);
const savedModel = computed(() => models.value[provider.value] || '');
const modelDirty = computed(() => modelDraft.value.trim() !== '' && modelDraft.value.trim() !== savedModel.value);

function apply(settings) {
  const d = settings?.direct;
  if (d) {
    if (DIRECT_PROVIDERS.some((p) => p.id === d.provider)) provider.value = d.provider;
    models.value = { anthropic: '', openai: '', ...(d.models || {}) };
    if (typeof d.model === 'string' && d.model) models.value[provider.value] = d.model;
    askBefore.value = d.askBeforeEachRequest === true;
    modelDraft.value = models.value[provider.value] || '';
  }
  if (settings?.keys) onKeys(settings.keys);
}
function onKeys(k) {
  if (k) keys.value = { anthropic: k.anthropic === true, openai: k.openai === true };
}

fetchProviderSettings().then(async (settings) => {
  apply(settings);
  if (!settings?.keys) onKeys(await fetchApiKeyStatus());
});

async function save(patch) {
  if (saving.value) return false;
  saving.value = true;
  error.value = '';
  try {
    const res = await saveProviderSettings({ direct: patch });
    if (!res?.ok) {
      error.value = res?.message || 'Could not save the Direct API settings.';
      return false;
    }
    apply(res.settings);
    emit('saved', res.settings);
    return true;
  } finally {
    saving.value = false;
  }
}

async function onProvider(e) {
  const next = e.target.value;
  if (!(await save({ provider: next }))) e.target.value = provider.value;
}
const saveModel = () => { if (modelDirty.value) save({ provider: provider.value, model: modelDraft.value.trim() }); };
const onModelKeydown = (e) => { if (e.key === 'Enter') saveModel(); };
const toggleAskBefore = () => save({ askBeforeEachRequest: !askBefore.value });

const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div data-direct-pane style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:14px;border-bottom:1px solid var(--om-border);display:grid;grid-template-columns:200px minmax(0,1fr) auto;gap:10px;align-items:end">
      <label style="display:flex;flex-direction:column;gap:4px"><span :style="label">Provider</span>
        <select data-direct-provider class="om-select om-select--md" :value="provider" :disabled="saving" @change="onProvider" style="height:36px">
          <option v-for="p in DIRECT_PROVIDERS" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
      </label>
      <label style="display:flex;flex-direction:column;gap:4px"><span :style="label">Model ID</span>
        <input data-direct-model class="om-input" v-model="modelDraft" spellcheck="false" :placeholder="current.id === 'openai' ? 'gpt-5-mini' : 'claude-sonnet-4-5'" @keydown="onModelKeydown" style="font-family:var(--font-mono);font-size:.76rem">
      </label>
      <OmButton data-direct-model-save variant="secondary" icon="content-save-outline" :disabled="saving || !modelDirty" @click="saveModel">Save</OmButton>
    </div>
    <div style="padding:14px;border-bottom:1px solid var(--om-border)">
      <ApiKeyField :key="provider" :provider="provider" :label="current.label + ' API Key'" :placeholder="current.keyHint" :has-key="keys[provider] === true" @change="onKeys" />
    </div>
    <div style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;align-items:center;gap:10px">
        <div data-direct-ask-before role="switch" :aria-checked="String(askBefore)" aria-label="Show exactly what will be sent and ask before each request" @click="toggleAskBefore" :style="toggleStyle(askBefore)"><div :style="knobStyle(askBefore)"></div></div>
        <span style="font-size:.8rem;color:var(--om-text)">Show exactly what will be sent and ask before each request</span>
      </div>
      <span style="font-size:.68rem;color:var(--om-text-muted)">Requests go to {{ current.host }} over TLS, after the outbound guard below.</span>
      <span v-if="error" data-direct-error role="alert" style="font-size:.72rem;color:var(--om-danger)">{{ error }}</span>
    </div>
  </div>
</template>
