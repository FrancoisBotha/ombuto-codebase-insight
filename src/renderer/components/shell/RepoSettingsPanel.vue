<script setup>
// Repository Settings panel (epic 15 §14, EXCL-009): settings that belong to
// the open repo only. The header names the repo and its full path. It holds
// Ignored Paths (FR-096), moved here from the app-wide Settings → Analysis
// section with unchanged behaviour. Opened from the repo name in the title
// bar and the "Repository settings" palette entry; App.vue renders it while
// state.rset is set and a repo is open.
import { computed, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { getExclusions, setExclusions, normalisePattern } from '../../data/insightData.js';
import OmButton from '../ds/OmButton.vue';

const store = useInsightStore();
const repoStore = useRepoStore();

const repoName = computed(() => repoStore.repo?.name || '');
const repoPath = computed(() => repoStore.repo?.path || '');
const close = () => store.closeRepoSettings();

// --- Ignored Paths: the open repo's exclusions (epic 15 FR-096) ---
const IGNORED_HELP = 'Folders end with /, for example .ombutocode/. A pattern without / matches file names anywhere, for example *.min.js. .gitignore is always respected.';
const ignored = ref([]);
const ignoredPending = ref(false);
const ignoredInput = ref('');
const ignoredError = ref(null);
const ignoredSaving = ref(false);
const hasRepo = computed(() => !!repoStore.repo);

async function loadIgnored() {
  const repoId = repoStore.repo?.repoId ?? null;
  ignoredError.value = null;
  ignoredInput.value = '';
  if (!repoId) {
    ignored.value = [];
    ignoredPending.value = false;
    return;
  }
  const state = await getExclusions();
  // A repo switch while the query was in flight: the answer is for the old repo.
  if ((repoStore.repo?.repoId ?? null) !== repoId) return;
  ignored.value = Array.isArray(state?.patterns) ? state.patterns : [];
  ignoredPending.value = !!state?.pending;
}
// Switching repo while the panel is open loads the new repo's list.
watch(() => repoStore.repo?.repoId ?? null, loadIgnored, { immediate: true });

/** Saves `next`; resolves to the main-side error message, or null on success. */
async function saveIgnored(next) {
  ignoredSaving.value = true;
  try {
    const result = await setExclusions(next);
    if (!result?.ok) return result?.message || 'Could not save the exclusions.';
    ignored.value = Array.isArray(result.patterns) ? result.patterns : next;
    ignoredPending.value = !!result.pending;
    return null;
  } finally {
    ignoredSaving.value = false;
  }
}

async function addIgnored(e) {
  if (e.key !== 'Enter' || !hasRepo.value || ignoredSaving.value) return;
  e.preventDefault();
  if (!ignoredInput.value.trim()) return;
  const checked = normalisePattern(ignoredInput.value);
  if (!checked.ok) {
    ignoredError.value = checked.message;
    return;
  }
  const next = ignored.value.includes(checked.pattern) ? ignored.value : [...ignored.value, checked.pattern];
  const message = await saveIgnored(next);
  ignoredError.value = message;
  if (!message) ignoredInput.value = '';
}

async function removeIgnored(pattern) {
  if (!hasRepo.value || ignoredSaving.value) return;
  ignoredError.value = await saveIgnored(ignored.value.filter((x) => x !== pattern));
}

function onIgnoredInput(e) {
  ignoredInput.value = e.target.value;
  ignoredError.value = null;
}

/** "Re-analyse now": the same run as ⌘R, which goes to Indexing. */
const reanalyse = () => {
  close();
  repoStore.refresh();
};
</script>

<template>
  <div @click="close" style="position:absolute;inset:0;z-index:1100;background:rgba(0,0,0,.5);display:flex;justify-content:center;align-items:flex-start;padding-top:64px">
    <div data-repo-settings @click.stop role="dialog" aria-label="Repository Settings" style="width:640px;max-width:calc(100% - 40px);max-height:calc(100% - 100px);background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden">
      <div style="display:flex;align-items:flex-start;gap:12px;padding:14px 18px;border-bottom:1px solid var(--om-border)">
        <div style="width:36px;height:36px;border-radius:6px;background:var(--om-tone-blue-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0"><span class="mdi mdi-folder-cog-outline" style="font-size:1.15rem;color:var(--om-tone-blue-fg)"></span></div>
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px">
          <span data-repo-settings-title style="font-size:.72rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label)">Repository Settings</span>
          <span data-repo-settings-name style="font-family:var(--font-mono);font-size:.92rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ repoName }}</span>
          <span data-repo-settings-path :title="repoPath" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ repoPath }}</span>
          <span style="font-size:.7rem;color:var(--om-text-muted)">These settings apply to this repository only.</span>
        </div>
        <button data-repo-settings-close class="om-ghost-icon" @click="close" title="Close  esc" style="color:var(--om-text-muted)"><span class="mdi mdi-close"></span></button>
      </div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px 18px 18px">
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Ignored Paths</span>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
              <span v-for="p in ignored" :key="p" data-ignored-chip style="display:flex;align-items:center;gap:4px;font-family:var(--font-mono);font-size:.7rem;padding:2px 4px 2px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ p }}<span data-ignored-remove @click="removeIgnored(p)" :title="'Remove ' + p" class="mdi mdi-close" style="cursor:pointer;opacity:.7"></span></span>
              <input data-ignored-input :value="ignoredInput" @input="onIgnoredInput" @keydown="addIgnored" :disabled="!hasRepo" placeholder="Add glob, press ⏎" :style="{ border: 'none', outline: 'none', background: 'transparent', color: 'var(--om-text)', fontFamily: 'var(--font-mono)', fontSize: '.72rem', width: '150px', opacity: hasRepo ? 1 : 0.5, cursor: hasRepo ? 'text' : 'not-allowed' }">
            </div>
            <span v-if="ignoredError" data-ignored-error style="font-size:.68rem;color:var(--om-danger)">{{ ignoredError }}</span>
            <span v-if="!hasRepo" data-ignored-norepo style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to choose what to exclude.</span>
            <span data-ignored-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ IGNORED_HELP }}</span>
            <div v-if="hasRepo && ignoredPending" data-ignored-pending style="display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.74rem">
              <span class="mdi mdi-information-outline"></span><span style="flex:1">Changes apply after re-analysis</span>
              <OmButton data-reanalyse variant="secondary" icon="refresh" :disabled="repoStore.busy" @click="reanalyse">Re-analyse now</OmButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
