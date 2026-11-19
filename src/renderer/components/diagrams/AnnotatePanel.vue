<script setup>
// The Annotate side panel (AIDIAG-006, epic 18 FR-125): an AI caption and
// notes on up to MAX_ANNOTATION_NOTES elements of a computed diagram, beside
// it. The computed diagram itself is never changed: the panel only reads its
// model to name each note's element. With the notice strip, progress with
// Cancel, and Regenerate. Model-written text is plain text (NFR-036).
import { computed } from 'vue';
import { annotationView } from '../../lib/aiDiagramModel.js';
import AiNoticeStrip from './AiNoticeStrip.vue';
import AiDiagramProgress from './AiDiagramProgress.vue';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** The computed diagram model (read only). */
  model: { type: Object, default: null },
  /** The stored annotation, or null. */
  result: { type: Object, default: null },
  /** The run for this annotation, or null. */
  run: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  badge: { type: Object, default: null },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'generate', 'cancel', 'sent', 'dismiss']);

const view = computed(() => (props.result ? annotationView(props.result, props.model) : null));
const running = computed(() => props.run && (props.run.status === 'starting' || props.run.status === 'running'));
</script>

<template>
  <aside data-test="dg-annotate-panel" data-ai style="width:300px;flex-shrink:0;border-left:1px solid var(--ai-line);background:var(--om-surface);display:flex;flex-direction:column;min-height:0">
    <div style="display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--om-border)">
      <span class="mdi mdi-creation" style="color:var(--ai)"></span>
      <span style="flex:1;font-size:.84rem;font-weight:600;color:var(--om-text-strong)">Annotations</span>
      <button class="om-ghost-icon" data-test="dg-annotate-close" title="Close annotations" aria-label="Close annotations" style="color:var(--om-text-muted)" @click="emit('close')"><span class="mdi mdi-close"></span></button>
    </div>
    <div style="flex:1;overflow:auto;padding:12px;display:flex;flex-direction:column;gap:12px">
      <AiDiagramProgress v-if="run" :run="run" @cancel="emit('cancel')" @retry="emit('generate')" @dismiss="emit('dismiss')" />
      <div v-if="loading && !result && !running" style="font-size:.74rem;color:var(--om-text-muted)">Loading annotations…</div>
      <template v-if="view && !running">
        <AiNoticeStrip :result="result" :badge="badge" :busy="busy" compact @regenerate="emit('generate')" @sent="(id) => emit('sent', id)" />
        <p data-test="dg-annotate-caption" style="margin:0;font-size:.8rem;line-height:1.55;color:var(--om-text-strong);white-space:pre-wrap">{{ view.caption }}</p>
        <div v-if="view.notes.length" style="display:flex;flex-direction:column;gap:8px">
          <div v-for="n in view.notes" :key="n.key" data-test="dg-annotate-note" :data-target="n.target" style="display:flex;flex-direction:column;gap:3px;padding:8px 10px;border:1px solid var(--om-border);border-radius:6px;background:var(--om-card)">
            <span data-test="dg-annotate-target" style="font-family:var(--font-mono);font-size:.66rem;color:var(--ai);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="n.targetLabel">{{ n.targetLabel }}</span>
            <span data-test="dg-annotate-text" style="font-size:.74rem;line-height:1.5;color:var(--om-text-value);white-space:pre-wrap">{{ n.note }}</span>
          </div>
        </div>
        <div><OmButton data-test="dg-annotate-regenerate" variant="secondary" icon="refresh" :disabled="busy" @click="emit('generate')">Regenerate</OmButton></div>
      </template>
      <div v-else-if="!loading && !run" data-test="dg-annotate-empty" style="display:flex;flex-direction:column;gap:8px;font-size:.74rem;color:var(--om-text-muted)">
        <span>No annotations for this diagram yet. The AI writes a caption and notes on its elements; the diagram itself is not changed.</span>
        <div><OmButton data-test="dg-annotate-generate" variant="primary" icon="creation" :disabled="busy" @click="emit('generate')">Annotate</OmButton></div>
      </div>
    </div>
  </aside>
</template>
