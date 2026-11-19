<script setup>
// An API key entry for a remote provider (epic 11 FR-070, NFR-020).
// Shows only "Key set" / "Not set", with Replace and Remove. The key goes
// straight from the password input to main (setApiKey) and the input is
// cleared afterwards; the key is never copied into component or store state.
// The input is deliberately uncontrolled: only "has text" is tracked.
import { ref, nextTick } from 'vue';
import { setApiKey, removeApiKey } from '../../data/insightData.js';
import OmButton from '../ds/OmButton.vue';
import OmBadge from '../ds/OmBadge.vue';

const props = defineProps({
  /** 'openrouter' | 'anthropic' | 'openai' */
  provider: { type: String, required: true },
  label: { type: String, required: true },
  /** True when main has a key stored for this provider. */
  hasKey: { type: Boolean, default: false },
  placeholder: { type: String, default: '' },
});
const emit = defineEmits(['change']);

const inputEl = ref(null);
const hasInput = ref(false);
const replacing = ref(false);
const busy = ref(false);
const error = ref('');

const clearInput = () => {
  if (inputEl.value) inputEl.value.value = '';
  hasInput.value = false;
};
const onInput = (e) => { hasInput.value = e.target.value.trim() !== ''; error.value = ''; };

async function save() {
  const el = inputEl.value;
  if (busy.value || !el || el.value.trim() === '') return;
  busy.value = true;
  error.value = '';
  try {
    // Read straight from the field and clear it before awaiting main, so the key
    // is not left in the DOM either.
    const pending = setApiKey(props.provider, el.value);
    clearInput();
    const res = await pending;
    if (!res?.ok) {
      error.value = res?.message || 'Could not save the key.';
      return;
    }
    replacing.value = false;
    emit('change', res.keys);
  } finally {
    busy.value = false;
  }
}

async function remove() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const res = await removeApiKey(props.provider);
    if (!res?.ok) {
      error.value = res?.message || 'Could not remove the key.';
      return;
    }
    replacing.value = false;
    clearInput();
    emit('change', res.keys);
  } finally {
    busy.value = false;
  }
}

async function replace() {
  replacing.value = true;
  error.value = '';
  await nextTick();
  inputEl.value?.focus?.();
}
function cancel() {
  replacing.value = false;
  error.value = '';
  clearInput();
}
const onKeydown = (e) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape' && replacing.value) cancel(); };
</script>

<template>
  <div :data-api-key="provider" style="display:flex;flex-direction:column;gap:10px">
    <div style="display:flex;align-items:flex-start;gap:12px">
      <div style="flex:1;display:flex;flex-direction:column;gap:3px">
        <span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">{{ label }}</span>
        <span style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">Encrypted with the OS keychain (Electron safeStorage). It is never shown again, logged, or sent anywhere but its provider.</span>
      </div>
      <span data-key-status :data-set="String(hasKey)">
        <OmBadge v-if="hasKey" kind="flag" tone="green" icon="key-variant">KEY SET</OmBadge>
        <OmBadge v-else kind="flag" tone="neutral">NOT SET</OmBadge>
      </span>
    </div>
    <div v-if="hasKey && !replacing" style="display:flex;gap:8px;align-items:center">
      <span style="flex:1;font-size:.74rem;color:var(--om-text-muted)">A key is stored for this provider.</span>
      <OmButton data-key-replace variant="secondary" icon="key-change" :disabled="busy" @click="replace">Replace</OmButton>
      <OmButton data-key-remove variant="secondary" icon="trash-can-outline" :disabled="busy" @click="remove">Remove</OmButton>
    </div>
    <div v-else style="display:flex;gap:8px;align-items:center">
      <input ref="inputEl" data-key-input class="om-input" type="password" autocomplete="off" spellcheck="false" :placeholder="placeholder" :aria-label="label" @input="onInput" @keydown="onKeydown" style="flex:1;font-family:var(--font-mono);font-size:.76rem">
      <OmButton data-key-save variant="primary" :disabled="busy || !hasInput" @click="save">Save</OmButton>
      <OmButton v-if="replacing" data-key-cancel variant="secondary" :disabled="busy" @click="cancel">Cancel</OmButton>
    </div>
    <span v-if="error" data-key-error role="alert" style="font-size:.72rem;color:var(--om-danger)">{{ error }}</span>
  </div>
</template>
