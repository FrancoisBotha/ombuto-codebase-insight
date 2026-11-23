<script setup>
// The External Service Calls screen's Audit tab (EGRS-008, epic 35 §3 and §6):
// the latest phone-home audit of the analysed commit and the run.
//
// - "Run audit" reads the preflight and opens the confirmation dialog
//   (EgressAuditDialog.vue); nothing runs until the user confirms.
// - While a run goes: its provider, elapsed time and Cancel. Progress arrives
//   on the egress:audit:event channel; the run lives in main, so a reload
//   picks it up from egress:audit:status.
// - The latest audit: date, provider and result, the model's summary (plain
//   text: never shown as fact), then the claims as in the Code Map validation
//   list: verified (mdi-check-decagram, mint), Unverified
//   (mdi-help-circle-outline, muted) listed separately, rejected struck
//   through. A claim with a valid citation opens in Files.
// - A finished run emits `changed`, so the screen re-reads the stat strip and
//   the destinations (verified claims resolve destinations there).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import EgressAuditDialog from './EgressAuditDialog.vue';
import {
  fetchEgressAuditPreflight, startEgressAudit, cancelEgressAudit, fetchEgressAuditStatus, fetchLatestEgressAudit, onEgressAuditEvent,
} from '../../data/insightData.js';
import { claimGroups, auditResultText, AUDIT_ACTIVE_STATES } from '../../lib/egressAuditModel.js';

const emit = defineEmits(['changed']);
const store = useInsightStore();

const audit = ref(null);
const loaded = ref(false);
const run = ref(null);
const preflight = ref(null);
const error = ref(null);
const busy = ref(false);
let off = () => {};

async function loadLatest() {
  const res = await fetchLatestEgressAudit();
  audit.value = res?.ok ? res.audit ?? null : null;
  loaded.value = true;
}

async function loadStatus() {
  const res = await fetchEgressAuditStatus();
  run.value = res?.ok ? res.run ?? null : null;
}

onMounted(() => {
  loadLatest();
  loadStatus();
  off = onEgressAuditEvent((e) => {
    run.value = e?.run ?? null;
    if (e?.type === 'done' || e?.type === 'failed') {
      if (e.type === 'failed' && e.run?.error) error.value = e.run.error;
      loadLatest();
      emit('changed');
    }
  });
});
onBeforeUnmount(() => off());

const running = computed(() => AUDIT_ACTIVE_STATES.includes(run.value?.state));
const groups = computed(() => claimGroups(audit.value));
const result = computed(() => (audit.value ? auditResultText({ status: audit.value.status, ...audit.value.counts }) : ''));
const when = computed(() => {
  const at = Number(audit.value?.createdAt);
  return Number.isFinite(at) && at > 0 ? new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ') : '';
});

async function openDialog() {
  if (busy.value || running.value) return;
  error.value = null;
  busy.value = true;
  const pre = await fetchEgressAuditPreflight();
  busy.value = false;
  if (!pre?.ok) {
    error.value = pre?.message ?? 'The audit cannot run now.';
    return;
  }
  preflight.value = pre;
}

async function confirm({ provider }) {
  preflight.value = null;
  const res = await startEgressAudit({ provider });
  if (!res?.ok) {
    error.value = res?.message ?? 'The audit could not start.';
    return;
  }
  await loadStatus();
}

async function cancel() {
  await cancelEgressAudit();
}

const open = (c) => {
  if (c.openable) store.openFileAt(c.path, c.line, c.line);
};
const label = { fontSize: '.6rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--om-text-muted)' };
</script>

<template>
  <div data-test="eg-audit" style="flex:1;min-height:0;overflow:auto;padding:14px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:10px">
      <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
        <div style="font-size:.88rem;font-weight:600;color:var(--om-text-strong)">Phone-home audit</div>
        <div style="font-size:.72rem;color:var(--om-text-muted)">An AI resolves dynamic destinations, looks for missed calls and judges each flagged destination. Every claim cites path:line and is checked.</div>
      </div>
      <button v-if="running" data-test="eg-audit-cancel" class="om-btn om-btn--secondary" @click="cancel" style="font-size:.72rem;padding:4px 10px"><span class="mdi mdi-stop-circle-outline"></span>Cancel</button>
      <button v-else data-test="eg-audit-run" class="om-btn om-btn--primary" :disabled="busy" @click="openDialog" style="font-size:.74rem;padding:5px 12px"><span class="mdi mdi-shield-search"></span>{{ audit ? 'Run again' : 'Run audit' }}</button>
    </div>

    <div v-if="running" data-test="eg-audit-running" style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)">
      <span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>
      {{ run.state === 'validating' ? 'Checking the claims against the code…' : 'Auditing with ' + (run.label || run.provider) + '…' }}
      <span v-if="run.filesRead" style="font-family:var(--font-mono)">{{ run.filesRead }} files read</span>
    </div>
    <div v-if="error" data-test="eg-audit-error" style="font-size:.72rem;color:var(--om-danger)">{{ error }}</div>

    <div v-if="loaded && !audit && !running" data-test="eg-audit-empty" style="padding:28px;text-align:center;font-size:.78rem;color:var(--om-text-muted)">No phone-home audit has run on this commit.</div>

    <template v-if="audit">
      <div data-test="eg-audit-meta" style="display:flex;align-items:center;gap:10px;font-size:.72rem;color:var(--om-text-muted)">
        <span style="font-family:var(--font-mono)">{{ when }}</span>
        <span>{{ audit.model || audit.provider }}</span>
        <span data-test="eg-audit-result" :style="{ marginLeft: 'auto', color: audit.status === 'failed' ? 'var(--om-danger)' : 'var(--om-text-value)' }">{{ result }}</span>
      </div>

      <div v-if="audit.status === 'failed'" data-test="eg-audit-failed" style="font-size:.76rem;color:var(--om-text);line-height:1.5">The last audit failed: {{ audit.summaryMd }}</div>
      <div v-else-if="audit.summaryMd" style="display:flex;flex-direction:column;gap:6px">
        <div :style="label">Summary (AI; only the verified claims below are checked)</div>
        <div data-test="eg-audit-summary" style="font-size:.78rem;line-height:1.55;color:var(--om-text-value);white-space:pre-wrap">{{ audit.summaryMd }}</div>
      </div>

      <div v-for="g in groups" :key="g.k" data-test="eg-audit-group" :data-verdict="g.k" style="display:flex;flex-direction:column;gap:4px">
        <div :style="label">{{ g.label }} ({{ g.rows.length }})</div>
        <div v-for="c in g.rows" :key="c.key" data-test="eg-claim" :data-verdict="g.k"
          style="display:flex;gap:8px;padding:7px 0;border-bottom:1px solid var(--om-border);align-items:flex-start">
          <span data-test="eg-claim-mark" :class="'mdi ' + c.mark.icon" :title="c.mark.label" :style="{ color: c.mark.color, fontSize: '.95rem', flexShrink: 0 }"></span>
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0;flex:1">
            <div :style="{ display: 'flex', gap: '8px', alignItems: 'baseline', fontSize: '.76rem', color: 'var(--om-text-strong)', textDecoration: c.mark.strike ? 'line-through' : 'none' }">
              <span data-test="eg-claim-title" style="font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ c.title }}</span>
              <span style="font-size:.66rem;color:var(--om-text-muted)">{{ c.type }}</span>
              <span v-if="g.k === 'unverified'" data-test="eg-claim-unverified" style="font-size:.64rem;color:var(--om-text-muted)">Unverified</span>
              <span v-if="c.phonesHome === true" style="font-size:.64rem;color:var(--om-warning)">sends without user action</span>
            </div>
            <div v-if="c.statement" data-test="eg-claim-statement" :style="{ fontSize: '.72rem', color: 'var(--om-text-value)', textDecoration: c.mark.strike ? 'line-through' : 'none' }">{{ c.statement }}</div>
            <div style="display:flex;gap:8px;font-size:.66rem;color:var(--om-text-muted)">
              <span v-if="c.cite" data-test="eg-claim-cite" role="button" :tabindex="c.openable ? 0 : -1" @click="open(c)" @keydown.enter="open(c)"
                :style="{ fontFamily: 'var(--font-mono)', color: c.openable ? 'var(--om-teal)' : 'var(--om-text-muted)', cursor: c.openable ? 'pointer' : 'default', textDecoration: c.mark.strike ? 'line-through' : 'none' }">{{ c.cite }}</span>
              <span data-test="eg-claim-reason">{{ c.reason }}</span>
            </div>
          </div>
        </div>
      </div>
      <div v-if="audit.status === 'ok' && !groups.length" style="font-size:.74rem;color:var(--om-text-muted)">The audit made no claims.</div>
    </template>

    <EgressAuditDialog v-if="preflight" :preflight="preflight" @confirm="confirm" @cancel="preflight = null" />
  </div>
</template>
