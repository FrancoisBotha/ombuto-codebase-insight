<script setup>
// Repository Settings screen (epic 33 FR-190, REPSET-003; was the EXCL-009
// modal panel): settings that belong to the open repo only. Screen id
// 'repo-settings', a normal navigation-history location. Opened from the
// sidebar item under the Repository header, the repo name in the title bar,
// the "Repository settings" palette entry and store.openRepoSettings()
// callers. It uses the Settings screen's card layout and width. The header
// names the repo and its full path. Cards, in order: Analysis (REPSET-005: the
// open commit's Languages detected, read-only, then
// components/settings/AnalysisOptions.vue bound to this repo's own
// preferences), Ignored Paths, Risks and Entry points (moved from the panel
// unchanged), Suppressions (SECF-008), then Appearance (the per-repo title bar colour, REPSET-004;
// moved to the bottom by REPSET-007).
// Open at an option (epic 32 §6, PIPE-005; moved here from Settings by
// REPSET-005): `sfocus` names an Analysis row by its data attribute (without
// `data-`), e.g. the Analysis Pipeline's "Off in Repository Settings" link
// sets 'semantic-search'. The row scrolls into view once, then the request is
// cleared.
// Ignored Paths (epic 15 FR-096): moved from the app-wide Settings → Analysis
// section with unchanged behaviour.
// Risks (epic 5 FR-150, OVHS-007): the switch "Count single-owner files as
// risks". The setting is 'auto' (default), true or false; in automatic mode the
// switch shows the effective value and why, from the overview's ownershipRisks
// status (authors in the analysed history). Once overridden, "Reset to
// automatic" stores 'auto' again. A change applies after re-analysis: like an
// exclusion change it raises a "Re-analyse now" toast and notice.
// Entry points (epic 27 FR-167, FLOW-005): the user entry points list, a file
// or path#symbol per entry, with unresolved entries flagged; a change offers
// "Re-analyse now" the same way (components/settings/EntryPointsSection.vue).
// Suppressions (epic 29 FR-177, SECF-008): the repo's security suppression
// rules, a rule id and an optional path glob; a change offers "Re-analyse
// now" the same way (components/settings/SecuritySuppressionsSection.vue).
// Expected external services (epic 35 §3, EGRS-006): the repo's allowlist of
// host patterns and environment variable names, after Suppressions; changes
// apply at once (components/settings/ExpectedServicesSection.vue).
// Contributors (epic 46 FR-228, AUTHID-010): after Risks, the identities the
// last analysis resolved, suggested same-name merges, merge, split and kind
// actions; a change offers "Re-analyse to apply"
// (components/settings/ContributorsSection.vue). The only place emails show.
// Dismissed findings (epic 41 FR-211, XLAP-023): the anti-pattern findings
// dismissed from the Code Quality screen, each with "Restore"; applies at once
// (components/settings/DismissedFindingsSection.vue).
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import {
  getExclusions, setExclusions, normalisePattern, getOwnershipRisks, saveOwnershipRisks, fetchOverview,
} from '../data/insightData.js';
import { OWNERSHIP_RISKS_AUTO, ownershipRisksStatus, resolveOwnershipRisks } from '../../shared/report/ownershipRisks.js';
import { languageSegments } from '../lib/overviewModel.js';
import OmButton from '../components/ds/OmButton.vue';
import EntryPointsSection from '../components/settings/EntryPointsSection.vue';
import ContributorsSection from '../components/settings/ContributorsSection.vue';
import SecuritySuppressionsSection from '../components/settings/SecuritySuppressionsSection.vue';
import ExpectedServicesSection from '../components/settings/ExpectedServicesSection.vue';
import DismissedFindingsSection from '../components/settings/DismissedFindingsSection.vue';
import TitleBarSwatches from '../components/settings/TitleBarSwatches.vue';
import AnalysisOptions from '../components/settings/AnalysisOptions.vue';

const store = useInsightStore();
const repoStore = useRepoStore();

const repoName = computed(() => repoStore.repo?.name || '');
const repoId = computed(() => repoStore.repo?.repoId ?? null);
const repoPath = computed(() => repoStore.repo?.path || '');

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
// Switching repo while the screen is open loads the new repo's list.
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

// --- Risks: count single-owner files as risks (epic 5 FR-150, OVHS-007) ---
const OWNERSHIP_LABEL = 'Count single-owner files as risks';
const OWNERSHIP_HELP = 'Flags files that one author owns (bus factor 1). Automatic is off for one-author repositories.';
const ownershipSetting = ref(OWNERSHIP_RISKS_AUTO);
// The open commit's ownershipRisks status from the overview (null before the first report).
const ownershipReported = ref(null);
const ownershipError = ref(null);
const ownershipSaving = ref(false);

async function loadOwnership() {
  const repoId = repoStore.repo?.repoId ?? null;
  ownershipError.value = null;
  if (!repoId) {
    ownershipSetting.value = OWNERSHIP_RISKS_AUTO;
    ownershipReported.value = null;
    return;
  }
  const [setting, overview] = await Promise.all([getOwnershipRisks(), fetchOverview()]);
  // A repo switch while the queries were in flight: the answer is for the old repo.
  if ((repoStore.repo?.repoId ?? null) !== repoId) return;
  ownershipSetting.value = setting;
  ownershipReported.value = overview?.ownershipRisks ?? null;
}
watch(() => repoStore.repo?.repoId ?? null, loadOwnership, { immediate: true });

const authorCount = computed(() => {
  const n = ownershipReported.value?.authorCount;
  return Number.isFinite(n) ? n : null;
});
const ownershipAuto = computed(() => ownershipSetting.value === OWNERSHIP_RISKS_AUTO);
/** The value the next analysis uses; null in automatic mode before the first report (author count unknown). */
const ownershipEffective = computed(() => {
  if (!ownershipAuto.value) return ownershipSetting.value;
  return authorCount.value === null ? null : resolveOwnershipRisks(OWNERSHIP_RISKS_AUTO, authorCount.value).counted;
});
const ownershipOn = computed(() => ownershipEffective.value === true);

/** Why automatic mode gives its value, e.g. "Off: this repository has one author". */
const autoReason = computed(() => {
  const n = authorCount.value;
  if (n === null) return 'decided from the number of authors at the next analysis';
  if (n > 1) return `On: this repository has ${n} authors`;
  return n === 0 ? 'Off: no authors in the analysed history' : 'Off: this repository has one author';
});
const ownershipNote = computed(() =>
  ownershipAuto.value
    ? `Automatic: ${autoReason.value}.`
    : `Overridden for this repo: ${ownershipSetting.value ? 'On' : 'Off'}. Automatic would be ${autoReason.value}.`,
);
/** The saved setting differs from what the open commit was reported with: applies after re-analysis. */
const ownershipPending = computed(() => {
  const r = ownershipReported.value;
  if (!hasRepo.value || !r || typeof r.counted !== 'boolean') return false;
  return ownershipRisksStatus({ counted: r.counted, setting: ownershipSetting.value, authorCount: authorCount.value ?? 0 }).pending;
});

async function saveOwnership(value) {
  if (!hasRepo.value || ownershipSaving.value) return;
  ownershipSaving.value = true;
  ownershipError.value = null;
  try {
    const result = await saveOwnershipRisks(value);
    if (!result?.ok) {
      ownershipError.value = result?.message || 'Could not save the single-owner risks setting.';
      return;
    }
    ownershipSetting.value = result.setting ?? value;
  } finally {
    ownershipSaving.value = false;
  }
  // Same offer as an exclusion change (FileView): a toast with "Re-analyse now".
  if (ownershipPending.value) {
    const what = ownershipOn.value ? 'counted as risks' : 'no longer counted as risks';
    store.toast(`Single-owner files ${what} · re-analyse to apply`, { label: 'Re-analyse now', run: reanalyse });
  }
}
const toggleOwnership = () => saveOwnership(!ownershipOn.value);
const resetOwnership = () => saveOwnership(OWNERSHIP_RISKS_AUTO);
const ownershipToggleStyle = computed(() => ({
  width: '34px', height: '18px', borderRadius: '999px', background: ownershipOn.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)',
  position: 'relative', cursor: hasRepo.value ? 'pointer' : 'not-allowed', flexShrink: 0, opacity: hasRepo.value ? 1 : 0.5,
}));
const ownershipKnobStyle = computed(() => ({
  position: 'absolute', top: '2px', left: ownershipOn.value ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s',
}));

// --- Appearance: title bar colour (epic 33 FR-191, REPSET-004) ---
// The open repo's saved colour is insightStore's tbColor (repoStore applies it
// on open and switch). A pick saves it through the REPSET-001 IPC and tints the
// title bar at once (TitleBar's .2s background transition).
const titleBarColor = computed(() => store.state.tbColor ?? null);
const colorSaving = ref(false);
const colorError = ref(null);
async function pickColor(color) {
  if (!hasRepo.value || colorSaving.value) return;
  colorSaving.value = true;
  colorError.value = null;
  try {
    const result = await repoStore.setTitleBarColor(color);
    if (!result?.ok) colorError.value = result?.message || 'Could not save the title bar colour.';
  } finally {
    colorSaving.value = false;
  }
}
watch(() => repoStore.repo?.repoId ?? null, () => { colorError.value = null; });

// --- Analysis (epic 33 FR-190, FR-192, REPSET-005) ---
// Languages detected: the open commit's languages (overview summary, by lines
// of code), read-only; nothing before the repo has been analysed. The options
// below it are AnalysisOptions bound to this repo.
const languages = ref([]);
async function loadLanguages() {
  const id = repoId.value;
  if (!id) {
    languages.value = [];
    return;
  }
  const o = await fetchOverview();
  if (repoId.value !== id) return;
  languages.value = o?.available ? languageSegments(o.summary?.languages) : [];
}
watch(repoId, loadLanguages, { immediate: true });

const root = ref(null);
function focusOption() {
  const id = store.state.sfocus;
  if (typeof id !== 'string' || !/^[a-z-]+$/.test(id)) return;
  nextTick(() => {
    root.value?.querySelector(`[data-${id}]`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    store.setState({ sfocus: null });
  });
}
onMounted(focusOption);
watch(() => store.state.sfocus, focusOption);

/** "Re-analyse now": the same run as ⌘R, which goes to Indexing. */
const reanalyse = () => repoStore.refresh();

/** The uppercase card heading style every card uses (the panel's). */
const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div ref="root" style="flex:1;min-height:0;overflow:auto">
    <div data-repo-settings data-repo-settings-column style="max-width:820px;margin:0 auto;padding:24px 28px 48px;display:flex;flex-direction:column;gap:28px">
      <div style="display:flex;align-items:flex-start;gap:14px">
        <div style="width:40px;height:40px;border-radius:6px;background:var(--om-tone-blue-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0"><span data-repo-settings-icon class="mdi mdi-folder-cog-outline" style="font-size:1.2rem;color:var(--om-tone-blue-fg)"></span></div>
        <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px">
          <span data-repo-settings-title style="font-size:1.25rem;font-weight:600;color:var(--om-text-strong)">Repository Settings</span>
          <span data-repo-settings-name style="font-family:var(--font-mono);font-size:.92rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ repoName }}</span>
          <span data-repo-settings-path :title="repoPath" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ repoPath }}</span>
          <span data-repo-settings-scope style="font-size:.76rem;color:var(--om-text-muted)">These settings apply to this repository only.</span>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px">
        <!-- Analysis: Languages detected and the repo's own Analysis options (REPSET-005). -->
        <div data-repo-settings-section="analysis">
          <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
            <div style="padding:12px 14px 0;display:flex;flex-direction:column;gap:8px">
              <span data-repo-settings-heading :style="HEADING_STYLE">Analysis</span>
            </div>
            <div data-languages style="padding:8px 14px 12px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
              <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Languages Detected</span>
              <div v-if="languages.length" style="display:flex;flex-wrap:wrap;gap:14px">
                <span v-for="l in languages" :key="l.key" data-language style="display:flex;align-items:center;gap:6px;font-size:.78rem;color:var(--om-text)"><span :style="{ width: '8px', height: '8px', borderRadius: '2px', background: l.c }"></span>{{ l.name }}<span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)">{{ l.pct }}</span></span>
              </div>
              <span v-else style="font-size:.74rem;color:var(--om-text-muted)">Analyse this repository to see its languages.</span>
            </div>
            <AnalysisOptions v-if="repoId" scope="repo" :repo-id="repoId" />
          </div>
        </div>
        <div data-repo-settings-section="ignored">
          <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
            <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
              <span data-repo-settings-heading :style="HEADING_STYLE">Ignored Paths</span>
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
        <div data-repo-settings-section="risks">
          <div data-ownership-risks style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
            <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
              <span data-repo-settings-heading :style="HEADING_STYLE">Risks</span>
              <div style="display:flex;align-items:center;gap:10px">
                <span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ OWNERSHIP_LABEL }}</span>
                <div data-ownership-toggle role="switch" :aria-checked="String(ownershipOn)" :aria-label="OWNERSHIP_LABEL" :aria-disabled="String(!hasRepo)" @click="toggleOwnership" :style="ownershipToggleStyle"><div :style="ownershipKnobStyle"></div></div>
              </div>
              <span data-ownership-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ OWNERSHIP_HELP }}</span>
              <div v-if="hasRepo" style="display:flex;align-items:baseline;gap:10px;font-size:.7rem;color:var(--om-text-value)">
                <span data-ownership-note style="flex:1">{{ ownershipNote }}</span>
                <a v-if="!ownershipAuto" data-ownership-reset @click="resetOwnership" style="cursor:pointer;white-space:nowrap">Reset to automatic</a>
              </div>
              <span v-if="ownershipError" data-ownership-error style="font-size:.68rem;color:var(--om-danger)">{{ ownershipError }}</span>
              <div v-if="ownershipPending" data-ownership-pending style="display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.74rem">
                <span class="mdi mdi-information-outline"></span><span style="flex:1">Changes apply after re-analysis</span>
                <OmButton data-ownership-reanalyse variant="secondary" icon="refresh" :disabled="repoStore.busy" @click="reanalyse">Re-analyse now</OmButton>
              </div>
            </div>
          </div>
        </div>
        <!-- Contributors: identities, suggested merges, merge / split / kind (AUTHID-010, epic 46 FR-228). -->
        <div data-repo-settings-section="contributors">
          <ContributorsSection @reanalyse="reanalyse" />
        </div>
        <!-- EntryPointsSection is its own card with its ENTRY POINTS heading; its top margin gives the same 12px gap. -->
        <div data-repo-settings-section="entry-points" style="margin-top:-12px">
          <EntryPointsSection @reanalyse="reanalyse" />
        </div>
        <!-- Suppressions: the repo's security suppression rules (SECF-008, epic 29 FR-177), a card with its SUPPRESSIONS heading. -->
        <div data-repo-settings-section="suppressions">
          <SecuritySuppressionsSection @reanalyse="reanalyse" />
        </div>
        <!-- Expected external services: the repo's allowlist for the External Service Calls screen (EGRS-006, epic 35 §3). -->
        <div data-repo-settings-section="expected-services">
          <ExpectedServicesSection />
        </div>
        <!-- Dismissed findings: restore anti-pattern findings dismissed from Code Quality (XLAP-023, epic 41 FR-211). -->
        <div data-repo-settings-section="dismissed-findings">
          <DismissedFindingsSection />
        </div>
        <!-- Appearance: the per-repo title bar colour (REPSET-004), last since REPSET-007. The column's 12px gap spaces it from Suppressions. -->
        <div data-repo-settings-section="appearance">
          <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
            <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
              <span data-repo-settings-heading :style="HEADING_STYLE">Appearance</span>
              <div data-repo-title-bar-color style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
                <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:220px">
                  <span style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">Title bar colour</span>
                  <span style="font-size:.74rem;color:var(--om-text-muted)">Tint the title bar while this repository is open, to tell repositories apart. The theme is app-wide, in Settings.</span>
                </div>
                <TitleBarSwatches :model-value="titleBarColor" :disabled="!hasRepo || colorSaving" @pick="pickColor" />
              </div>
              <span v-if="colorError" data-tb-color-error style="font-size:.68rem;color:var(--om-danger)">{{ colorError }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
