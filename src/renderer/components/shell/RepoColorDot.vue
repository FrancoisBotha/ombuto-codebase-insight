<script setup>
// A repo's title bar colour as an 8px dot left of its name (epic 33 FR-191,
// REPSET-004): the sidebar switcher and the Welcome recent list. Nothing
// renders for a repo without a colour.
defineProps({
  /** A swatch hex, or null for no colour. */
  color: { type: String, default: null },
});
</script>

<template>
  <span v-if="color" data-repo-dot aria-hidden="true" :style="{ width: '8px', height: '8px', borderRadius: '50%', background: color, flexShrink: 0, display: 'inline-block' }"></span>
</template>
