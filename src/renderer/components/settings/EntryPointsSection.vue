<script setup>
// Repository Settings → Entry points (epic 27 FR-167, FLOW-005): the open
// repo's user entry points, a file path (its top-level code is the handler)
// or path#symbol. Add and remove save through settings.setEntryPoints; main
// validates again (src/shared/files/userEntryPoints.js). Entries the head
// commit's Transform could not resolve (unknown file or symbol, ambiguous
// symbol, excluded file) are flagged with the reason. The list applies from
// the next analysis, so a change offers "Re-analyse now": a toast and the
// in-panel notice, which emit `reanalyse` (the parent runs the ⌘R refresh).
import { computed, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { getUserEntryPoints, saveUserEntryPoints, normaliseUserEntryPoint } from '../../data/insightData.js';
import { userEntryStatus } from '../../lib/flowReachModel.js';
import OmButton from '../ds/OmButton.vue';
import MetricTip from '../ds/MetricTip.vue';

const emit = defineEmits(['reanalyse']);
const store = useInsightStore();
const repoStore = useRepoStore();

const HELP = 'Add a file (its top-level code is the handler) or path#symbol, for example src/cli.js or src/app.js#Runner.start. Insight walks the call graph from each one, like a detected entry point.';

const entries = ref([]);
const pending = ref(false);
const draft = ref('');
const error = ref(null);
const saving = ref(false);
const hasRepo = computed(() => !!repoStore.repo);

async function load() {
  const repoId = repoStore.repo?.repoId ?? null;
  error.value = null;
  draft.value = '';
  if (!repoId) {
    entries.value = [];
    pending.value = false;
    return;
  }
  const state = await getUserEntryPoints();
  if ((repoStore.repo?.repoId ?? null) !== repoId) return;
  entries.value = Array.isArray(state?.entries) ? state.entries : [];
  pending.value = !!state?.pending;
}
watch(() => repoStore.repo?.repoId ?? null, load, { immediate: true });

const rows = computed(() => entries.value.map((e) => ({ spec: e.spec, ...userEntryStatus(e.status) })));

/** Saves the spec list `next`; resolves to the error message, or null. */
async function save(next) {
  saving.value = true;
  try {
    const result = await saveUserEntryPoints(next);
    if (!result?.ok) return result?.message || 'Could not save the entry points.';
    const saved = Array.isArray(result.entries) ? result.entries : next;
    const known = new Map(entries.value.map((e) => [e.spec, e]));
    // Kept entries keep their last status; new ones are not applied yet.
    entries.value = saved.map((spec) => known.get(spec) ?? { spec, status: 'pending', resolved: null });
    pending.value = !!result.pending;
  } finally {
    saving.value = false;
  }
  if (pending.value) store.toast('Entry points saved · re-analyse to apply', { label: 'Re-analyse now', run: () => emit('reanalyse') });
  return null;
}

async function add() {
  if (!hasRepo.value || saving.value || !draft.value.trim()) return;
  const checked = normaliseUserEntryPoint(draft.value);
  if (!checked.ok) {
    error.value = checked.message;
    return;
  }
  const specs = entries.value.map((e) => e.spec);
  if (specs.includes(checked.value)) {
    draft.value = '';
    return;
  }
  const message = await save([...specs, checked.value]);
  error.value = message;
  if (!message) draft.value = '';
}

async function remove(spec) {
  if (!hasRepo.value || saving.value) return;
  error.value = await save(entries.value.map((e) => e.spec).filter((s) => s !== spec));
}

const onInput = (e) => { draft.value = e.target.value; error.value = null; };
const onKeydown = (e) => { if (e.key === 'Enter') { e.preventDefault?.(); add(); } };
</script>

<template>
  <div data-entry-points style="margin-top:12px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <MetricTip metric="entry_point" placement="bottom" style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Entry points</MetricTip>
      <div v-for="r in rows" :key="r.spec" :data-entry-point="r.spec" :data-unresolved="String(r.unresolved)" style="display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:4px;background:var(--om-inset)">
        <span :class="'mdi ' + (r.unresolved ? 'mdi-alert-circle-outline' : r.label ? 'mdi-clock-outline' : 'mdi-check-circle-outline')" :style="{ color: r.unresolved ? 'var(--om-warning)' : 'var(--om-text-muted)' }"></span>
        <span style="flex:1;min-width:0;font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.spec">{{ r.spec }}</span>
        <span v-if="r.label" :data-entry-point-flag="r.unresolved ? 'unresolved' : 'pending'" :title="r.tip" :style="{ fontSize: '.62rem', fontWeight: 600, padding: '0 6px', borderRadius: '999px', whiteSpace: 'nowrap', background: r.unresolved ? 'var(--om-tone-yellow-bg)' : 'var(--om-tone-neutral-bg)', color: r.unresolved ? 'var(--om-tone-yellow-fg)' : 'var(--om-tone-neutral-fg)' }">{{ r.label }}</span>
        <button data-entry-point-remove type="button" class="om-ghost-icon" :disabled="!hasRepo || saving" :title="'Remove ' + r.spec" :aria-label="'Remove ' + r.spec" @click="remove(r.spec)" style="color:var(--om-text-muted);font-size:.8rem;padding:0 2px"><span class="mdi mdi-close"></span></button>
      </div>
      <span v-if="hasRepo && !rows.length" data-entry-points-empty style="font-size:.72rem;color:var(--om-text-muted)">None. Detected entry points (mains, routes, commands, jobs, handlers, public API, tests) are always used.</span>
      <div style="display:flex;gap:8px;align-items:center">
        <input data-entry-point-input class="om-input" :value="draft" @input="onInput" @keydown="onKeydown" :disabled="!hasRepo" placeholder="path or path#symbol" spellcheck="false" style="flex:1;font-size:.74rem;font-family:var(--font-mono)">
        <OmButton data-entry-point-add variant="secondary" icon="plus" :disabled="!hasRepo || saving || !draft.trim()" @click="add">Add</OmButton>
      </div>
      <span v-if="error" data-entry-point-error style="font-size:.68rem;color:var(--om-danger)">{{ error }}</span>
      <span v-if="!hasRepo" style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to add entry points.</span>
      <span data-entry-point-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>
      <div v-if="hasRepo && pending" data-entry-points-pending style="display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.74rem">
        <span class="mdi mdi-information-outline"></span><span style="flex:1">Changes apply after re-analysis</span>
        <OmButton data-entry-points-reanalyse variant="secondary" icon="refresh" :disabled="repoStore.busy" @click="emit('reanalyse')">Re-analyse now</OmButton>
      </div>
    </div>
  </div>
</template>
