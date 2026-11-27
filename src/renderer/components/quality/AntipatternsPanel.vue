<script setup>
// Code Quality → Anti-patterns panel (XLAP-021, epic 41 §3.7 / §6, FR-210),
// from the XLAP-020 antipatterns:* bridge through the data seam.
// - Findings grouped theme → rule → file, every level in consequence order
//   (production reach, then severity, then changed since the last snapshot).
// - Each row reads as a statement: the consequence first, then the evidence,
//   the reach chip ("Reached from 3 entry points", which opens the production
//   entry points reaching the finding's file), the fix and "Open in code".
// - A rule over its noise budget is one summary row, saying how many findings
//   it stands for.
// - Each row has "Not a problem" and "Intended" (XLAP-023, FR-211): one click
//   dismisses the finding by fingerprint and the row collapses to a quiet
//   line with "Undo". Restoring later: Repository Settings → Dismissed findings.
// - No findings:"Checked N functions against M rules. Nothing worth flagging."
// - Without anti-pattern answers (an older main process, no repository) the
//   panel draws nothing. No severity colours.
// - `audit` findings appear only while the developer setting (Settings →
//   Anti-patterns, XLAP-025, FR-213) is on, each marked "Unverified".
// View model: src/renderer/lib/antipatternModel.js.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import {
  fetchAntipatternStats, fetchAntipatternGroups, fetchFlowReach, dismissAntipatternFinding, restoreAntipatternFinding,
} from '../../data/insightData.js';
import { antipatternGroupsView, antipatternEmptyText } from '../../lib/antipatternModel.js';
import { flowPanelView } from '../../lib/flowReachModel.js';

const props = defineProps({
  /** Changes whenever the figures could change (repo, head, finished run): the panel re-reads. */
  refreshKey: { type: String, default: '' },
});

const store = useInsightStore();
const stats = ref(null);
const groups = ref(null);
const loaded = ref(false);
let seq = 0;

async function load() {
  const s = ++seq;
  const [st, gr] = await Promise.all([fetchAntipatternStats().catch(() => null), fetchAntipatternGroups().catch(() => null)]);
  if (s !== seq) return;
  stats.value = st;
  groups.value = gr;
  loaded.value = true;
  for (const k of Object.keys(open)) delete open[k];
  for (const k of Object.keys(dismissed)) delete dismissed[k];
}
onMounted(load);
watch(() => props.refreshKey, () => load());

const view = computed(() => antipatternGroupsView(groups.value));
const available = computed(() => loaded.value && (stats.value !== null || groups.value !== null));
const emptyText = computed(() => antipatternEmptyText(stats.value));
const reachedCount = computed(() => view.value.rows.filter((r) => r.reach.opens).length);

// --- reach chip: the production entry points reaching the finding's file -------

/** Row key → { status: 'loading' | 'loaded', groups } while open. */
const open = reactive({});
async function toggleReach(row) {
  if (!row.reach.opens) return;
  if (open[row.key]) {
    delete open[row.key];
    return;
  }
  open[row.key] = { status: 'loading', groups: [] };
  const r = await fetchFlowReach(row.path).catch(() => null);
  if (!open[row.key]) return;
  const v = flowPanelView(r);
  open[row.key] = { status: 'loaded', groups: v.has ? v.groups : [] };
}
// --- dismiss (XLAP-023, FR-211): quiet, the row collapses with an undo ---------
// Restoring later is in Repository Settings → Dismissed findings. The rows
// dismissed here stay drawn (collapsed) until the next load, which no longer
// returns them.

const DISMISS_LABELS = Object.freeze({ not_a_problem: 'not a problem', intended: 'intended' });
/** Row key → reason, for rows dismissed in this panel since the last load. */
const dismissed = reactive({});
/** Row keys with a dismiss or undo in flight. */
const busy = reactive({});

async function dismiss(row, reason) {
  const fp = row.finding?.fingerprint;
  if (!fp || busy[row.key] || dismissed[row.key]) return;
  busy[row.key] = true;
  try {
    const r = await dismissAntipatternFinding(fp, reason);
    if (r) {
      dismissed[row.key] = reason;
      delete open[row.key];
    }
  } finally {
    delete busy[row.key];
  }
}

async function undo(row) {
  const fp = row.finding?.fingerprint;
  if (!fp || busy[row.key] || !dismissed[row.key]) return;
  busy[row.key] = true;
  try {
    const r = await restoreAntipatternFinding(fp);
    if (r) delete dismissed[row.key];
  } finally {
    delete busy[row.key];
  }
}

const openEntry = (e) => store.openFileAt(e.path, e.line, e.line);
const openCode = (row) => store.openFileAt(row.path, row.startLine, row.endLine);
</script>

<template>
  <div v-if="available" data-test="ap-panel" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 16px 8px;flex-wrap:wrap">
      <span data-test="ap-title" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Anti-patterns · ordered by consequence</span>
      <span v-if="view.rows.length" data-test="ap-summary" style="font-size:.64rem;color:var(--om-text-muted)">{{ view.rows.length.toLocaleString('en-US') }} {{ view.rows.length === 1 ? 'row' : 'rows' }} · {{ reachedCount.toLocaleString('en-US') }} reached from production<template v-if="view.noiseBudget.length"> · {{ view.noiseBudget.length }} over the noise budget</template></span>
    </div>

    <div v-if="!view.rows.length" data-test="ap-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">{{ emptyText }}</div>

    <div v-for="t in view.themes" :key="t.theme" data-test="ap-theme" :data-theme="t.theme">
      <div data-test="ap-theme-head" style="display:flex;align-items:center;gap:8px;padding:7px 16px;border-top:1px solid var(--om-border);background:var(--om-inset);font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">{{ t.label }}<span style="font-family:var(--font-mono);font-size:.62rem;font-weight:400;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ t.count }}</span></div>
      <div v-for="r in t.rules" :key="r.ruleId" data-test="ap-rule" :data-rule="r.ruleId">
        <div data-test="ap-rule-head" style="display:flex;align-items:center;gap:8px;padding:6px 16px 2px;font-size:.66rem;color:var(--om-text-muted)"><span style="font-family:var(--font-mono)">{{ r.ruleId }}</span><span style="font-family:var(--font-mono)">· {{ r.count }}</span></div>
        <div v-for="f in r.files" :key="f.path" data-test="ap-file" :data-path="f.path">
          <div style="padding:2px 16px 2px 24px;font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="f.path">{{ f.path }}</div>
          <div v-for="row in f.rows" :key="row.key" data-test="ap-row" :data-id="row.id" :data-dismissed="dismissed[row.key]" :data-unverified="row.unverified ? 'true' : undefined" style="display:flex;flex-direction:column;gap:4px;padding:8px 16px 8px 24px;border-top:1px solid var(--om-border);font-size:.72rem">
            <div v-if="dismissed[row.key]" data-test="ap-dismissed" style="display:flex;align-items:center;gap:8px;font-size:.66rem;color:var(--om-text-muted)">
              <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="row.consequence">Dismissed as {{ DISMISS_LABELS[dismissed[row.key]] }} · {{ row.loc }}</span>
              <button data-test="ap-undo" type="button" :disabled="!!busy[row.key]" title="Show this finding again" @click="undo(row)" style="border:none;background:transparent;padding:0;font-family:inherit;font-size:.66rem;color:var(--om-mint);cursor:pointer">Undo</button>
            </div>
            <template v-else>
            <span v-if="row.unverified" data-test="ap-unverified" title="An audit finding: this rule has not passed its precision gates for this language. Shown because of the developer setting in Settings → Anti-patterns." style="align-self:flex-start;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;padding:0 6px;border-radius:999px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg)">Unverified</span>
            <span data-part="consequence" style="color:var(--om-text-strong);font-weight:500;line-height:1.4">{{ row.consequence }}</span>
            <span v-if="row.evidence" data-part="evidence" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-value);line-height:1.4">{{ row.evidence }}</span>
            <div v-if="row.noise" data-test="ap-noise" :data-id="row.id" style="font-size:.66rem;color:var(--om-text-muted);font-style:italic">{{ row.noiseText }}</div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <button data-part="reach" type="button" :disabled="!row.reach.opens" :aria-expanded="row.reach.opens ? String(!!open[row.key]) : undefined" :title="row.reach.opens ? 'Show the production entry points that reach this file' : 'No production entry point reaches this code'" @click="toggleReach(row)" :style="{ border: '1px solid var(--om-border)', background: 'transparent', color: row.reach.opens ? 'var(--om-text-value)' : 'var(--om-text-muted)', fontFamily: 'inherit', fontSize: '.64rem', padding: '1px 8px', borderRadius: '999px', cursor: row.reach.opens ? 'pointer' : 'default' }">{{ row.reach.label }}</button>
              <span v-if="row.changed" data-test="ap-changed" style="font-size:.6rem;text-transform:uppercase;color:var(--om-text-muted)">changed</span>
              <span v-if="row.unverified" data-test="ap-unverified" style="font-size:.6rem;text-transform:uppercase;color:var(--om-text-muted)">unverified</span>
            </div>
            <div v-if="open[row.key]" data-test="ap-entry-points" style="display:flex;flex-direction:column;gap:3px;padding:4px 0 2px 8px">
              <span v-if="open[row.key].status === 'loading'" style="font-size:.66rem;color:var(--om-text-muted)">Loading entry points…</span>
              <template v-else>
                <span style="font-size:.62rem;color:var(--om-text-muted)">Production entry points reaching {{ row.path }}</span>
                <template v-for="g in open[row.key].groups" :key="g.id">
                  <button v-for="e in g.rows" :key="e.key" data-test="ap-entry-point" type="button" :title="'Open the handler at ' + e.loc" @click="openEntry(e)" style="display:flex;gap:8px;align-items:baseline;border:none;background:transparent;padding:1px 0;font-family:inherit;font-size:.68rem;color:var(--om-text-value);cursor:pointer;text-align:left"><span style="font-family:var(--font-mono);color:var(--om-text-strong)">{{ e.label }}</span><span style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted)">{{ g.label }} · {{ e.loc }}</span></button>
                </template>
                <span v-if="!open[row.key].groups.length" data-test="ap-entry-points-none" style="font-size:.66rem;color:var(--om-text-muted)">No entry point list is available for this file.</span>
              </template>
            </div>
            <span v-if="row.fix" data-part="fix" style="color:var(--om-text-value);line-height:1.4"><span style="font-weight:600;color:var(--om-text-muted)">Fix: </span>{{ row.fix }}</span>
            <button data-part="jump" type="button" :title="'Open ' + row.loc + ' in Files'" @click="openCode(row)" style="align-self:flex-start;display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:var(--font-mono);font-size:.64rem;color:var(--om-mint);cursor:pointer"><span class="mdi mdi-code-tags" aria-hidden="true"></span>{{ row.loc }}</button>
            <div v-if="row.finding?.fingerprint" data-test="ap-dismiss" style="display:flex;align-items:center;gap:8px">
              <span style="font-size:.62rem;color:var(--om-text-muted)">Dismiss:</span>
              <button data-test="ap-dismiss-not-a-problem" type="button" :disabled="!!busy[row.key]" title="Hide this finding: it is not a problem" @click="dismiss(row, 'not_a_problem')" style="border:1px solid var(--om-border);background:transparent;color:var(--om-text-value);font-family:inherit;font-size:.62rem;padding:1px 8px;border-radius:999px;cursor:pointer">Not a problem</button>
              <button data-test="ap-dismiss-intended" type="button" :disabled="!!busy[row.key]" title="Hide this finding: the code is like this on purpose" @click="dismiss(row, 'intended')" style="border:1px solid var(--om-border);background:transparent;color:var(--om-text-value);font-family:inherit;font-size:.62rem;padding:1px 8px;border-radius:999px;cursor:pointer">Intended</button>
            </div>
            </template>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
