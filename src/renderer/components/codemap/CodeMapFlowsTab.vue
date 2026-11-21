<script setup>
// The Code Map Flows tab (epic 26 §3 "Built-in tabs", FR-165): each validated
// flow's name, its entry point (kind and label, opening the handler; HTTP
// routes also open their request flow diagram) or an "unanchored" flag, the
// trigger and narrative, the numbered steps (module, what it does, and the
// computed step move: strong, weak or unverified) and the outcome. Model text
// is rendered as text.
import { computed, inject } from 'vue';
import { flowCards } from '../../lib/codemapTabsModel.js';
import CodeMapPath from './CodeMapPath.vue';
import CodeMapTag from './CodeMapTag.vue';

const props = defineProps({ row: { type: Object, default: null } });
const emit = defineEmits(['request-flow']);
const open = inject('codemapOpen', () => {});
const cards = computed(() => flowCards(props.row));

const MOVE_STYLE = {
  strong: { color: 'var(--om-mint)', border: 'var(--om-mint)' },
  weak: { color: 'var(--om-tone-yellow-fg)', border: 'var(--om-tone-yellow-border)' },
  unverified: { color: 'var(--om-text-muted)', border: 'var(--om-border)' },
};
const moveStyle = (m) => MOVE_STYLE[m] ?? MOVE_STYLE.unverified;
const openEntry = (e) => open({ kind: 'file', path: e.path, line: e.line });
const label = { fontSize: '.64rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--om-text-label)' };
</script>

<template>
  <div data-cm-flows style="display:flex;flex-direction:column;gap:14px">
    <p v-if="!cards.length" style="margin:0;color:var(--om-text-muted)">No flows.</p>
    <section v-for="f in cards" :key="f.id" :data-cm-flow="f.id" style="display:flex;flex-direction:column;gap:6px;padding:12px 14px;border:1px solid var(--om-border);border-radius:8px">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">{{ f.name }}</span>
        <CodeMapTag kind="ai" />
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:.74rem">
        <span :style="label">Entry point</span>
        <template v-if="f.entry">
          <span data-cm-flow-kind style="padding:0 6px;border-radius:3px;border:1px solid var(--om-border);font-size:.68rem">{{ f.entry.kindLabel }}</span>
          <button type="button" data-cm-flow-entry title="Open the handler in Files" @click="openEntry(f.entry)"
            style="border:none;background:transparent;padding:0;font-family:var(--font-mono);font-size:.74rem;color:var(--om-mint);cursor:pointer">{{ f.entry.label }}</button>
          <span style="font-family:var(--font-mono);color:var(--om-text-muted)">{{ f.entry.path }}<template v-if="f.entry.line">:{{ f.entry.line }}</template></span>
          <button v-if="f.entry.requestFlow" type="button" data-cm-flow-request title="Open the request flow diagram of this route" @click="emit('request-flow', f.entry.requestFlow)"
            style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.72rem;font-weight:600;color:var(--om-mint);cursor:pointer">Request flow ›</button>
          <CodeMapTag kind="computed" />
        </template>
        <span v-else data-cm-flow-unanchored title="The flow does not start at one of the computed entry points, so it could not be checked against the call graph."
          style="padding:0 6px;border-radius:3px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);border:1px solid var(--om-tone-yellow-border);font-size:.68rem">unanchored<template v-if="f.unanchored?.entryPoint"> · {{ f.unanchored.entryPoint }}</template></span>
      </div>

      <div v-if="f.trigger" style="font-size:.76rem"><span :style="label">Trigger</span> {{ f.trigger }}</div>
      <p v-if="f.narrative" style="margin:0;font-size:.78rem;line-height:1.55;white-space:pre-wrap">{{ f.narrative }}</p>

      <ol style="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px">
        <li v-for="s in f.steps" :key="s.n" data-cm-step style="display:flex;align-items:baseline;gap:8px;font-size:.76rem">
          <span data-cm-step-n style="min-width:18px;text-align:right;font-family:var(--font-mono);color:var(--om-text-muted)">{{ s.n }}</span>
          <CodeMapPath :text="s.path" />
          <span style="flex:1;min-width:0">{{ s.does }}</span>
          <span v-if="s.move" :data-cm-move="s.move" :title="s.moveTip + ' (' + s.moveFrom + ')'"
            :style="{ padding: '0 6px', borderRadius: '3px', fontSize: '.66rem', whiteSpace: 'nowrap', color: moveStyle(s.move).color, border: '1px solid ' + moveStyle(s.move).border, borderStyle: s.move === 'unverified' ? 'dashed' : 'solid' }">{{ s.move }}</span>
        </li>
      </ol>

      <div v-if="f.outcome" style="font-size:.76rem"><span :style="label">Outcome</span> {{ f.outcome }}</div>
    </section>
  </div>
</template>
