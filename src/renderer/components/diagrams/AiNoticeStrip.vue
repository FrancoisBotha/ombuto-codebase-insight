<script setup>
// The indigo notice strip on an AI-assisted diagram (AIDIAG-006, epic 18 §6,
// FR-121, FR-126, FR-127): "Structure traced from code; labels and grouping
// written by <model>. Check against source before sharing.", plus "N items
// dropped by validation" and "out of date" with Regenerate when they apply.
// Question diagrams show their citations as Ask chips; the privacy badge and
// the Guard bypassed chip follow main's privacy mode as in Ask, and a guarded
// (remote) result links to Settings → What was sent.
// Every model-written string is rendered by text interpolation (NFR-036).
import { computed } from 'vue';
import { aiNotice, aiCitationChips } from '../../lib/aiDiagramModel.js';

const props = defineProps({
  /** A stored AI result (diagrams:getAi / the done event). */
  result: { type: Object, required: true },
  /** privacyBadge(...) of the active privacy mode, or null. */
  badge: { type: Object, default: null },
  /** Show the citations row (question diagrams). */
  citations: { type: Boolean, default: false },
  /** Regenerate is disabled while another run is going. */
  busy: { type: Boolean, default: false },
  compact: { type: Boolean, default: false },
});
const emit = defineEmits(['regenerate', 'sent', 'cite']);

const notice = computed(() => aiNotice(props.result));
const chips = computed(() => (props.citations ? aiCitationChips(props.result) : []));
const sentId = computed(() => {
  const g = props.result?.guard;
  const id = g?.guardLogId ?? props.result?.guardLogId;
  return (g?.guarded || props.result?.guarded) && Number.isSafeInteger(id) && id > 0 ? id : null;
});
const chipStyle = 'display:flex;align-items:center;gap:4px;border:none;font-family:var(--font-mono);font-size:.66rem;padding:2px 8px;border-radius:999px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);cursor:pointer';
</script>

<template>
  <div data-test="dg-ai-notice" data-ai :style="{ display: 'flex', flexDirection: 'column', gap: '6px', padding: compact ? '8px 10px' : '7px 16px', border: compact ? '1px dashed var(--ai-line)' : 'none', borderBottom: '1px solid var(--ai-line)', borderRadius: compact ? '6px' : '0', background: 'var(--ai-bg)', fontSize: '.72rem', color: 'var(--om-text-value)' }">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="mdi mdi-creation" style="color:var(--ai)"></span>
      <span style="font-weight:600;color:var(--ai)">AI-assisted</span>
      <span data-test="dg-ai-notice-text" style="flex:1;min-width:200px">{{ notice.text }}</span>
      <span v-if="notice.provider" data-test="dg-ai-provider" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ notice.provider }}</span>
    </div>
    <div v-if="notice.dropped || notice.outOfDate || badge || sentId" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span v-if="notice.dropped" data-test="dg-ai-dropped" style="display:flex;align-items:center;gap:4px;color:var(--om-tone-yellow-fg)"><span class="mdi mdi-filter-remove-outline"></span><span>{{ notice.dropped }}</span></span>
      <span v-if="notice.outOfDate" data-test="dg-ai-outdated" style="display:flex;align-items:center;gap:6px;color:var(--om-tone-yellow-fg)">
        <span class="mdi mdi-clock-alert-outline"></span><span>out of date: the code changed since this was generated</span>
        <button data-test="dg-ai-regenerate" class="om-btn om-btn--secondary" :disabled="busy" style="font-size:.68rem;padding:1px 9px" @click="emit('regenerate')">Regenerate</button>
      </span>
      <span v-if="badge" data-test="dg-ai-privacy" :title="badge.title" style="display:flex;align-items:center;gap:4px;font-size:.66rem;color:var(--om-text-muted)">
        <span :class="'mdi mdi-' + badge.icon" :style="{ color: badge.color }"></span>{{ badge.label }}
        <span v-if="badge.bypassed" data-test="dg-ai-bypassed" style="padding:0 6px;border-radius:3px;line-height:1.6;font-weight:600;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);border:1px solid var(--om-tone-yellow-border)">{{ badge.stateLabel }}</span>
      </span>
      <button v-if="sentId" data-test="dg-ai-sent" title="Open this request in Settings → What was sent" @click="emit('sent', sentId)" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline"><span class="mdi mdi-shield-search"></span>What was sent</button>
    </div>
    <div v-if="chips.length" data-test="dg-ai-citations" style="display:flex;flex-wrap:wrap;gap:5px;align-items:center">
      <span style="font-size:.64rem;color:var(--om-text-muted)">Cited lines:</span>
      <button v-for="c in chips" :key="c.key" data-test="dg-ai-cite" :data-valid="String(c.valid)" :title="c.tip" :style="chipStyle" @click="emit('cite', c)"><span class="mdi mdi-code-tags"></span>{{ c.label }}</button>
    </div>
  </div>
</template>
