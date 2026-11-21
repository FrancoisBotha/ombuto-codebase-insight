<script setup>
// A path in the Code Map tabs (epic 26 FR-165): a button opening the file view
// when the text names a file or folder of the analysed tree, plain text
// otherwise. The view provides the tree's paths and the opener.
import { computed, inject } from 'vue';
import { pathTarget } from '../../lib/codemapTabsModel.js';

const props = defineProps({
  text: { type: String, default: '' },
  /** A line to open at, overriding a ":12" suffix. */
  line: { type: Number, default: null },
});
const sets = inject('codemapPaths', null);
const open = inject('codemapOpen', () => {});
const target = computed(() => {
  const t = pathTarget(props.text, sets?.value ?? null);
  if (t && t.kind === 'file' && Number.isInteger(props.line) && props.line >= 1) return { ...t, line: props.line };
  return t;
});
</script>

<template>
  <button v-if="target" type="button" data-cm-path :title="target.kind === 'dir' ? 'Open the folder in Files' : 'Open in Files'" @click="open(target)"
    style="border:none;background:transparent;padding:0;font-family:var(--font-mono);font-size:inherit;color:var(--om-mint);cursor:pointer;text-align:left;word-break:break-all">{{ text }}</button>
  <span v-else data-cm-path-text style="font-family:var(--font-mono);word-break:break-all">{{ text }}</span>
</template>
