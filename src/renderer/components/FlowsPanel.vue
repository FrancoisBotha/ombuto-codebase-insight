<script setup>
// The file view's Flows panel (epic 27 FR-170, FLOW-005): the entry points
// that reach the open file, from flow:reach (FLOW-004). "Reached by N of M
// entry points" with the repository totals, production and test entries apart
// (epic 51 FR-256), then the entry points grouped by kind in the epic 27 §6
// order (HTTP routes, CLI commands, mains, jobs and messages, IPC and events,
// public API, user), then Tests, collapsed by default. Each row shows the
// label, its path:line and a chokepoint mark, and opens the handler at its
// line; HTTP routes also link to their request flow diagram. A muted
// "approximate" note, with a tooltip, says when part of the reach is
// import-level or name-only (NFR-055). View model: lib/flowReachModel.js.
import { computed, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchFlowReach } from '../data/insightData.js';
import { flowPanelView } from '../lib/flowReachModel.js';
import MetricTip from './ds/MetricTip.vue';

const props = defineProps({
  /** The open file's repo-relative path. */
  path: { type: String, default: '' },
});

const store = useInsightStore();
const answer = ref(null);
const loading = ref(false);
/** Group id → expanded (true) / collapsed (false); unset = the group's default. */
const expanded = ref({});

let seq = 0;
watch(
  () => props.path,
  async (p) => {
    const s = ++seq;
    expanded.value = {};
    if (!p) {
      answer.value = null;
      loading.value = false;
      return;
    }
    loading.value = true;
    const r = await fetchFlowReach(p).catch(() => null);
    if (s !== seq) return;
    answer.value = r && (!r.path || r.path === p) ? r : null;
    loading.value = false;
  },
  { immediate: true },
);

const view = computed(() => flowPanelView(answer.value));
const isOpen = (g, collapsedByDefault) => (g.id in expanded.value ? expanded.value[g.id] : !collapsedByDefault);
const toggle = (g, collapsedByDefault) => { expanded.value = { ...expanded.value, [g.id]: !isOpen(g, collapsedByDefault) }; };

const sections = computed(() => {
  const v = view.value;
  if (!v.has) return [];
  const list = v.groups.map((g) => ({ ...g, collapsedByDefault: false }));
  if (v.tests.count > 0) list.push({ ...v.tests, collapsedByDefault: true });
  return list.map((g) => ({ ...g, open: isOpen(g, g.collapsedByDefault) }));
});

const openHandler = (r) => store.openFileAt(r.path, r.line, r.line);
const openRequestFlow = (r) => { if (r.flowScope) store.openDiagram('request_flow', r.flowScope); };
</script>

<template>
  <div data-test="fl-flows" style="display:flex;flex-direction:column;gap:12px">
    <span v-if="loading && !view.has" style="font-size:.74rem;color:var(--om-text-muted)">Loading flows…</span>
    <template v-else-if="view.has">
      <div style="display:flex;flex-direction:column;gap:3px">
        <MetricTip metric="flow_reach" :note="view.weakNote ? view.weakNote + '.' : ''" placement="bottom"><span data-test="fl-flows-headline" style="font-size:.86rem;font-weight:500;color:var(--om-text-strong)">{{ view.headline }}</span></MetricTip>
        <span data-test="fl-flows-totals" style="font-size:.68rem;color:var(--om-text-muted)">{{ view.totalsNote }}</span>
        <span v-if="view.weakNote" data-test="fl-flows-weak" style="font-size:.68rem;color:var(--om-text-muted)">{{ view.weakNote }}</span>
        <MetricTip v-if="view.chokepointNote" metric="chokepoint" :note="view.chokepointNote" placement="bottom"><span data-test="fl-flows-chokepoints" style="display:flex;align-items:center;gap:4px;font-size:.7rem;color:var(--om-warning)"><span class="mdi mdi-source-branch-sync"></span>{{ view.chokepointNote }}</span></MetricTip>
        <MetricTip v-if="view.approximate" metric="approximate_reach" :note="view.approximateTip" placement="bottom"><span data-test="fl-flows-approximate" style="font-size:.68rem;color:var(--om-text-muted);font-style:italic">Approximate: part of this reach comes from imports or name-only calls</span></MetricTip>
      </div>
      <div v-for="g in sections" :key="g.id" data-test="fl-flow-group" :data-group="g.label" :data-collapsed="String(!g.open)" style="display:flex;flex-direction:column;gap:4px">
        <button data-test="fl-flow-group-head" type="button" :aria-expanded="String(g.open)" @click="toggle(g, g.collapsedByDefault)" style="display:flex;align-items:center;gap:4px;border:none;background:none;padding:0;font-family:inherit;font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);cursor:pointer;text-align:left">
          <span :class="'mdi ' + (g.open ? 'mdi-chevron-down' : 'mdi-chevron-right')"></span>{{ g.label }} · {{ g.count.toLocaleString() }}
        </button>
        <template v-if="g.open">
          <div v-for="r in g.rows" :key="r.key" data-test="fl-flow-row" :data-kind="r.kind" @click="openHandler(r)" :title="'Open the handler at ' + r.loc" v-hover="'border-color:var(--om-border-hover)'" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;background:var(--om-card);border:1px solid var(--om-border);cursor:pointer">
            <div style="display:flex;flex-direction:column;flex:1;min-width:0">
              <span data-test="fl-flow-label" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.label }}</span>
              <span data-test="fl-flow-loc" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.loc }}</span>
            </div>
            <span v-if="r.weak" title="Reached only through name-only (weak) call edges" style="font-size:.58rem;text-transform:uppercase;color:var(--om-text-muted)">weak</span>
            <span v-if="r.importLevel" title="Reached through the import graph (approximate)" style="font-size:.58rem;text-transform:uppercase;color:var(--om-text-muted)">import</span>
            <MetricTip v-if="r.chokepoint" metric="chokepoint" :note="r.chokepointTip"><span data-test="fl-flow-chokepoint" class="mdi mdi-source-branch-sync" style="color:var(--om-warning)"></span></MetricTip>
            <button v-if="r.flowScope" data-test="fl-flow-request" type="button" class="om-ghost-icon" title="Open this route's request flow diagram (Diagrams → Request flow)" @click.stop="openRequestFlow(r)" style="padding:1px;font-size:.85rem;color:var(--om-blue)"><span class="mdi mdi-transit-connection-variant"></span></button>
          </div>
        </template>
      </div>
      <span v-if="view.empty" data-test="fl-flows-empty" style="font-size:.72rem;color:var(--om-text-muted);line-height:1.5">No entry point reaches this file through the call or import graph. Reach is a lower bound: dynamic dispatch, dependency injection and event buses can hide paths.</span>
    </template>
    <div v-else data-test="fl-flows-none" style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:28px 12px;text-align:center">
      <span class="mdi mdi-flask-empty-outline" style="font-size:1.4rem;color:var(--om-text-placeholder)"></span>
      <span style="font-size:.8rem;color:var(--om-text-strong)">Not analysed yet</span>
      <span style="font-size:.7rem;color:var(--om-text-muted);line-height:1.5">Flows come from the call and import graphs once code analysis runs.</span>
    </div>
  </div>
</template>
