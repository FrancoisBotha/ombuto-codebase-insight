<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';

const props = defineProps({ modelValue: String, label: String, disabled: Boolean });
const emit = defineEmits(['update:modelValue']);
const host = ref(null);
let view;
onMounted(() => {
  view = new EditorView({ parent: host.value, state: EditorState.create({
    doc: props.modelValue,
    extensions: [history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': props.label }),
      EditorState.transactionFilter.of(tr => props.disabled && tr.docChanged && tr.isUserEvent('input') ? [] : tr),
      EditorView.updateListener.of(update => {
        if (update.docChanged) emit('update:modelValue', update.state.doc.toString());
      }),
      EditorView.theme({ '&': { backgroundColor: 'var(--om-card)', color: 'var(--om-text)' }, '.cm-content': { minHeight: '70px', fontFamily: 'var(--font-mono)' }, '&.cm-focused': { outline: '1px solid var(--om-mint)' } }),
    ],
  }) });
});
watch(() => props.modelValue, text => {
  if (view && view.state.doc.toString() !== text) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
});
onBeforeUnmount(() => view?.destroy());
</script>

<template><div ref="host" class="prompt-editor" :inert="disabled || undefined"></div></template>
