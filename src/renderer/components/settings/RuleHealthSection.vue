<script setup>
// Settings → Rule health (XLAP-025, epic 41 §6, FR-213), from the XLAP-024
// antipatterns:rule-health and settings:show-audit-findings bridge.
// - A table per rule × language for the open repository: the maturity and the
//   local counts across every analysed snapshot: shown, fixed (disappeared
//   after a code change), dismissed (by reason in the tooltip) and noise-budget
//   trips. A rule × language that tripped its noise budget is flagged.
// - The developer setting "Show unverified anti-pattern findings", app-wide and
//   off by default, with what it does: `audit` findings appear in the Code
//   Quality Anti-patterns panel marked "Unverified", for labelling only. The
//   counts here follow it, so they are re-read when it changes.
import { computed, ref, watch } from 'vue';
import { useRepoStore } from '../../stores/repoStore.js';
import { fetchAntipatternRuleHealth, getShowAuditFindings, saveShowAuditFindings } from '../../data/insightData.js';

const repoStore = useRepoStore();

const SHOW_AUDIT_LABEL = 'Show unverified anti-pattern findings (developer)';
const SHOW_AUDIT_HELP =
  'Also shows findings of rules at audit maturity: rules that have not yet passed their precision gates for that language. They appear on the Code Quality screen marked "Unverified", and count in Rule health. For labelling a rule\'s findings only; leave it off to judge a codebase.';
const HELP =
  'Per rule and language: its maturity and, across this repository\'s analysed snapshots, how many findings were shown, fixed (gone after a code change), dismissed, and how often the rule went over its noise budget. A rule that floods the results does not fit this codebase.';
const COLS = Object.freeze([
  ['Rule', false], ['Language', false], ['Maturity', false], ['Shown', true], ['Fixed', true], ['Dismissed', true], ['Noise-budget trips', true],
]);
const MATURITY_LABELS = Object.freeze({ audit: 'Audit', warning: 'Warning', default: 'Default' });
const GRID = 'display:grid;grid-template-columns:minmax(0,2.2fr) minmax(0,1fr) 72px 52px 48px 68px 84px;gap:8px;align-items:center';

const showAudit = ref(false);
const savingAudit = ref(false);
const health = ref(null);
const error = ref(null);
const hasRepo = computed(() => !!repoStore.repo);
let seq = 0;

getShowAuditFindings().then((v) => {
  if (!savingAudit.value) showAudit.value = v;
});

async function load() {
  const s = ++seq;
  if (!repoStore.repo?.repoId) {
    health.value = null;
    return;
  }
  const h = await fetchAntipatternRuleHealth();
  if (s !== seq) return;
  health.value = h && Array.isArray(h.rules) ? h : null;
}
watch(() => repoStore.repo?.repoId ?? null, load, { immediate: true });

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const fmt = (v) => num(v).toLocaleString('en-US');

const rows = computed(() =>
  (health.value?.rules ?? []).map((r) => {
    const d = r.dismissed ?? {};
    return {
      key: `${r.ruleId}\u0000${r.language}`,
      ruleId: r.ruleId,
      language: r.language,
      message: r.message || '',
      maturity: r.maturity,
      maturityLabel: MATURITY_LABELS[r.maturity] ?? String(r.maturity ?? ''),
      shown: fmt(r.shown),
      fixed: fmt(r.fixed),
      dismissed: fmt(d.total),
      dismissedTip: `${fmt(d.not_a_problem)} not a problem · ${fmt(d.intended)} intended`,
      trips: fmt(r.noiseBudgetTrips),
      flagged: num(r.noiseBudgetTrips) > 0,
    };
  }),
);
const snapshotsText = computed(() => {
  const n = num(health.value?.snapshots);
  return `Across ${fmt(n)} analysed ${n === 1 ? 'snapshot' : 'snapshots'}.`;
});

async function toggleShowAudit() {
  if (savingAudit.value) return;
  savingAudit.value = true;
  error.value = null;
  try {
    const v = await saveShowAuditFindings(!showAudit.value);
    if (v === null) {
      error.value = 'Could not save the setting.';
      return;
    }
    showAudit.value = v;
  } finally {
    savingAudit.value = false;
  }
  await load();
}

const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const maturityStyle = (m) => ({
  fontSize: '.62rem', padding: '0 6px', borderRadius: '999px', justifySelf: 'start',
  background: m === 'audit' ? 'var(--om-tone-yellow-bg)' : 'var(--om-tone-neutral-bg)',
  color: m === 'audit' ? 'var(--om-tone-yellow-fg)' : 'var(--om-tone-neutral-fg)',
});
</script>

<template>
  <div data-rule-health style="display:flex;flex-direction:column">
    <div style="display:flex;align-items:center;gap:16px;padding:14px 16px;border-bottom:1px solid var(--om-border)">
      <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:0">
        <span data-show-audit-label style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">{{ SHOW_AUDIT_LABEL }}</span>
        <span data-show-audit-help style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">{{ SHOW_AUDIT_HELP }}</span>
      </div>
      <div data-show-audit-toggle role="switch" :aria-checked="String(showAudit)" :aria-label="SHOW_AUDIT_LABEL" :aria-disabled="String(savingAudit)" @click="toggleShowAudit" :style="toggleStyle(showAudit)"><div :style="knobStyle(showAudit)"></div></div>
    </div>
    <div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px">
      <span data-rule-health-title :style="HEADING_STYLE">Rule health</span>
      <span data-rule-health-help style="font-size:.72rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>
      <span v-if="error" data-rule-health-error role="alert" style="font-size:.7rem;color:var(--om-danger)">{{ error }}</span>
      <span v-if="!hasRepo" data-rule-health-no-repo style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to see its rule health.</span>
      <span v-else-if="!rows.length" data-rule-health-empty style="font-size:.72rem;color:var(--om-text-muted)">No rule health yet. Analyse the repository first.</span>
      <template v-else>
        <div role="table" aria-label="Rule health" style="display:flex;flex-direction:column">
          <div role="row" :style="GRID + ';padding:4px 0;border-bottom:1px solid var(--om-border);font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)'">
            <span v-for="[c, right] in COLS" :key="c" data-rule-health-col role="columnheader" :style="right ? 'text-align:right' : undefined">{{ c }}</span>
          </div>
          <div v-for="r in rows" :key="r.key" data-rule-health-row role="row" :data-rule="r.ruleId" :data-language="r.language" :data-maturity="r.maturity" :data-noise-flagged="String(r.flagged)" :style="GRID + ';padding:5px 0;border-bottom:1px solid var(--om-border);font-size:.72rem;color:var(--om-text)'">
            <span data-cell="rule" role="cell" :title="r.message || r.ruleId" style="font-family:var(--font-mono);font-size:.66rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.ruleId }}</span>
            <span data-cell="language" role="cell" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-value)">{{ r.language }}</span>
            <span data-cell="maturity" role="cell" :style="maturityStyle(r.maturity)">{{ r.maturityLabel }}</span>
            <span data-cell="shown" role="cell" style="font-family:var(--font-mono);text-align:right">{{ r.shown }}</span>
            <span data-cell="fixed" role="cell" style="font-family:var(--font-mono);text-align:right">{{ r.fixed }}</span>
            <span data-cell="dismissed" role="cell" :title="r.dismissedTip" style="font-family:var(--font-mono);text-align:right">{{ r.dismissed }}</span>
            <span data-cell="trips" role="cell" :title="r.flagged ? 'Went over its noise budget: this rule may not fit this codebase' : undefined" :style="{ fontFamily: 'var(--font-mono)', textAlign: 'right', color: r.flagged ? 'var(--om-tone-yellow-fg)' : undefined }">{{ r.trips }}</span>
          </div>
        </div>
        <span data-rule-health-snapshots style="font-size:.64rem;color:var(--om-text-muted)">{{ snapshotsText }}</span>
      </template>
    </div>
  </div>
</template>
