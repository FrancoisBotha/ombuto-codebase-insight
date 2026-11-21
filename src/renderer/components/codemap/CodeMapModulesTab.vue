<script setup>
// The Code Map Modules tab (epic 26 §3 "Built-in tabs", FR-165): the overview
// and "start here" list, then the node table. Model columns (type, role,
// summary, entrypoints, tests, evidence) carry an "AI" header tag; Insight's
// computed columns (flow reach, chokepoints, tested share) carry a "computed"
// tag. Evidence not found in the analysed commit is marked unverified. Model
// text is rendered as text; paths open the file view.
import { computed } from 'vue';
import { modulesView } from '../../lib/codemapTabsModel.js';
import CodeMapPath from './CodeMapPath.vue';
import CodeMapTag from './CodeMapTag.vue';

const props = defineProps({ row: { type: Object, default: null } });
const view = computed(() => modulesView(props.row));

const COLUMNS = [
  { key: 'type', label: 'Type', tag: 'ai' },
  { key: 'role', label: 'Role', tag: 'ai' },
  { key: 'summary', label: 'Summary', tag: 'ai' },
  { key: 'entrypoints', label: 'Entrypoints', tag: 'ai' },
  { key: 'tests', label: 'Tests', tag: 'ai' },
  { key: 'evidence', label: 'Evidence', tag: 'ai' },
  { key: 'reach', label: 'Flow reach', tag: 'computed', tip: 'Production entry points whose call graph reaches a file of this module.' },
  { key: 'chokepoints', label: 'Chokepoints', tag: 'computed', tip: 'Chokepoint marks on this module’s files: entry points every path to them passes through.' },
  { key: 'tested', label: 'Tested share', tag: 'computed', tip: 'Share of this module’s production files that have a test.' },
];
const th = 'text-align:left;padding:6px 8px;border-bottom:1px solid var(--om-border);font-size:.66rem;font-weight:600;color:var(--om-text-label);white-space:nowrap;vertical-align:bottom';
const td = 'padding:6px 8px;border-bottom:1px solid var(--om-border);vertical-align:top';
</script>

<template>
  <div data-cm-modules style="display:flex;flex-direction:column;gap:14px">
    <section data-cm-overview style="display:flex;flex-direction:column;gap:6px">
      <div style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label)">Overview <CodeMapTag kind="ai" /></div>
      <p style="margin:0;font-size:.8rem;line-height:1.55;white-space:pre-wrap">{{ view.whatItDoes || 'No overview.' }}</p>
      <template v-if="view.startHere.length">
        <div style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label);margin-top:4px">Start here <CodeMapTag kind="ai" /></div>
        <ol data-cm-start-here style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:3px;font-size:.76rem">
          <li v-for="(s, i) in view.startHere" :key="i"><CodeMapPath :text="s.path" /><span v-if="s.why" style="color:var(--om-text-muted)"> · {{ s.why }}</span></li>
        </ol>
      </template>
    </section>

    <div style="overflow:auto">
      <table data-cm-modules-table style="width:100%;border-collapse:collapse;font-size:.74rem">
        <thead>
          <tr>
            <th :style="th">Module</th>
            <th v-for="c in COLUMNS" :key="c.key" :data-cm-col="c.key" :title="c.tip" :style="th">{{ c.label }}<CodeMapTag :kind="c.tag" /></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in view.rows" :key="r.id" :data-cm-module="r.id">
            <td :style="td"><div style="font-weight:600;color:var(--om-text-strong)">{{ r.id }}</div><CodeMapPath :text="r.path" /></td>
            <td data-cm-cell="type" :style="td">{{ r.type }}</td>
            <td data-cm-cell="role" :style="td">{{ r.role }}</td>
            <td data-cm-cell="summary" :style="td + ';min-width:220px;white-space:pre-wrap'">{{ r.summary }}</td>
            <td data-cm-cell="entrypoints" :style="td"><div v-for="(e, i) in r.entrypoints" :key="i"><CodeMapPath :text="e" /></div></td>
            <td data-cm-cell="tests" :style="td"><div v-for="(e, i) in r.tests" :key="i"><CodeMapPath :text="e" /></div></td>
            <td data-cm-cell="evidence" :style="td">
              <div v-for="(e, i) in r.evidence" :key="i" :data-cm-evidence="e.verified ? 'verified' : 'unverified'" :title="e.verified ? 'Found in the analysed commit' : 'Not found in the analysed commit'">
                <CodeMapPath :text="e.path" /><span style="font-family:var(--font-mono)"> {{ e.symbol }}</span>
                <span v-if="!e.verified" style="margin-left:4px;padding:0 4px;border-radius:3px;border:1px dashed var(--om-border);font-size:.62rem;color:var(--om-text-muted)">unverified</span>
              </div>
            </td>
            <td data-cm-cell="reach" :style="td + ';text-align:right;font-family:var(--font-mono)'">{{ r.reach ?? '—' }}</td>
            <td data-cm-cell="chokepoints" :style="td + ';text-align:right;font-family:var(--font-mono)'">{{ r.chokepoints ?? '—' }}</td>
            <td data-cm-cell="tested" :style="td + ';text-align:right;font-family:var(--font-mono)'">{{ r.tested }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="!view.rows.length" style="margin:8px 0 0;color:var(--om-text-muted)">No modules.</p>
    </div>
  </div>
</template>
