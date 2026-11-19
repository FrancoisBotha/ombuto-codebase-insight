<script setup>
// A small list-of-strings editor: chips with a remove button, plus an input
// that adds on Enter or "Add". Used for the OpenRouter allowed providers and
// the guard deny-list terms and paths (epic 11 FR-068, FR-071). The parent
// owns the list and saves it; this emits the whole new list.
import { ref } from 'vue';
import { addListItem, removeListItem } from '../../lib/remoteAiModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** Identifies the editor (data-list-editor). */
  name: { type: String, required: true },
  items: { type: Array, default: () => [] },
  placeholder: { type: String, default: '' },
  emptyText: { type: String, default: 'None.' },
  disabled: { type: Boolean, default: false },
  mono: { type: Boolean, default: false },
});
const emit = defineEmits(['change']);

const draft = ref('');

function add() {
  if (props.disabled) return;
  const next = addListItem(props.items, draft.value);
  draft.value = '';
  if (next) emit('change', next);
}
const remove = (item) => { if (!props.disabled) emit('change', removeListItem(props.items, item)); };
const onKeydown = (e) => { if (e.key === 'Enter') { e.preventDefault?.(); add(); } };
</script>

<template>
  <div :data-list-editor="name" style="display:flex;flex-direction:column;gap:8px">
    <div style="display:flex;flex-wrap:wrap;gap:6px;min-height:22px;align-items:center">
      <span v-for="item in items" :key="item" :data-list-item="item" :style="{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px 2px 9px', borderRadius: '999px', background: 'var(--om-card-raised)', border: '1px solid var(--om-border)', fontSize: '.72rem', color: 'var(--om-text-strong)', fontFamily: mono ? 'var(--font-mono)' : 'inherit' }">
        {{ item }}
        <button data-list-remove class="om-ghost-icon" :disabled="disabled" :title="'Remove ' + item" :aria-label="'Remove ' + item" @click="remove(item)" style="color:var(--om-text-muted);font-size:.8rem;padding:0 2px"><span class="mdi mdi-close"></span></button>
      </span>
      <span v-if="!items.length" style="font-size:.72rem;color:var(--om-text-muted)">{{ emptyText }}</span>
    </div>
    <div style="display:flex;gap:8px;align-items:center">
      <input data-list-input class="om-input" v-model="draft" :placeholder="placeholder" :disabled="disabled" spellcheck="false" @keydown="onKeydown" :style="{ flex: 1, fontSize: '.76rem', fontFamily: mono ? 'var(--font-mono)' : 'inherit' }">
      <OmButton data-list-add variant="secondary" icon="plus" :disabled="disabled || !draft.trim()" @click="add">Add</OmButton>
    </div>
  </div>
</template>
