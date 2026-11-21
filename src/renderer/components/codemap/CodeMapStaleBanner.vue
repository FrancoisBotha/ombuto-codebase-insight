<script setup>
// The stale banner (epic 26 CMAP-004, FR-166): the modules changed, added and
// removed since the latest map (CODEMAP_STALE), with "Update map", which opens
// the same warnings dialog in update mode.
import { computed } from 'vue';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** { changed, added, removed } module paths. */
  stale: { type: Object, required: true },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['update']);

const groups = computed(() =>
  [
    { key: 'changed', label: 'Changed', items: props.stale.changed ?? [] },
    { key: 'added', label: 'New', items: props.stale.added ?? [] },
    { key: 'removed', label: 'Removed', items: props.stale.removed ?? [] },
  ].filter((g) => g.items.length > 0),
);
</script>

<template>
  <div data-cm-stale style="display:flex;gap:10px;align-items:flex-start;padding:10px 14px;border-radius:8px;border:1px solid var(--om-tone-yellow-border);background:var(--om-tone-yellow-bg)">
    <span class="mdi mdi-update" aria-hidden="true" style="color:var(--om-tone-yellow-fg);font-size:1.05rem"></span>
    <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;font-size:.76rem;color:var(--om-text)">
      <span style="font-weight:600;color:var(--om-tone-yellow-fg)">Modules changed since this map</span>
      <div v-for="g in groups" :key="g.key" v-bind="{ ['data-cm-stale-' + g.key]: '' }" style="display:flex;gap:6px;flex-wrap:wrap;align-items:baseline">
        <span style="color:var(--om-text-muted)">{{ g.label }}:</span>
        <span v-for="m in g.items" :key="m" style="font-family:var(--font-mono);font-size:.72rem">{{ m }}</span>
      </div>
    </div>
    <OmButton data-cm-update variant="primary" icon="refresh" :disabled="disabled" @click="emit('update')">Update map</OmButton>
  </div>
</template>
