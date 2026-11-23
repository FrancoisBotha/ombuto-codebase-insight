<script setup>
// Repository Settings → Expected external services (epic 35 §3, EGRS-006):
// the open repo's allowlist of services its code is meant to call. An entry is
// a host pattern (api.github.com, *.amazonaws.com) or an environment variable
// name (for "from X" destinations). Add and remove go through the shared
// expectedServicesStore (main validates again), so the External Service Calls
// screen shows the change at once. Flags are computed at query time: no
// re-analysis is needed.
import { computed, ref, watch } from 'vue';
import { useRepoStore } from '../../stores/repoStore.js';
import { useExpectedServicesStore } from '../../stores/expectedServicesStore.js';
import { parseExpectedInput } from '../../lib/egressModel.js';
import OmButton from '../ds/OmButton.vue';

const repoStore = useRepoStore();
const expected = useExpectedServicesStore();

const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const HELP =
  'Services this repository is meant to call. Expected destinations are never flagged as possible phoning home. Enter a host, a pattern such as *.amazonaws.com, or an environment variable name such as API_URL. Changes apply at once, without re-analysis.';

const draft = ref('');
const error = ref(null);
const hasRepo = computed(() => !!repoStore.repo);
const entries = computed(() => (hasRepo.value ? expected.entries : []));
const keyOf = (e) => `${e.kind}:${e.value}`;

watch(() => repoStore.repo?.repoId ?? null, () => {
  draft.value = '';
  error.value = null;
  expected.load();
}, { immediate: true });

async function add() {
  if (!hasRepo.value || expected.saving || !draft.value.trim()) return;
  const checked = parseExpectedInput(draft.value);
  if (!checked.ok) {
    error.value = checked.message;
    return;
  }
  if (entries.value.some((e) => keyOf(e) === keyOf(checked.entry))) {
    draft.value = '';
    return;
  }
  const message = await expected.add(checked.entry);
  error.value = message;
  if (!message) draft.value = '';
}

async function remove(entry) {
  if (!hasRepo.value || expected.saving) return;
  error.value = await expected.remove({ kind: entry.kind, value: entry.value });
}

const onInput = (e) => { draft.value = e.target.value; error.value = null; };
const onKeydown = (e) => { if (e.key === 'Enter') { e.preventDefault?.(); add(); } };
</script>

<template>
  <div data-expected-services style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <span data-repo-settings-heading :style="HEADING_STYLE">Expected external services</span>
      <div v-for="e in entries" :key="keyOf(e)" data-expected-service :data-kind="e.kind" :data-value="e.value" style="display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:4px;background:var(--om-inset)">
        <span :class="'mdi ' + (e.kind === 'env' ? 'mdi-variable' : 'mdi-earth')" style="color:var(--om-text-muted)"></span>
        <span style="flex:1;min-width:0;font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="e.value">{{ e.value }}</span>
        <span style="font-size:.66rem;color:var(--om-text-muted)">{{ e.kind === 'env' ? 'environment variable' : 'host' }}</span>
        <button data-expected-service-remove type="button" class="om-ghost-icon" :disabled="!hasRepo || expected.saving" :title="'Remove ' + e.value" :aria-label="'Remove ' + e.value" @click="remove(e)" style="color:var(--om-text-muted);font-size:.8rem;padding:0 2px"><span class="mdi mdi-close"></span></button>
      </div>
      <span v-if="hasRepo && !entries.length" data-expected-services-empty style="font-size:.72rem;color:var(--om-text-muted)">None yet. Use Mark as expected on the External Service Calls screen, or add one here.</span>
      <div style="display:flex;gap:8px;align-items:center">
        <input data-expected-service-input class="om-input" :value="draft" @input="onInput" @keydown="onKeydown" :disabled="!hasRepo" placeholder="api.github.com, *.amazonaws.com or API_URL" spellcheck="false" aria-label="Host pattern or environment variable name" style="flex:1;font-size:.74rem;font-family:var(--font-mono)">
        <OmButton data-expected-service-add variant="secondary" icon="plus" :disabled="!hasRepo || expected.saving || !draft.trim()" @click="add">Add</OmButton>
      </div>
      <span v-if="error" data-expected-service-error style="font-size:.68rem;color:var(--om-danger)">{{ error }}</span>
      <span v-if="!hasRepo" style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to choose its expected services.</span>
      <span data-expected-services-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>
    </div>
  </div>
</template>
