<script>
// Unknown ids already warned about (one warning per id per session).
const warned = new Set();
</script>

<script setup>
// Metric tooltip (epic 21 HELP-003, FR-148): wraps a metric label, column
// header, sub-score or score in an OmTooltip filled from the metric glossary
// (src/shared/help/metrics.json, read through glossary.js so the tooltip,
// the help panel and the help chatbot never disagree).
//
// Layout (epic 21 §6): name (bold), short text, an optional screen `note`
// (HELP-004: e.g. the health score's weights_version), a muted "Computed from …"
// line, the band of the current `value` when the glossary colours the
// metric, and "More in help ›". The link emits `open-help` (metric id) and
// sends the window-wide OPEN_HELP_EVENT (lib/helpEvents.js) that the help
// panel (HELP-006) listens for.
//
// An unknown metric id renders the anchor alone, with no tooltip, and logs a
// dev warning. It never throws.
import { computed } from 'vue';
import OmTooltip from './OmTooltip.vue';
import { getMetric, bandIn } from '../../../shared/help/glossary.js';
import { requestOpenHelp } from '../../lib/helpEvents.js';

const props = defineProps({
  /** Glossary metric id. */
  metric: { type: String, default: '' },
  /** The value shown next to the anchor, for the band line. */
  value: { type: [Number, String], default: null },
  placement: { type: String, default: 'top' },
  /**
   * Screen-specific context shown as a muted line under the glossary text
   * (HELP-004), e.g. the health score's provisional / weights_version line.
   */
  note: { type: String, default: '' },
});
const emit = defineEmits(['open-help']);

function lookup(id) {
  try {
    return typeof id === 'string' && id ? getMetric(id) : null;
  } catch {
    return null;
  }
}

const entry = computed(() => {
  const m = lookup(props.metric);
  if (!m && import.meta.env?.DEV !== false && !warned.has(String(props.metric))) {
    warned.add(String(props.metric));
    console.warn(`[MetricTip] unknown metric id "${props.metric}": no glossary entry in src/shared/help/metrics.json`);
  }
  return m;
});

const numericValue = computed(() => {
  const v = props.value;
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
});

const band = computed(() => {
  const m = entry.value;
  if (!m || !Array.isArray(m.thresholds) || m.thresholds.length === 0 || numericValue.value === null) return null;
  return bandIn(m.thresholds, numericValue.value);
});

const computedFrom = computed(() => (Array.isArray(entry.value?.computedFrom) ? entry.value.computedFrom.join(', ') : ''));

function openHelp() {
  const id = entry.value?.id;
  if (!id) return;
  emit('open-help', id);
  requestOpenHelp(id);
}
</script>

<template>
  <OmTooltip v-if="entry" :placement="placement">
    <slot>{{ entry.name }}</slot>
    <template #content>
      <!-- click.stop: tips sit inside clickable rows; using the tooltip must not trigger the row. -->
      <span class="om-metric-tip" @click.stop>
        <strong class="om-metric-tip__name">{{ entry.name }}</strong>
        <span class="om-metric-tip__short">{{ entry.short }}</span>
        <span v-if="note" class="om-metric-tip__note">{{ note }}</span>
        <span v-if="computedFrom" class="om-metric-tip__computed">Computed from {{ computedFrom }}</span>
        <span v-if="band" class="om-metric-tip__band">Current value {{ props.value }}: <span :class="['om-badge', 'om-badge--flag', 'om-tone-' + (band.tone || 'neutral')]">{{ band.label }}</span></span>
        <button type="button" class="om-metric-tip__more" @click="openHelp">More in help ›</button>
      </span>
    </template>
  </OmTooltip>
  <slot v-else />
</template>
