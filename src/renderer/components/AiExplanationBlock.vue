<script setup>
// The AI block (epic 12 NFR-021) for one explanation: idle shows a Generate
// action, loading a spinner, result the sanitised Markdown answer labelled
// AI with provider · model · commit · date and Regenerate, and error an inline
// message (guard block, cancel, provider failure) with a retry. The view comes
// from lib/aiExplanationModel.js (aiBlockView); file chips emit open-file.
import AskMarkdown from './AskMarkdown.vue';

defineProps({
  view: { type: Object, required: true },
  title: { type: String, required: true },
  idleText: { type: String, default: '' },
  loadingText: { type: String, default: 'Generating…' },
});
const emit = defineEmits(['generate', 'open-file']);

const ERROR_ICON = { blocked: 'mdi-shield-alert-outline', cancelled: 'mdi-cancel', failed: 'mdi-alert-circle-outline' };
</script>

<template>
  <div data-ai :data-phase="view.phase" style="border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:8px;min-width:0">
    <div style="display:flex;align-items:center;gap:8px">
      <span style="display:flex;align-items:center;gap:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai);margin-right:auto"><span class="mdi mdi-creation"></span>{{ title }} · {{ view.label }}</span>
      <button v-if="view.phase === 'result' || (view.phase === 'error' && view.meta)" data-ai-regenerate :disabled="!view.canGenerate" title="Replace this with a new AI answer" @click="emit('generate')" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;color:var(--ai);font-family:inherit;font-size:.66rem;cursor:pointer;padding:0"><span class="mdi mdi-refresh"></span>Regenerate</button>
    </div>

    <template v-if="view.phase === 'loading'">
      <div data-ai-loading style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>{{ loadingText }}</div>
    </template>

    <template v-if="view.meta && view.phase !== 'loading'">
      <div data-ai-result><AskMarkdown :text="view.body" /></div>
      <div v-if="view.files.length" style="display:flex;flex-wrap:wrap;gap:4px">
        <button v-for="f in view.files" :key="f.path" data-ai-file :data-path="f.path" :title="`Open ${f.path} in Files`" @click="emit('open-file', f.path)" style="display:flex;align-items:center;gap:4px;border:1px solid var(--om-border);background:var(--om-inset);color:var(--om-text-value);border-radius:4px;padding:2px 6px;font-family:var(--font-mono);font-size:.64rem;cursor:pointer;max-width:100%"><span class="mdi mdi-file-outline"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ f.name }}</span></button>
      </div>
      <span data-ai-meta :title="view.meta.text" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ view.meta.text }}</span>
    </template>

    <div v-if="view.error" data-ai-error :data-kind="view.error.kind" role="alert" style="display:flex;gap:6px;align-items:flex-start;font-size:.72rem;line-height:1.45;color:var(--om-text)">
      <span :class="'mdi ' + ERROR_ICON[view.error.kind]" :style="{ color: view.error.kind === 'cancelled' ? 'var(--om-text-muted)' : 'var(--om-danger)', marginTop: '1px' }"></span>
      <span style="display:flex;flex-direction:column;gap:1px;min-width:0"><span style="font-weight:600">{{ view.error.title }}</span><span style="color:var(--om-text-muted);overflow-wrap:anywhere">{{ view.error.message }}</span></span>
    </div>

    <template v-if="!view.meta && view.phase !== 'loading'">
      <span v-if="idleText && view.phase === 'idle'" style="font-size:.72rem;line-height:1.5;color:var(--om-text-muted);text-wrap:pretty">{{ idleText }}</span>
      <button data-ai-generate :disabled="!view.canGenerate" @click="emit('generate')" style="align-self:flex-start;display:flex;align-items:center;gap:6px;padding:6px 12px;border-radius:6px;border:1px solid var(--ai-line);background:transparent;color:var(--ai);font-family:inherit;font-size:.74rem;font-weight:500;cursor:pointer"><span class="mdi mdi-creation"></span>{{ view.action }}</button>
    </template>
  </div>
</template>
