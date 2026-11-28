<script setup>
// Assumptions & scoring (XLAP-029, epic 41 §3.7a, FR-219): the help panel's
// About tab in place of the screen's help (helpStore.topic 'assumptions').
// Everything comes from the shared model (src/shared/help/assumptionsHelp.js),
// which reads the generated assumption register and the metric glossary:
//   - the health score and a card per sub-score, and a card per Code Quality
//     part: weight, limit, formula, what counts, what does not, input assumptions;
//   - the scoring-method history, the weights_version in use first;
//   - the whole register grouped by area, then by topic.
// Reached from Code Quality, Overview and each score bar (requestOpenAssumptions);
// helpStore.assumptionsFocus scrolls to an anchor: 'health', 'quality',
// 'history', a card (`health.<key>`, `quality.<part>`) or a register entry id.
import { computed, nextTick, ref, watch } from 'vue';
import { useHelpStore } from '../../stores/helpStore.js';
import { assumptionsHelp } from '../../../shared/help/assumptionsHelp.js';

defineProps({
  /** The current screen's title, for "Back to … help". */
  screenTitle: { type: String, default: '' },
});

const help = useHelpStore();
const root = ref(null);
const model = assumptionsHelp();

const FIELDS = Object.freeze([
  ['weight', 'Weight'],
  ['limit', 'Limit'],
  ['formula', 'Formula'],
  ['counts', 'What counts'],
  ['notCounted', 'What does not count'],
  ['inputs', 'Input assumptions'],
]);

const focusId = computed(() => help.assumptionsFocus?.id ?? null);
const list = (v) => (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x !== '');

watch(
  () => help.assumptionsFocus?.key,
  async () => {
    const id = focusId.value;
    await nextTick();
    if (!id || !root.value) return;
    const el = [...root.value.querySelectorAll('[data-assumptions-anchor]')].find((n) => n.getAttribute('data-assumptions-anchor') === id);
    if (!el) return;
    const details = el.closest('details');
    if (details) details.open = true;
    el.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  },
  { immediate: true, flush: 'post' },
);

const eyebrow = 'margin:0 0 6px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const cardStyle = (id) =>
  `padding:8px 10px;border-radius:6px;border:1px solid ${focusId.value === id ? 'var(--om-mint)' : 'var(--om-border)'};background:var(--om-bg);display:flex;flex-direction:column;gap:5px;scroll-margin-top:8px`;
const label = 'font-size:.62rem;font-weight:600;color:var(--om-text-muted)';
const text = 'font-size:.74rem;line-height:1.5;color:var(--om-text)';
const mono = 'font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);overflow-wrap:anywhere';
</script>

<template>
  <div ref="root" data-help-assumptions style="padding:14px 16px 24px;display:flex;flex-direction:column;gap:16px">
    <button
      type="button"
      data-assumptions-back
      @click="help.closeAssumptions()"
      style="align-self:flex-start;border:none;background:transparent;padding:0;font-family:inherit;font-size:.7rem;color:var(--om-mint);cursor:pointer"
    >‹ Back to {{ screenTitle || 'screen' }} help</button>
    <h2 data-help-title style="margin:0;font-size:.95rem;font-weight:600;color:var(--om-text-strong)">{{ model.title }}</h2>
    <p style="margin:0;font-size:.76rem;line-height:1.55;color:var(--om-text)">{{ model.intro }}</p>

    <section data-assumptions-anchor="health" style="display:flex;flex-direction:column;gap:8px;scroll-margin-top:8px">
      <h3 :style="eyebrow">Health score</h3>
      <span :style="mono">{{ model.health.formula }}</span>
      <span :style="text">{{ model.health.statement }}</span>
      <span :style="text">{{ model.health.notAnalysed }}</span>
      <div
        v-for="s in model.subscores"
        :key="s.key"
        :data-assumptions-card="s.anchor"
        :data-assumptions-anchor="s.anchor"
        :data-focused="String(focusId === s.anchor)"
        :style="cardStyle(s.anchor)"
      >
        <strong style="font-size:.8rem;color:var(--om-text-strong)">{{ s.label }}</strong>
        <div v-for="[f, name] in FIELDS" :key="f" :data-field="f" style="display:flex;flex-direction:column;gap:1px">
          <span :style="label">{{ name }}</span>
          <span v-for="(line, i) in list(s[f])" :key="i" :style="f === 'formula' ? mono : text">{{ line }}</span>
        </div>
      </div>
    </section>

    <section data-assumptions-anchor="quality" style="display:flex;flex-direction:column;gap:8px;scroll-margin-top:8px">
      <h3 :style="eyebrow">Code Quality score</h3>
      <div
        v-for="p in model.parts"
        :key="p.key"
        :data-assumptions-card="p.anchor"
        :data-assumptions-anchor="p.anchor"
        :data-focused="String(focusId === p.anchor)"
        :style="cardStyle(p.anchor)"
      >
        <strong style="font-size:.8rem;color:var(--om-text-strong)">{{ p.label }}</strong>
        <div v-for="[f, name] in FIELDS" :key="f" :data-field="f" style="display:flex;flex-direction:column;gap:1px">
          <span :style="label">{{ name }}</span>
          <span v-for="(line, i) in list(p[f])" :key="i" :style="f === 'formula' ? mono : text">{{ line }}</span>
        </div>
        <div v-if="p.points.length" data-field="points" style="display:flex;flex-direction:column;gap:1px">
          <span :style="label">Points</span>
          <span v-for="(line, i) in p.points" :key="i" :style="text">{{ line }}</span>
        </div>
      </div>
    </section>

    <section data-assumptions-history data-assumptions-anchor="history" style="display:flex;flex-direction:column;gap:8px;scroll-margin-top:8px">
      <h3 :style="eyebrow">Scoring method history</h3>
      <div v-for="v in model.history.versions" :key="v.version" :data-version="v.version" style="display:flex;flex-direction:column;gap:2px">
        <span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong)">{{ v.version }}<template v-if="v.current"> · in use</template></span>
        <span :style="text">{{ v.statement }}</span>
        <span style="font-size:.68rem;color:var(--om-text-muted)">{{ v.effect }}</span>
      </div>
    </section>

    <section
      v-for="a in model.areas"
      :key="a.area"
      :data-assumptions-area="a.area"
      style="display:flex;flex-direction:column;gap:6px"
    >
      <h3 :style="eyebrow">Register · {{ a.title }}</h3>
      <details v-for="g in a.groups" :key="g.title" style="border:1px solid var(--om-border);border-radius:6px;background:var(--om-bg);padding:6px 10px">
        <summary style="cursor:pointer;font-size:.74rem;font-weight:600;color:var(--om-text-strong)">{{ g.title }} <span style="font-family:var(--font-mono);font-weight:400;color:var(--om-text-muted)">{{ g.entries.length }}</span></summary>
        <div
          v-for="e in g.entries"
          :key="e.id"
          :data-assumption-id="e.id"
          :data-assumptions-anchor="e.id"
          :data-focused="String(focusId === e.id)"
          :style="{ padding: '6px 0', borderTop: '1px solid var(--om-border)', display: 'flex', flexDirection: 'column', gap: '2px', scrollMarginTop: '8px', outline: focusId === e.id ? '1px solid var(--om-mint)' : 'none' }"
        >
          <span :style="text">{{ e.statement }}</span>
          <span style="font-size:.68rem;line-height:1.45;color:var(--om-text-muted)">Why: {{ e.why }}</span>
          <span style="font-size:.68rem;line-height:1.45;color:var(--om-text-muted)">Effect: {{ e.effect }}</span>
          <span :style="mono">{{ e.id }} · {{ e.source }}</span>
        </div>
      </details>
    </section>
  </div>
</template>
