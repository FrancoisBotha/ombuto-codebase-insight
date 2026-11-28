<script setup>
// Help panel (epic 21 HELP-006, FR-144, FR-145): the collapsible right-hand
// column of the app shell, beside the current screen. A flex sibling of the
// screen, so it pushes the content rather than overlapping it; 340 px by
// default, resized by dragging its left edge within 280–560 px (saved on
// release). It follows the current screen and has two tabs:
//   - About this screen: the bundled help (src/shared/help/screens/<id>.md)
//     plus "Metrics on this screen" from the glossary. Needs no AI provider.
//   - Ask about this screen: the help chatbot (HELP-009, ./HelpChat.vue).
// MetricTip "More in help" (helpStore.openAt) lands here on About, scrolled to
// the metric; helpStore.openSection lands on a section or common question
// (EGRS-009: the External Service Calls "Why?" link). Styled like the Architecture / Diagrams inspector panels.
// XLAP-029: helpStore.openAssumptions shows Assumptions & scoring
// (./AssumptionsHelp.vue) on About in place of the screen's help; every screen's
// help links to it, and following the screen goes back to the screen's help.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useHelpStore } from '../../stores/helpStore.js';
import { screenHelp } from '../../lib/helpPanelModel.js';
import { HELP_PANEL_MAX_WIDTH, HELP_PANEL_MIN_WIDTH } from '../../../shared/help/helpPanel.js';
import AskMarkdown from '../AskMarkdown.vue';
import HelpChat from './HelpChat.vue';
import AssumptionsHelp from './AssumptionsHelp.vue';
import { ASSUMPTIONS_TOPIC, ASSUMPTIONS_TITLE } from '../../../shared/help/assumptionsHelp.js';

const store = useInsightStore();
const help = useHelpStore();
const body = ref(null);

const content = computed(() => screenHelp(store.scr, help.focus?.id ?? null));
const computedFrom = (m) => (Array.isArray(m.computedFrom) ? m.computedFrom.join(', ') : '');

// Following the screen: back to the top, and a focus from the last screen no longer applies.
watch(
  () => store.scr,
  () => {
    help.focus = null;
    help.sectionFocus = null;
    help.closeAssumptions();
    if (body.value) body.value.scrollTop = 0;
  },
);

/** A rendered help heading whose text is `id` (### headings inside a section). */
function sectionHeading(id) {
  const nodes = body.value?.querySelectorAll('[data-md="heading"]') ?? [];
  for (const n of nodes) if ((n.textContent || '').trim() === id) return n;
  return null;
}

// Section deep link (helpStore.openSection, EGRS-009): scroll to the section,
// or to the common question heading in it, and mark it (data-help-focused).
function clearSectionFocus() {
  for (const el of body.value?.querySelectorAll('[data-help-focused]') ?? []) {
    el.removeAttribute('data-help-focused');
    el.style.outline = '';
    el.style.outlineOffset = '';
    el.style.scrollMarginTop = '';
  }
}

function scrollToSection(section, question) {
  const root = body.value;
  if (!root) return;
  const sec = [...root.querySelectorAll('[data-help-section]')].find((el) => el.getAttribute('data-help-section') === section);
  if (!sec) return;
  const heading = question ? [...sec.querySelectorAll('[data-md="heading"]')].find((el) => el.textContent.trim() === question) : null;
  const target = heading ?? sec;
  target.setAttribute('data-help-focused', 'true');
  if (heading) {
    heading.style.outline = '1px solid var(--om-mint)';
    heading.style.outlineOffset = '3px';
    heading.style.scrollMarginTop = '8px';
  }
  target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
}

// Deep link: scroll to the focused metric, section or heading once rendered.
watch(
  () => [help.focus?.key, help.sectionFocus?.key, help.tab, store.scr],
  async () => {
    const focus = help.focus;
    const sectionFocus = help.sectionFocus;
    await nextTick();
    if (help.focus !== focus || help.sectionFocus !== sectionFocus) return;
    clearSectionFocus();
    const { id: metricId, section, question } = focus ?? {};
    const sectionId = sectionFocus?.id;
    if ((!metricId && !section && !sectionId) || help.tab !== 'about') return;
    if (section) return scrollToSection(section, question);
    // Glossary ids are snake_case, safe inside the attribute selector.
    const el = metricId ? body.value?.querySelector(`[data-help-metric="${metricId}"]`) : sectionHeading(sectionId);
    el?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  },
  { immediate: true, flush: 'post' },
);

// Drag to resize: the handle is the panel's left edge, so moving left widens it.
let drag = null;
function onMove(e) {
  if (drag) help.resize(drag.width + (drag.x - e.clientX));
}
function onUp() {
  if (!drag) return;
  drag = null;
  window.removeEventListener('mousemove', onMove);
  window.removeEventListener('mouseup', onUp);
  document.body.style.userSelect = '';
  help.commitWidth();
}
function onDown(e) {
  e.preventDefault?.();
  drag = { x: e.clientX, width: help.width };
  document.body.style.userSelect = 'none';
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}
// Keyboard resize on the focused handle.
function onHandleKey(e) {
  const step = e.shiftKey ? 40 : 10;
  if (e.key === 'ArrowLeft') help.resize(help.width + step);
  else if (e.key === 'ArrowRight') help.resize(help.width - step);
  else return;
  e.preventDefault();
  help.commitWidth();
}
onBeforeUnmount(onUp);

const tabStyle = (active) =>
  `flex:1;border:none;background:transparent;font-family:inherit;font-size:.74rem;font-weight:${active ? 600 : 500};` +
  `padding:9px 4px 8px;cursor:pointer;color:${active ? 'var(--om-text-strong)' : 'var(--om-text-muted)'};` +
  `border-bottom:2px solid ${active ? 'var(--om-mint)' : 'transparent'}`;
const eyebrow = 'margin:0 0 6px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <aside
    data-help-panel
    :data-screen="store.scr"
    aria-label="Help"
    :style="{ width: help.width + 'px', flexShrink: 0, position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, borderLeft: '1px solid var(--om-border)', background: 'var(--om-surface)' }"
  >
    <div
      data-help-resize
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize help panel"
      :aria-valuenow="help.width"
      :aria-valuemin="HELP_PANEL_MIN_WIDTH"
      :aria-valuemax="HELP_PANEL_MAX_WIDTH"
      tabindex="0"
      @mousedown="onDown"
      @keydown="onHandleKey"
      style="position:absolute;left:-3px;top:0;bottom:0;width:6px;cursor:col-resize;z-index:2"
    ></div>
    <div style="display:flex;align-items:center;gap:8px;padding:0 6px 0 14px;height:34px;flex-shrink:0;border-bottom:1px solid var(--om-border)">
      <span class="mdi mdi-help-circle-outline" style="color:var(--om-text-muted)"></span>
      <span style="flex:1;font-size:.76rem;font-weight:600;color:var(--om-text-strong)">Help</span>
      <button type="button" data-help-close title="Close help (F1)" aria-label="Close help" @click="help.setOpen(false)" style="border:none;background:transparent;color:var(--om-text-muted);cursor:pointer;padding:4px;font-size:.95rem;line-height:1"><span class="mdi mdi-close"></span></button>
    </div>
    <div role="tablist" style="display:flex;flex-shrink:0;border-bottom:1px solid var(--om-border)">
      <button type="button" role="tab" data-help-tab="about" :aria-selected="String(help.tab === 'about')" :style="tabStyle(help.tab === 'about')" @click="help.setTab('about')">About this screen</button>
      <button type="button" role="tab" data-help-tab="ask" :aria-selected="String(help.tab === 'ask')" :style="tabStyle(help.tab === 'ask')" @click="help.setTab('ask')">Ask about this screen</button>
    </div>
    <div ref="body" role="tabpanel" style="flex:1;min-height:0;overflow:auto">
      <AssumptionsHelp v-if="help.tab === 'about' && help.topic === ASSUMPTIONS_TOPIC" :screen-title="content.title" />
      <div v-else-if="help.tab === 'about'" data-help-about style="padding:14px 16px 24px;display:flex;flex-direction:column;gap:16px">
        <h2 data-help-title style="margin:0;font-size:.95rem;font-weight:600;color:var(--om-text-strong)">{{ content.title }}</h2>
        <section v-for="s in content.sections" :key="s.heading" :data-help-section="s.heading">
          <h3 :style="eyebrow">{{ s.heading }}</h3>
          <template v-if="Array.isArray(s.metrics)">
            <div v-if="!s.metrics.length" data-help-no-metrics style="font-size:.76rem;color:var(--om-text-muted)">This screen shows no metrics.</div>
            <div v-else style="display:flex;flex-direction:column;gap:8px">
              <div
                v-for="m in s.metrics"
                :key="m.id"
                :data-help-metric="m.id"
                :data-focused="String(help.focus?.id === m.id)"
                :style="{ padding: '8px 10px', borderRadius: '6px', border: '1px solid ' + (help.focus?.id === m.id ? 'var(--om-mint)' : 'var(--om-border)'), background: 'var(--om-bg)', display: 'flex', flexDirection: 'column', gap: '4px', scrollMarginTop: '8px' }"
              >
                <strong style="font-size:.8rem;color:var(--om-text-strong)">{{ m.name }}</strong>
                <span style="font-size:.76rem;line-height:1.55;color:var(--om-text)">{{ m.long }}</span>
                <span v-if="m.formula" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);overflow-wrap:anywhere">{{ m.formula }}</span>
                <span v-if="computedFrom(m)" style="font-size:.68rem;color:var(--om-text-muted);overflow-wrap:anywhere">Computed from {{ computedFrom(m) }}</span>
              </div>
            </div>
          </template>
          <AskMarkdown v-else :text="s.body" />
        </section>
        <button type="button" data-help-assumptions-link @click="help.openAssumptions()" :title="`What every finding and score rests on: ${ASSUMPTIONS_TITLE}`" style="align-self:flex-start;border:none;background:transparent;padding:0;font-family:inherit;font-size:.72rem;color:var(--om-mint);cursor:pointer">How findings and scores are computed: Assumptions & scoring ›</button>
      </div>
      <HelpChat v-else :title="content.title" />
    </div>
  </aside>
</template>
