<script setup>
// AI diagram generation progress (AIDIAG-006, epic 18 §6, NFR-035): the
// diagram graph's steps (building skeleton, retrieving, checking, generating,
// validating, …) shown like Ask's thinking steps, with Cancel. A failed run
// says why (a guard block reads as in Ask); a cancelled one says nothing was
// saved. The run comes from stores/aiDiagramStore.js.
import { computed } from 'vue';
import { aiErrorView } from '../../lib/aiDiagramModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** The store's run: { status, steps, error, reason }. */
  run: { type: Object, required: true },
});
const emit = defineEmits(['cancel', 'retry', 'dismiss']);

const going = computed(() => props.run.status === 'starting' || props.run.status === 'running');
const err = computed(() => (props.run.status === 'error' ? aiErrorView(props.run.error) : null));
</script>

<template>
  <div v-if="going" data-test="dg-ai-progress" data-ai style="display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:8px;max-width:460px">
    <span style="display:flex;align-items:center;gap:6px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)"><span class="mdi mdi-creation"></span>Generating AI-assisted diagram</span>
    <div v-if="run.steps.length" style="display:flex;flex-direction:column;gap:6px">
      <div v-for="s in run.steps" :key="s.key" data-test="dg-ai-step" :data-state="s.state" :data-step="s.step" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.state === 'done' ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ s.label }}</div>
    </div>
    <div v-else style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
    <div><OmButton data-test="dg-ai-cancel" variant="secondary" icon="stop" :disabled="!run.requestId" @click="emit('cancel')">Cancel</OmButton></div>
  </div>
  <div v-else-if="run.status === 'cancelled'" data-test="dg-ai-cancelled" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-muted)">
    <span class="mdi mdi-stop-circle-outline"></span><span>Cancelled — nothing was saved.</span>
    <button class="om-btn om-btn--secondary" style="font-size:.68rem;padding:1px 9px" @click="emit('dismiss')">OK</button>
  </div>
  <div v-else-if="run.status === 'unavailable'" data-test="dg-ai-unavailable" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-muted)">
    <span class="mdi mdi-lock-outline"></span><span>{{ run.reason }}</span>
  </div>
  <div v-else-if="err" data-test="dg-ai-error" :data-kind="err.kind" style="display:flex;flex-direction:column;gap:8px;padding:12px 14px;border:1px solid var(--om-tone-red-border);background:var(--om-tone-red-bg);border-radius:6px;max-width:460px">
    <div style="display:flex;gap:8px;align-items:flex-start">
      <span :class="'mdi ' + (err.kind === 'blocked' ? 'mdi-shield-off-outline' : 'mdi-alert-circle-outline')" style="color:var(--om-tone-red-fg);font-size:1rem"></span>
      <div style="display:flex;flex-direction:column;gap:3px">
        <span style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">{{ err.title }}</span>
        <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">{{ err.message }}</span>
        <span v-if="err.hint" style="font-size:.7rem;color:var(--om-text-muted);line-height:1.5">{{ err.hint }}</span>
      </div>
    </div>
    <div><OmButton data-test="dg-ai-retry" variant="secondary" icon="refresh" @click="emit('retry')">Retry</OmButton></div>
  </div>
</template>
