<script setup>
// A code map run in progress (epic 26 CMAP-004, FR-163): elapsed time and, for
// Claude Code (stream-json), the files read and the last few tool actions;
// Gemini CLI shows elapsed time only. Cancel kills the CLI process tree.
import { computed } from 'vue';
import OmButton from '../ds/OmButton.vue';
import { formatElapsed } from '../../lib/codemapModel.js';

const props = defineProps({
  /** The CODEMAP_STATUS run shape. */
  run: { type: Object, required: true },
  cancelling: { type: Boolean, default: false },
});
const emit = defineEmits(['cancel']);

const validating = computed(() => props.run.state === 'validating');
const streamed = computed(() => props.run.streamed === true);
const actions = computed(() => (Array.isArray(props.run.recentActions) ? props.run.recentActions.slice(-5) : []));
const heading = computed(() => {
  if (validating.value) return 'Checking the map against the analysis…';
  return (props.run.mode === 'update' ? 'Updating the code map' : 'Generating the code map') + (props.run.model ? ' with ' + props.run.model : '') + '…';
});
</script>

<template>
  <div data-cm-progress :data-state="run.state" style="display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:8px;border:1px solid var(--om-border);background:var(--om-card)">
    <div style="display:flex;align-items:center;gap:10px">
      <span class="mdi mdi-loading mdi-spin" aria-hidden="true" style="color:var(--om-teal)"></span>
      <span style="flex:1;font-size:.82rem;font-weight:600;color:var(--om-text-strong)">{{ heading }}</span>
      <span data-cm-elapsed style="font-family:var(--font-mono);font-size:.76rem;color:var(--om-text-muted)">Elapsed {{ formatElapsed(run.elapsedMs) }}</span>
      <OmButton v-if="!validating" data-cm-cancel variant="secondary" icon="close" :disabled="cancelling" @click="emit('cancel')">Cancel</OmButton>
    </div>
    <div v-if="streamed" data-cm-files-read style="font-size:.74rem;color:var(--om-text)">Files read: <strong>{{ run.filesRead ?? 0 }}</strong></div>
    <ul v-if="streamed && actions.length" data-cm-actions style="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">
      <li v-for="(a, i) in actions" :key="i" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ a }}</li>
    </ul>
    <div style="font-size:.7rem;color:var(--om-text-muted)">You can keep using the app while the map is built. This screen keeps the progress when you come back.</div>
  </div>
</template>
