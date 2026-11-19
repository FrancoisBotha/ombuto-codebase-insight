<script setup>
// One Ask answer as an AI block (epic 10 FR-064, FR-065; epic 16 FR-103,
// FR-104). The eyebrow names the provider and model and carries the
// retrieval-mode chip; snippets and citations found by the semantic leg show
// the "Found by meaning" marker; "Ask again with…" offers the other available
// modes. views/AskView.vue builds the view model (see `msgs` there) and lays
// re-runs out side by side.
import AskMarkdown from './AskMarkdown.vue';
import { SEMANTIC_MARKER } from '../lib/askModel.js';

defineProps({
  m: { type: Object, required: true },
  /** Inside a side-by-side comparison: take the column's full width. */
  compare: { type: Boolean, default: false },
});
const emit = defineEmits(['sent', 'again', 'snippet']);
const marker = SEMANTIC_MARKER;
</script>

<template>
  <div data-test="ask-answer" data-ai :data-status="m.status" :data-mode="m.retrievalMode" :style="{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: compare ? 'none' : '92%', minWidth: 0, padding: '12px 14px', border: '1px dashed var(--ai-line)', background: 'var(--ai-bg)', borderRadius: '8px' }">
    <span data-test="ask-eyebrow" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)">
      <span style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-creation"></span>AI answer</span>
      <span v-if="m.source.provider" data-test="ask-eyebrow-provider" style="font-weight:500;color:var(--om-text-muted)">· {{ m.source.provider }}</span>
      <span v-if="m.source.model" data-test="ask-eyebrow-model" style="font-weight:500;text-transform:none;letter-spacing:0;font-family:var(--font-mono);color:var(--om-text-muted)">· {{ m.source.model }}</span>
      <span data-test="ask-mode-chip" :data-mode="m.retrievalMode" title="The retrieval mode this answer used" style="font-family:var(--font-mono);font-size:.6rem;font-weight:500;text-transform:none;letter-spacing:0;padding:1px 7px;border-radius:999px;border:1px solid var(--ai-line);color:var(--ai)">{{ m.modeLabel }}</span>
    </span>
    <div v-if="m.streaming && m.steps.length" data-test="ask-thinking" style="display:flex;flex-direction:column;gap:6px">
      <div v-for="s in m.steps" :key="s.key" data-test="ask-step" :data-state="s.state" :data-step="s.step" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.step === 'lexical_fallback' ? 'mdi-information-outline' : s.state === 'done' ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ s.label }}</div>
    </div>
    <div v-else-if="m.streaming" data-test="ask-thinking" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
    <span v-if="!m.streaming && m.fallback" style="display:flex;align-items:center;gap:6px;font-size:.68rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span><span data-test="ask-fallback">{{ m.fallback }}</span></span>
    <AskMarkdown v-if="m.text" :text="m.text" />
    <span v-if="m.stopped" style="font-size:.68rem;color:var(--om-text-muted)"><span class="mdi mdi-stop-circle-outline"></span> Stopped — this partial answer was not saved.</span>
    <div v-if="m.chips.length" style="display:flex;flex-wrap:wrap;gap:5px">
      <button v-for="c in m.chips" :key="c.key" data-test="ask-cite" :data-valid="String(c.valid)" :data-semantic="String(c.semantic)" :title="c.tip" :style="c.style" @click="c.pick"><span :class="'mdi ' + (c.valid ? 'mdi-code-tags' : 'mdi-alert-circle-outline')"></span>{{ c.label }}<span v-if="c.semantic" data-test="ask-semantic-marker" :class="'mdi ' + marker.icon" :title="marker.tip" :aria-label="marker.tip"></span></button>
    </div>
    <details v-if="m.snippetRows.length" data-test="ask-snippets" style="font-size:.66rem;color:var(--om-text-muted)">
      <summary style="cursor:pointer">{{ m.snippetRows.length }} {{ m.snippetRows.length === 1 ? 'snippet' : 'snippets' }} read</summary>
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px">
        <button v-for="s in m.snippetRows" :key="s.key" data-test="ask-snippet" :data-semantic="String(s.semantic)" :title="s.tip" @click="emit('snippet', s)" style="display:flex;align-items:center;gap:4px;border:1px solid var(--om-border);background:transparent;font-family:var(--font-mono);font-size:.62rem;padding:1px 7px;border-radius:999px;color:var(--om-text-label);cursor:pointer">{{ s.label }}<span v-if="s.semantic" data-test="ask-semantic-marker" :class="'mdi ' + marker.icon" :title="marker.tip" :aria-label="marker.tip" style="color:var(--ai)"></span></button>
      </div>
    </details>
    <div v-if="m.foot || m.sentLogId || m.again.length" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span v-if="m.foot" data-test="ask-footer" style="font-size:.62rem;color:var(--om-text-muted)">{{ m.foot }} · verify before acting</span>
      <button v-if="m.sentLogId" data-test="ask-what-was-sent" title="Open this request in Settings → What was sent" @click="emit('sent', m.sentLogId)" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.62rem;color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline"><span class="mdi mdi-shield-search"></span>What was sent</button>
      <span v-if="m.again.length" data-test="ask-again-row" style="display:flex;align-items:center;gap:5px;font-size:.62rem;color:var(--om-text-muted)">
        <span class="mdi mdi-compare-horizontal"></span>Ask again with…
        <button v-for="o in m.again" :key="o.mode" data-test="ask-again" :data-mode="o.mode" :title="'Re-run this question with ' + o.label + ' retrieval and compare the answers side by side'" @click="emit('again', o.mode)" style="border:1px solid var(--om-border);background:transparent;font-family:inherit;font-size:.62rem;padding:1px 8px;border-radius:999px;color:var(--om-text-label);cursor:pointer">{{ o.label }}</button>
      </span>
    </div>
  </div>
</template>
