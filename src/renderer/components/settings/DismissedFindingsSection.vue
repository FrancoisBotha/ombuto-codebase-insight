<script setup>
// Repository Settings → Dismissed findings (XLAP-023, epic 41 §6, FR-211): the
// open repo's dismissed anti-pattern findings, newest first, from the
// XLAP-022 antipatterns:dismissals bridge. Each names the consequence (the
// rule's message), the rule id, its last known path and the reason; "Restore"
// deletes the dismissal, so the finding shows again in the Code Quality
// Anti-patterns panel on its next read (no re-run). Dismissals live in the
// app's per-repo database, never in the analysed repository.
import { computed, ref, watch } from 'vue';
import { useRepoStore } from '../../stores/repoStore.js';
import { fetchDismissedAntipatternFindings, restoreAntipatternFinding } from '../../data/insightData.js';

const repoStore = useRepoStore();

const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const HELP =
  'Anti-pattern findings dismissed from the Code Quality screen as "not a problem" or "intended". They stay hidden, and out of the score, until restored. Dismissals are kept in the app, never in the repository.';
const REASON_LABELS = Object.freeze({ not_a_problem: 'Not a problem', intended: 'Intended' });

const items = ref([]);
const error = ref(null);
const restoring = ref(null);
const hasRepo = computed(() => !!repoStore.repo);

async function load() {
  const repoId = repoStore.repo?.repoId ?? null;
  error.value = null;
  if (!repoId) {
    items.value = [];
    return;
  }
  const list = await fetchDismissedAntipatternFindings();
  if ((repoStore.repo?.repoId ?? null) !== repoId) return;
  items.value = Array.isArray(list) ? list : [];
}
watch(() => repoStore.repo?.repoId ?? null, load, { immediate: true });

const reasonLabel = (r) => REASON_LABELS[r] ?? String(r ?? '');
/** Unix seconds → YYYY-MM-DD; '' when absent. */
const dateOf = (s) => (typeof s === 'number' && Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(0, 10) : '');

async function restore(item) {
  if (restoring.value) return;
  restoring.value = item.fingerprint;
  error.value = null;
  try {
    const r = await restoreAntipatternFinding(item.fingerprint);
    if (!r) {
      error.value = 'Could not restore the finding.';
      return;
    }
    items.value = items.value.filter((x) => x.fingerprint !== item.fingerprint);
  } finally {
    restoring.value = null;
  }
}
</script>

<template>
  <div data-dismissed-findings style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <span data-repo-settings-heading :style="HEADING_STYLE">Dismissed findings</span>
      <div v-for="d in items" :key="d.fingerprint" data-dismissed-finding :data-fingerprint="d.fingerprint" :data-reason="d.reason" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;background:var(--om-inset)">
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
          <span style="font-size:.74rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.message || d.ruleId">{{ d.message || d.ruleId }}</span>
          <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.path">{{ d.ruleId }} · {{ d.path }}</span>
          <span style="font-size:.64rem;color:var(--om-text-muted)"><span data-dismissed-finding-reason>{{ reasonLabel(d.reason) }}</span><template v-if="dateOf(d.dismissedAt)"> · {{ dateOf(d.dismissedAt) }}</template><template v-if="!d.inCommit"> · Not in the analysed commit</template></span>
        </div>
        <button data-dismissed-finding-restore type="button" class="om-ghost-icon" :disabled="!!restoring" :title="'Restore: show this finding again'" :aria-label="'Restore ' + d.ruleId" @click="restore(d)" style="font-size:.7rem;color:var(--om-mint);padding:0 4px;white-space:nowrap">Restore</button>
      </div>
      <span v-if="hasRepo && !items.length" data-dismissed-findings-empty style="font-size:.72rem;color:var(--om-text-muted)">None.</span>
      <span v-if="error" data-dismissed-findings-error style="font-size:.68rem;color:var(--om-danger)">{{ error }}</span>
      <span v-if="!hasRepo" style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to see its dismissed findings.</span>
      <span data-dismissed-findings-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>
    </div>
  </div>
</template>
