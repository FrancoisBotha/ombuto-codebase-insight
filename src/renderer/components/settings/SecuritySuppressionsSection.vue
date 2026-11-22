<script setup>
// Repository Settings → Suppressions (SECF-008, epic 29 FR-177): the open
// repo's security suppression rules, a rule id and an optional path glob
// (the exclusions syntax; empty = every file). Add and remove save through
// settings.addSecuritySuppression / removeSecuritySuppression; main validates
// again (src/shared/security/suppressionRules.js). Transform keeps matching
// findings with suppressed = 1 and reason repo, so they are hidden by default
// and counted under the Security screen's Suppressed filter. The rules apply
// from the next analysis (no blob is re-matched), so a change offers
// "Re-analyse now": a toast and the in-panel notice, which emit `reanalyse`
// (the parent runs the ⌘R refresh).
import { computed, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import {
  getSecuritySuppressions,
  addSecuritySuppression,
  removeSecuritySuppression,
  normaliseSuppressionRule,
} from '../../data/insightData.js';
import OmButton from '../ds/OmButton.vue';

const emit = defineEmits(['reanalyse']);
const store = useInsightStore();
const repoStore = useRepoStore();

const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const HELP =
  'Hide a security rule\'s findings for this repository: enter its rule id (shown with each finding) and, optionally, a path glob such as test/ or **/*.spec.js. Suppressed findings are kept and counted under the Security screen\'s Suppressed filter. For one line, add an "insight-ignore: <rule-id>" comment instead.';

const rules = ref([]);
const pending = ref(false);
const ruleDraft = ref('');
const pathDraft = ref('');
const error = ref(null);
const saving = ref(false);
const hasRepo = computed(() => !!repoStore.repo);

async function load() {
  const repoId = repoStore.repo?.repoId ?? null;
  error.value = null;
  ruleDraft.value = '';
  pathDraft.value = '';
  pending.value = false;
  if (!repoId) {
    rules.value = [];
    return;
  }
  const state = await getSecuritySuppressions();
  if ((repoStore.repo?.repoId ?? null) !== repoId) return;
  rules.value = Array.isArray(state?.rules) ? state.rules : [];
}
watch(() => repoStore.repo?.repoId ?? null, load, { immediate: true });

const keyOf = (r) => `${r.ruleId}\u0000${r.path ?? ''}`;

/** Runs an add or remove; resolves to the error message, or null. */
async function change(op, rule, fallback) {
  saving.value = true;
  try {
    const result = await op(rule);
    if (!result?.ok) return result?.message || fallback;
    if (Array.isArray(result.rules)) rules.value = result.rules;
    pending.value = result.pending !== false;
  } finally {
    saving.value = false;
  }
  if (pending.value) store.toast('Suppressions saved · re-analyse to apply', { label: 'Re-analyse now', run: () => emit('reanalyse') });
  return null;
}

async function add() {
  if (!hasRepo.value || saving.value || !ruleDraft.value.trim()) return;
  const checked = normaliseSuppressionRule({ ruleId: ruleDraft.value, path: pathDraft.value });
  if (!checked.ok) {
    error.value = checked.message;
    return;
  }
  if (rules.value.some((r) => keyOf(r) === keyOf(checked.value))) {
    ruleDraft.value = '';
    pathDraft.value = '';
    return;
  }
  const message = await change(addSecuritySuppression, checked.value, 'Could not save the suppression rule.');
  error.value = message;
  if (!message) {
    ruleDraft.value = '';
    pathDraft.value = '';
  }
}

async function remove(rule) {
  if (!hasRepo.value || saving.value) return;
  error.value = await change(removeSecuritySuppression, { ruleId: rule.ruleId, path: rule.path ?? null }, 'Could not remove the suppression rule.');
}

const onRuleInput = (e) => { ruleDraft.value = e.target.value; error.value = null; };
const onPathInput = (e) => { pathDraft.value = e.target.value; error.value = null; };
const onKeydown = (e) => { if (e.key === 'Enter') { e.preventDefault?.(); add(); } };
</script>

<template>
  <div data-security-suppressions style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <span data-repo-settings-heading :style="HEADING_STYLE">Suppressions</span>
      <div v-for="r in rules" :key="keyOf(r)" data-security-suppression :data-rule-id="r.ruleId" :data-path="r.path ?? ''" style="display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:4px;background:var(--om-inset)">
        <span class="mdi mdi-shield-off-outline" style="color:var(--om-text-muted)"></span>
        <span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);white-space:nowrap" :title="r.ruleId">{{ r.ruleId }}</span>
        <span style="flex:1;min-width:0;font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.path ?? 'All files'">{{ r.path ?? 'All files' }}</span>
        <button data-security-suppression-remove type="button" class="om-ghost-icon" :disabled="!hasRepo || saving" :title="'Remove ' + r.ruleId" :aria-label="'Remove ' + r.ruleId" @click="remove(r)" style="color:var(--om-text-muted);font-size:.8rem;padding:0 2px"><span class="mdi mdi-close"></span></button>
      </div>
      <span v-if="hasRepo && !rules.length" data-security-suppressions-empty style="font-size:.72rem;color:var(--om-text-muted)">None. Inline insight-ignore comments still apply.</span>
      <div style="display:flex;gap:8px;align-items:center">
        <input data-security-suppression-rule class="om-input" :value="ruleDraft" @input="onRuleInput" @keydown="onKeydown" :disabled="!hasRepo" placeholder="rule id" spellcheck="false" aria-label="Rule id" style="flex:1;font-size:.74rem;font-family:var(--font-mono)">
        <input data-security-suppression-path class="om-input" :value="pathDraft" @input="onPathInput" @keydown="onKeydown" :disabled="!hasRepo" placeholder="path glob (optional)" spellcheck="false" aria-label="Path glob" style="flex:1;font-size:.74rem;font-family:var(--font-mono)">
        <OmButton data-security-suppression-add variant="secondary" icon="plus" :disabled="!hasRepo || saving || !ruleDraft.trim()" @click="add">Add</OmButton>
      </div>
      <span v-if="error" data-security-suppression-error style="font-size:.68rem;color:var(--om-danger)">{{ error }}</span>
      <span v-if="!hasRepo" style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to add suppression rules.</span>
      <span data-security-suppression-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>
      <div v-if="hasRepo && pending" data-security-suppressions-pending style="display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.74rem">
        <span class="mdi mdi-information-outline"></span><span style="flex:1">Changes apply after re-analysis</span>
        <OmButton data-security-suppressions-reanalyse variant="secondary" icon="refresh" :disabled="repoStore.busy" @click="emit('reanalyse')">Re-analyse now</OmButton>
      </div>
    </div>
  </div>
</template>
