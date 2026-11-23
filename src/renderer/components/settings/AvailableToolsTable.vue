<script setup>
// Settings > MCP > Available tools (epic 36 §3.2, FR-199 / FR-201, TOOLS-009).
// One row per tool in the registry, from main (fetchAvailableTools), never a
// hard-coded list: name and description, scope, arguments (from the input
// schema) and max rows. Rows whose scope is off are dimmed and marked.
import { computed, onMounted, ref } from 'vue';
import { fetchAvailableTools } from '../../data/insightData.js';
import { availableToolRows } from '../../lib/toolAccessModel.js';
import OmBadge from '../ds/OmBadge.vue';

const props = defineProps({
  enabled: { type: Boolean, default: false },
  scopes: { type: Object, default: () => ({}) },
});

const tools = ref([]);
const loading = ref(true);
const rows = computed(() => availableToolRows(tools.value, props.scopes));
const offCount = computed(() => rows.value.filter((r) => r.off).length);

onMounted(async () => {
  try {
    tools.value = await fetchAvailableTools();
  } finally {
    loading.value = false;
  }
});

const thStyle = 'text-align:left;padding:8px 10px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);border-bottom:1px solid var(--om-border);white-space:nowrap;vertical-align:bottom';
const td = 'padding:9px 10px;vertical-align:top';
const mono = 'font-family:var(--font-mono);font-size:.68rem';
</script>

<template>
  <div data-available-tools style="display:flex;flex-direction:column;gap:8px">
    <div style="display:flex;flex-direction:column;gap:2px">
      <span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Available tools</span>
      <span style="font-size:.74rem;color:var(--om-text-muted)">
        What the server offers an agent{{ rows.length ? ` (${rows.length} tools)` : '' }}. The agent picks a tool and fills in its arguments; every tool only reads.
      </span>
    </div>
    <div v-if="!enabled && rows.length" data-available-tools-off style="padding:8px 12px;font-size:.74rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:8px;display:flex;gap:6px;align-items:center">
      <span class="mdi mdi-information-outline"></span>Tool access is off, so the server offers none of these until you turn it on above.
    </div>
    <div v-else-if="offCount" data-available-tools-scope-note style="font-size:.72rem;color:var(--om-text-muted)">{{ offCount }} {{ offCount === 1 ? 'tool is' : 'tools are' }} hidden from agents because {{ offCount === 1 ? 'its' : 'their' }} scope is off.</div>
    <div v-if="loading" style="padding:14px;font-size:.76rem;color:var(--om-text-muted)">Loading the tools…</div>
    <div v-else-if="!rows.length" data-available-tools-empty style="padding:14px;font-size:.76rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:8px">The tool list is not available.</div>
    <div v-else style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:auto">
      <table style="width:100%;border-collapse:collapse;font-size:.74rem">
        <thead>
          <tr>
            <th :style="thStyle">Tool</th>
            <th :style="thStyle">Scope</th>
            <th :style="thStyle">Arguments</th>
            <th :style="thStyle + ';text-align:right'">Max rows</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.key" data-available-tool :data-tool-name="r.name" :data-tool-off="r.off ? 'true' : null" :style="{ borderBottom: '1px solid var(--om-border)', opacity: r.off ? 0.55 : 1 }">
            <td :style="td + ';min-width:210px'">
              <div :style="mono + ';color:var(--om-text-strong);font-weight:600'">{{ r.name }}</div>
              <div style="margin-top:3px;font-size:.72rem;color:var(--om-text-muted)">{{ r.description }}</div>
            </td>
            <td :style="td + ';white-space:nowrap'">
              <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-start">
                <span :style="mono + ';color:var(--om-text)'" :title="r.scopeLabel">{{ r.scope }}</span>
                <OmBadge v-if="r.off" kind="flag" tone="neutral" data-tool-scope-off>scope off</OmBadge>
              </div>
            </td>
            <td :style="td">
              <span v-if="!r.args.length" style="font-size:.72rem;color:var(--om-text-muted)">None</span>
              <ul v-else style="margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px">
                <li v-for="a in r.args" :key="a.name" data-tool-arg>
                  <span :style="mono + ';color:var(--om-text)'">{{ a.name }}</span>
                  <span :style="mono + ';color:var(--om-text-muted);margin-left:6px'">{{ a.type }}</span>
                  <span v-if="a.required" data-tool-arg-required style="margin-left:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;color:var(--om-warning)">required</span>
                  <div v-if="a.description || a.allowed" style="font-size:.7rem;color:var(--om-text-muted)">
                    {{ a.description }}<template v-if="a.allowed"><template v-if="a.description"> · </template><span :style="a.allowed.includes(',') ? mono : ''">{{ a.allowed }}</span></template>
                  </div>
                </li>
              </ul>
            </td>
            <td :style="td + ';' + mono + ';color:var(--om-text-value);text-align:right'">{{ r.maxRows }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
