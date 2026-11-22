<script setup>
// The title bar colour swatch row (epic 33 FR-191, REPSET-004): "none" (the
// default title bar) and every SETTINGS_SWATCHES colour, with the ring style
// Settings → Appearance used. Moved here from SettingsView when the colour
// became per repository; Repository Settings → Appearance shows it.
import { computed } from 'vue';
import { SETTINGS_SWATCHES } from '../../../shared/settings/titleBarSwatches.js';

const props = defineProps({
  /** The selected colour (a swatch hex), or null for none. */
  modelValue: { type: String, default: null },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['pick']);

const RING = '0 0 0 2px var(--om-card), 0 0 0 4px var(--om-text-strong)';
const swatches = computed(() => SETTINGS_SWATCHES.map((c) => ({ c, ring: props.modelValue === c ? RING : 'none' })));
const noneRing = computed(() => (!props.modelValue ? RING : 'none'));
const pick = (color) => {
  if (!props.disabled) emit('pick', color);
};
</script>

<template>
  <div data-tb-swatches style="display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end" :style="{ opacity: disabled ? 0.5 : 1 }">
    <button data-tb-swatch-none type="button" @click="pick(null)" title="Default" aria-label="No colour (default title bar)" :aria-pressed="String(!modelValue)" :disabled="disabled" :style="{ width: '26px', height: '26px', borderRadius: '4px', border: '1px dashed var(--om-gray-400)', background: 'transparent', color: 'var(--om-text-muted)', cursor: disabled ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: noneRing }"><span class="mdi mdi-close"></span></button>
    <button v-for="s in swatches" :key="s.c" :data-tb-swatch="s.c" type="button" @click="pick(s.c)" :title="s.c" :aria-label="'Title bar colour ' + s.c" :aria-pressed="String(modelValue === s.c)" :disabled="disabled" v-hover="'transform:scale(1.08)'" :style="{ width: '26px', height: '26px', borderRadius: '4px', border: 'none', background: s.c, cursor: disabled ? 'not-allowed' : 'pointer', boxShadow: s.ring, transition: 'transform .12s' }"></button>
  </div>
</template>
