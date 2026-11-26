<script setup>
// Confirmation before a Markdown external link opens in the system browser
// (epic 28 FR-172 §6, MDPRV-005). An in-app dialog, never window.confirm. It
// names the full URL as text; Open emits `confirm`, Cancel or Esc `cancel`.
// Optional title and slots let database confirmations reuse this dialog shell.
import { onMounted, ref } from 'vue';
import OmButton from './ds/OmButton.vue';

defineProps({
  /** The full http, https or mailto URL. */
  url: { type: String, default: '' },
  title: { type: String, default: 'Open this link in your browser?' },
});
const emit = defineEmits(['confirm', 'cancel']);

const box = ref(null);
onMounted(() => box.value?.focus?.());
function onKey(e) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    emit('cancel');
  }
}
</script>

<template>
  <div style="position:fixed;inset:0;z-index:1250;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px" @click.self="emit('cancel')">
    <div ref="box" data-test="fl-ext-dialog" role="dialog" aria-modal="true" aria-labelledby="fl-ext-title" tabindex="-1" @keydown="onKey"
      style="width:520px;max-width:100%;background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;outline:none">
      <div style="padding:14px 18px;border-bottom:1px solid var(--om-border);display:flex;align-items:center;gap:8px">
        <span class="mdi mdi-open-in-new" aria-hidden="true" style="color:var(--om-text-muted)"></span>
        <span id="fl-ext-title" style="font-size:.9rem;font-weight:600;color:var(--om-text-strong)">{{ title }}</span>
      </div>
      <div style="padding:14px 18px;display:flex;flex-direction:column;gap:8px;font-size:.76rem;line-height:1.45;color:var(--om-text)">
        <slot>
          <span>This link points outside the app. It opens in your system browser or mail app:</span>
          <span data-test="fl-ext-url" style="font-family:var(--font-mono);font-size:.74rem;padding:6px 8px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border);color:var(--om-text-strong);overflow-wrap:anywhere;user-select:text">{{ url }}</span>
        </slot>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--om-border)">
        <slot name="actions">
          <OmButton data-test="fl-ext-cancel" variant="secondary" @click="emit('cancel')">Cancel</OmButton>
          <OmButton data-test="fl-ext-open" variant="primary" @click="emit('confirm')">Open link</OmButton>
        </slot>
      </div>
    </div>
  </div>
</template>
