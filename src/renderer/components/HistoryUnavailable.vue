<script setup>
// "History unavailable" panel (epic 3 FR-023), shared by the Hotspots
// inspector timeline and the Files History tab. The copy comes from
// historyUnavailable() in src/renderer/lib/historyModel.js.
import { HISTORY_UNAVAILABLE } from '../lib/historyModel.js';

defineProps({
  reason: { type: String, default: '' },
  title: { type: String, default: HISTORY_UNAVAILABLE },
  compact: { type: Boolean, default: false },
});
</script>

<template>
  <div data-history-unavailable :style="{ display: 'flex', flexDirection: 'column', alignItems: compact ? 'flex-start' : 'center', gap: '6px', padding: compact ? '4px 0' : '28px 12px', textAlign: compact ? 'left' : 'center' }">
    <span v-if="!compact" class="mdi mdi-source-commit" style="font-size:1.4rem;color:var(--om-text-placeholder)"></span>
    <span :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: compact ? '.74rem' : '.8rem', fontWeight: 500, color: 'var(--om-text-strong)' }"><span v-if="compact" class="mdi mdi-source-commit" style="color:var(--om-text-muted)"></span>{{ title }}</span>
    <span v-if="reason" style="font-size:.7rem;color:var(--om-text-muted);line-height:1.5;text-wrap:pretty">{{ reason }}</span>
  </div>
</template>
