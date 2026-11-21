<script setup>
// The "AI" / "computed" tag on Code Map column headers and values (epic 26
// FR-165): model text and Insight's computed facts are labelled apart.
const props = defineProps({ kind: { type: String, required: true } });
const TITLES = {
  ai: 'Written by the AI model (plain text, not checked beyond validation).',
  computed: 'Computed by Insight from static analysis of the analysed commit, not by the model.',
};
</script>

<template>
  <span :data-cm-tag="props.kind" :title="TITLES[props.kind]"
    :style="{ marginLeft: '4px', padding: '0 4px', borderRadius: '3px', fontSize: '.58rem', fontWeight: 600, letterSpacing: '.3px', textTransform: 'none', verticalAlign: 'middle',
      color: props.kind === 'ai' ? 'var(--om-tone-yellow-fg)' : 'var(--om-mint)',
      border: '1px solid ' + (props.kind === 'ai' ? 'var(--om-tone-yellow-border)' : 'var(--om-mint)') }">{{ props.kind === 'ai' ? 'AI' : 'computed' }}</span>
</template>
