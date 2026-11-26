<script setup>
// Side-by-side comparison of one stored duplication pair (DUPACC-007, epic
// 38). Draws what src/renderer/lib/duplicationReview.js comparisonView built
// from the verified pair evidence: the stored source of both sides at the
// analysed revision, the matched region and the changed identifiers and
// literals marked, each side's line span apart from the shared token size,
// and every cap. The pair selector lists the group's stored pairs; picking
// one asks the parent for that pair only. "Open in Files" keeps the usual
// jump-to-file navigation. No IPC here: the parent fetches and keeps answers.
import OmBadge from '../ds/OmBadge.vue';

defineProps({
  /** The clone row (qualityModel cloneRows): its pairs feed the selector. */
  row: { type: Object, required: true },
  /** The selected pair's evidence id, or null for the group's first pair. */
  evidenceId: { type: Number, default: null },
  /** 'loading' | 'loaded' | 'error' for the selected pair. */
  status: { type: String, default: 'loading' },
  /** comparisonView(...) of the selected pair once loaded. */
  view: { type: Object, default: null },
});
const emit = defineEmits(['select', 'retry', 'close', 'open']);

/** Background of each mark: none of them is a severity colour. */
const MARK_BG = {
  none: 'transparent',
  match: 'var(--om-tone-neutral-bg)',
  identifier: 'var(--om-tone-blue-bg)',
  literal: 'var(--om-tone-eval-bg)',
  changed: 'var(--om-tone-orange-bg)',
};
const onSelect = (e) => emit('select', Number(e.target.value));
</script>

<template>
  <div data-test="q-compare-panel" style="border-top:1px solid var(--om-border);background:var(--om-inset);padding:10px 16px 12px;display:flex;flex-direction:column;gap:8px;font-size:.72rem">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span style="font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Compare</span>
      <label v-if="row.pairs.length" style="display:flex;align-items:center;gap:6px;color:var(--om-text-muted)">
        <span>Reference {{ view?.state === 'ready' ? view.sides[0].name : row.referenceName ?? '' }} with instance</span>
        <select data-test="q-compare-select" :value="String(evidenceId ?? row.pairs[0].evidenceId)" @change="onSelect" style="font-family:var(--font-mono);font-size:.7rem;background:var(--om-card);color:var(--om-text-strong);border:1px solid var(--om-border);border-radius:4px;padding:1px 4px">
          <option v-for="p in row.pairs" :key="p.evidenceId" :value="String(p.evidenceId)">{{ p.label }}</option>
        </select>
      </label>
      <template v-if="status === 'loaded' && view?.state === 'ready'">
        <span data-test="q-compare-kind"><OmBadge kind="flag" :tone="view.tone">{{ view.kindLabel }}</OmBadge></span>
        <span data-test="q-compare-size" style="font-family:var(--font-mono);color:var(--om-text-value)">{{ view.sharedLabel }}</span>
        <span v-if="view.similarity" data-test="q-compare-sim" style="font-family:var(--font-mono);color:var(--om-text-value)">{{ view.similarity.label }}</span>
      </template>
      <button data-test="q-compare-close" type="button" @click="emit('close')" title="Close the comparison" style="margin-left:auto;border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-text-muted);cursor:pointer"><span class="mdi mdi-close" aria-hidden="true"></span> Close</button>
    </div>

    <div v-if="!row.pairs.length" data-test="q-compare-nopair" style="color:var(--om-text-muted)">This group has no stored anchor/member pair to compare. Its evidence is unavailable; open a location in Files instead.</div>
    <div v-else-if="status === 'loading'" data-test="q-compare-loading" role="status" aria-busy="true" style="display:flex;align-items:center;gap:6px;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" aria-hidden="true" style="color:var(--om-teal)"></span>Loading the stored pair…</div>
    <div v-else-if="status === 'error' || !view || view.state === 'error'" data-test="q-compare-error" role="alert" style="display:flex;align-items:center;gap:10px;color:var(--om-text-muted)">
      <span class="mdi mdi-alert-circle-outline" aria-hidden="true" style="color:var(--om-warning)"></span><span>Couldn’t load this pair.</span>
      <button data-test="q-compare-retry" type="button" @click="emit('retry')" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.68rem;padding:2px 10px;border-radius:6px;cursor:pointer">Retry</button>
    </div>
    <div v-else-if="view.state !== 'ready'" data-test="q-compare-message" style="color:var(--om-text-muted)">{{ view.message }}</div>

    <template v-else>
      <div data-test="q-compare-explain" style="color:var(--om-text-muted);line-height:1.45">{{ view.explanation }}</div>
      <div v-if="view.similarity" data-test="q-compare-sim-text" style="color:var(--om-text-muted);line-height:1.45"><span style="font-weight:600;color:var(--om-text-value)">{{ view.similarity.label }}:</span> {{ view.similarity.text }}</div>
      <div data-test="q-compare-revision" style="font-size:.64rem;color:var(--om-text-muted)"><span class="mdi mdi-source-commit" aria-hidden="true"></span> {{ view.revisionNote }}</div>
      <div v-if="view.tokens.note" data-test="q-compare-notes" style="font-size:.66rem;color:var(--om-text-muted)">{{ view.tokens.note }}</div>
      <div v-if="view.identifierChanges.items.length || view.literalChanges.items.length" data-test="q-compare-changes" style="display:flex;flex-wrap:wrap;gap:4px 14px;font-size:.66rem;color:var(--om-text-muted)">
        <span v-if="view.identifierChanges.items.length">Renamed identifiers: <span style="font-family:var(--font-mono);color:var(--om-text-value)">{{ view.identifierChanges.items.join(', ') }}</span><template v-if="view.identifierChanges.note"> ({{ view.identifierChanges.note }})</template></span>
        <span v-if="view.literalChanges.items.length">Changed literals: <span style="font-family:var(--font-mono);color:var(--om-text-value)">{{ view.literalChanges.items.join(', ') }}</span><template v-if="view.literalChanges.note"> ({{ view.literalChanges.note }})</template></span>
      </div>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px">
        <div v-for="s in view.sides" :key="s.role" data-test="q-compare-side" :data-role="s.role" style="min-width:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;overflow:hidden;display:flex;flex-direction:column">
          <div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--om-border)">
            <div style="min-width:0;display:flex;flex-direction:column;margin-right:auto">
              <span :title="s.path" style="font-family:var(--font-mono);color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ s.name }}</span>
              <span style="font-size:.6rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ s.label }} · {{ s.dir }} · blob {{ s.blobShort }}</span>
            </div>
            <span data-test="q-compare-span" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);white-space:nowrap">{{ s.span }}</span>
            <button data-test="q-compare-open" type="button" :title="`Open ${s.path} in Files`" @click="emit('open', s.open)" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-mint);cursor:pointer;white-space:nowrap"><span class="mdi mdi-open-in-app" aria-hidden="true"></span> Open in Files</button>
          </div>
          <div v-if="!s.available" data-test="q-compare-unavailable" style="padding:10px;color:var(--om-text-muted)">{{ s.unavailableText }}</div>
          <div v-else style="overflow:auto;max-height:420px;font-family:var(--font-mono);font-size:.68rem;line-height:1.5">
            <div v-for="l in s.lines" :key="l.n" style="display:flex;white-space:pre">
              <span data-test="q-compare-ln" style="flex-shrink:0;width:44px;padding-right:8px;text-align:right;color:var(--om-text-placeholder);user-select:none">{{ l.n }}</span>
              <span style="color:var(--om-text-value)"><span v-for="(g, k) in l.segments" :key="k" :data-mark="g.mark" :style="{ background: MARK_BG[g.mark], borderRadius: g.mark === 'none' || g.mark === 'match' ? '0' : '2px' }">{{ g.text }}</span></span>
            </div>
          </div>
          <div v-if="s.hiddenNote || s.truncated" style="padding:4px 10px;border-top:1px solid var(--om-border);font-size:.62rem;color:var(--om-text-muted)">{{ [s.truncated, s.hiddenNote].filter(Boolean).join(' ') }}</div>
        </div>
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 12px;font-size:.6rem;color:var(--om-text-muted)">
        <span><span :style="{ background: MARK_BG.match, padding: '0 4px' }">matched region</span></span>
        <span><span :style="{ background: MARK_BG.identifier, padding: '0 4px', borderRadius: '2px' }">renamed identifier</span></span>
        <span><span :style="{ background: MARK_BG.literal, padding: '0 4px', borderRadius: '2px' }">changed literal</span></span>
        <span>Marks show how the stored tokens differ, not whether the code behaves the same.</span>
      </div>
    </template>
  </div>
</template>
