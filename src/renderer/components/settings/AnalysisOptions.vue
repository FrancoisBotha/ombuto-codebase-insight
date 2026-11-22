<script setup>
// The Analysis rows (epic 33 FR-190, FR-192, REPSET-005), shared by two screens:
// - Repository Settings → ANALYSIS (`scope="repo"`, `repoId`): the repo's own
//   values, read and saved through the REPSET-001 repo preferences IPC.
// - Settings → "Defaults for new repositories" (`scope="defaults"`): the
//   app-wide settingsStore values a repo copies when it is first opened.
// Rows, in order, with the controls, texts, estimates and warnings Settings'
// Analysis card had: Git history range (epic 14 FR-092), Online dependency
// lookups (epic 8 FR-054), Scan for secrets (epic 9 FR-060), Module summaries
// (LLM) with the count / time / cost estimate and the remote-provider warning
// (epic 12 FR-079), Auto re-analyse on branch switch (epic 14 FR-091), the
// Semantic search switch (epic 16 FR-100) and the default retrieval mode.
// Each row keeps its "applies from the next analysis" note where it has one.
// The embedding model (download and choice) is app-wide and stays in Settings;
// on the repo screen the Semantic search row links to it when no model is
// downloaded. Languages detected is not here: only the repo screen shows it.
// Every row is a [data-analysis-option] with its own data attribute, so
// `sfocus` can scroll to it.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { usePrivacyStore } from '../../stores/privacyStore.js';
import {
  getRepoPreferences, saveRepoPreferences,
  getOnlineLookups, saveOnlineLookups, getSecretScan, saveSecretScan,
  getModuleSummaries, saveModuleSummaries, fetchModuleSummaryEstimate,
  getAutoReanalyse, saveAutoReanalyse, getHistoryRange, saveHistoryRange, HISTORY_RANGE_OPTIONS,
  getSemanticSearch, saveSemanticSearch, getRetrievalMode, saveRetrievalMode, fetchRetrievalModes,
} from '../../data/insightData.js';
import { SUMMARIES_SETTING_LABEL, summaryEstimateView } from '../../lib/moduleSummaryModel.js';
import { privacyBadge, privacyModeFromState } from '../../lib/privacyModel.js';
import { SEMANTIC_SEARCH_LABEL, retrievalModeOptions, selectedRetrievalMode } from '../../lib/semanticSearchModel.js';

const props = defineProps({
  /** 'repo': the repo's own values (needs repoId); 'defaults': the defaults for new repositories. */
  scope: { type: String, default: 'defaults', validator: (v) => v === 'repo' || v === 'defaults' },
  repoId: { type: String, default: null },
});

const store = useInsightStore();
const S = store.state;
const isRepo = computed(() => props.scope === 'repo');

const ONLINE_LOOKUPS_NOTE = 'Package names and versions are checked online';
const AUTO_REANALYSE_LABEL = 'Auto re-analyse on branch switch';

/** settingsStore's defaults (the repo store resolves to them too when nothing is stored). */
const DEFAULT_VALUES = Object.freeze({
  historyRange: 'all',
  onlineDependencyLookups: true,
  secretScan: true,
  moduleSummaries: false,
  autoReanalyseOnBranchSwitch: false,
  semanticSearch: false,
  defaultRetrievalMode: null,
});

/** The app-wide getter and saver per key (Settings' defaults). Savers resolve to the stored value, or null. */
const DEFAULTS_BINDING = Object.freeze({
  historyRange: [getHistoryRange, saveHistoryRange],
  onlineDependencyLookups: [getOnlineLookups, saveOnlineLookups],
  secretScan: [getSecretScan, saveSecretScan],
  moduleSummaries: [getModuleSummaries, saveModuleSummaries],
  autoReanalyseOnBranchSwitch: [getAutoReanalyse, saveAutoReanalyse],
  semanticSearch: [getSemanticSearch, saveSemanticSearch],
  defaultRetrievalMode: [getRetrievalMode, async (mode) => {
    const res = await saveRetrievalMode(mode);
    return res?.ok ? { mode: res.mode } : null;
  }],
});

/** What a failed save toasts, per key (today's texts). */
const SAVE_FAILED = Object.freeze({
  historyRange: 'Could not save the git history range',
  onlineDependencyLookups: 'Could not save the online dependency lookups setting',
  secretScan: 'Could not save the secret scan setting',
  moduleSummaries: 'Could not save the module summaries setting',
  autoReanalyseOnBranchSwitch: 'Could not save the auto re-analyse setting',
  semanticSearch: 'Could not save the semantic search setting',
  defaultRetrievalMode: 'Could not save the default retrieval mode',
});

const values = reactive({ ...DEFAULT_VALUES });
const saving = reactive({});
const historyRangeChanged = ref(false);

/** Which binding the values came from, so a late answer for another repo is dropped. */
const bindingKey = () => (isRepo.value ? 'repo:' + (props.repoId ?? '') : 'defaults');

async function load() {
  const key = bindingKey();
  historyRangeChanged.value = false;
  let next;
  if (isRepo.value) {
    next = props.repoId ? await getRepoPreferences(props.repoId) : null;
  } else {
    const keys = Object.keys(DEFAULTS_BINDING);
    const read = await Promise.all(keys.map((k) => DEFAULTS_BINDING[k][0]()));
    next = Object.fromEntries(keys.map((k, i) => [k, read[i]]));
  }
  if (key !== bindingKey()) return;
  Object.assign(values, DEFAULT_VALUES);
  for (const k of Object.keys(DEFAULT_VALUES)) if (next && next[k] !== undefined) values[k] = next[k];
}

/** Saves one key to the bound target; resolves to { ok, value }. Never starts a run. */
async function persist(key, value) {
  if (isRepo.value) {
    if (!props.repoId) return { ok: false };
    const res = await saveRepoPreferences(props.repoId, { [key]: value });
    if (!res?.ok) return { ok: false };
    const saved = res.preferences && Object.hasOwn(res.preferences, key) ? res.preferences[key] : value;
    return { ok: true, value: saved };
  }
  const saved = await DEFAULTS_BINDING[key][1](value);
  if (saved === null || saved === undefined) return { ok: false };
  return { ok: true, value: key === 'defaultRetrievalMode' ? saved.mode : saved };
}

/** Saves `value` for `key`, keeping the old value (and toasting) when it can't be saved. */
async function change(key, value) {
  if (saving[key]) return false;
  const key0 = bindingKey();
  saving[key] = true;
  try {
    const res = await persist(key, value);
    if (key0 !== bindingKey()) return false;
    if (!res.ok) {
      store.toast(SAVE_FAILED[key]);
      return false;
    }
    values[key] = res.value;
    return true;
  } finally {
    saving[key] = false;
  }
}

const toggle = (key) => change(key, !values[key]);

async function changeHistoryRange(e) {
  const next = e.target.value;
  const previous = values.historyRange;
  if (next === previous || saving.historyRange) {
    e.target.value = previous;
    return;
  }
  values.historyRange = next;
  const ok = await change('historyRange', next);
  if (!ok) {
    values.historyRange = previous;
    e.target.value = previous;
    return;
  }
  historyRangeChanged.value = true;
}

// --- Module summaries: the estimate for the open commit (epic 12 §10) ---
const privacy = usePrivacyStore();
onMounted(() => privacy.start());
onBeforeUnmount(() => privacy.stop());
const summaryEstimate = ref(null);
fetchModuleSummaryEstimate().then((e) => { summaryEstimate.value = e; });
const estimateView = computed(() => {
  const mode = privacyModeFromState({ llm: S.llm, localProvider: S.localProvider === 'ollama' ? 'ollama' : 'embedded', privacyMode: privacy.mode });
  const badge = privacyBadge(mode);
  return summaryEstimateView(summaryEstimate.value, { remote: badge.remote, providerLabel: badge.label });
});

// --- Semantic search and the default retrieval mode (epic 16 FR-100, FR-104) ---
// Mode availability (and whether the embedding model is downloaded) is main's,
// for the open repo.
const modes = ref(null);
async function refreshModes() {
  modes.value = await fetchRetrievalModes();
}
refreshModes();

async function toggleSemanticSearch() {
  if (await toggle('semanticSearch')) await refreshModes();
}

const options = computed(() => retrievalModeOptions(modes.value));
const shownMode = computed(() => selectedRetrievalMode({ ...(modes.value ?? {}), savedDefaultMode: values.defaultRetrievalMode }));
/** Why Semantic and Hybrid are disabled (they share main's reason), or null. */
const unavailableReason = computed(() => options.value.find((o) => o.disabled)?.reason ?? null);

async function changeMode(e) {
  const next = e.target.value;
  const previous = shownMode.value;
  if (next === previous || saving.defaultRetrievalMode) {
    e.target.value = previous;
    return;
  }
  const ok = await change('defaultRetrievalMode', next);
  if (ok) await refreshModes();
  // Keep the DOM select in step with the model (a refusal, or main changed nothing).
  e.target.value = shownMode.value;
}

/** Repo screen only: no embedding model downloaded, so link to it in Settings. */
const needsModel = computed(() => isRepo.value && modes.value?.modelDownloaded === false);
const openEmbeddingModel = () => store.go('settings', { stab: 'general', sanchor: 'embedding-model' });

watch(() => [props.scope, props.repoId], () => {
  load();
  refreshModes();
});
load();

const switchView = (on) => ({ bg: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: on ? '16px' : '2px' });
const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: switchView(on).bg, position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: switchView(on).kl, width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
</script>

<template>
  <div data-analysis-options :data-scope="scope" style="display:flex;flex-direction:column">
    <div data-analysis-option="history-range" data-history-range style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
      <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Git history range <span style="color:var(--om-text-muted);font-size:.72rem">— commits read for hotspots, ownership and co-change</span></span><select class="om-select om-select--md" aria-label="Git history range" :value="values.historyRange" :disabled="!!saving.historyRange" @change="changeHistoryRange"><option v-for="o in HISTORY_RANGE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option></select></div>
      <span data-history-range-note style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span>{{ historyRangeChanged ? 'Saved. Applies from the next analysis (⌘R).' : 'Applies from the next analysis; the Hotspots and Commit History periods stay inside it.' }}</span>
    </div>
    <div data-analysis-option="online-lookups" data-online-lookups style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
      <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Online dependency lookups <span style="color:var(--om-text-muted);font-size:.72rem">— latest versions, licences and advisories (OSV.dev)</span></span><div data-online-lookups-toggle role="switch" :aria-checked="String(values.onlineDependencyLookups)" aria-label="Online dependency lookups" @click="toggle('onlineDependencyLookups')" :style="toggleStyle(values.onlineDependencyLookups)"><div :style="knobStyle(values.onlineDependencyLookups)"></div></div></div>
      <span v-if="values.onlineDependencyLookups" data-online-lookups-note style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-tone-blue-fg)"><span class="mdi mdi-earth"></span>{{ ONLINE_LOOKUPS_NOTE }}</span>
    </div>
    <div data-analysis-option="secret-scan" data-secret-scan style="padding:12px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--om-border)"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Scan for secrets <span style="color:var(--om-text-muted);font-size:.72rem">— known key and token patterns, results stay local</span></span><div data-secret-scan-toggle role="switch" :aria-checked="String(values.secretScan)" aria-label="Scan for secrets" @click="toggle('secretScan')" :style="toggleStyle(values.secretScan)"><div :style="knobStyle(values.secretScan)"></div></div></div>
    <div data-analysis-option="module-summaries" data-module-summaries style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
      <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ SUMMARIES_SETTING_LABEL }} <span style="color:var(--ai);font-size:.72rem">— writes one AI summary per module after indexing, using the LLM provider</span></span><div data-module-summaries-toggle role="switch" :aria-checked="String(values.moduleSummaries)" :aria-label="SUMMARIES_SETTING_LABEL" @click="toggle('moduleSummaries')" :style="toggleStyle(values.moduleSummaries)"><div :style="knobStyle(values.moduleSummaries)"></div></div></div>
      <div data-module-summaries-estimate style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:.7rem;color:var(--om-text-muted)">
        <span style="display:flex;align-items:center;gap:5px;color:var(--om-text-value)"><span class="mdi mdi-cube-outline"></span>{{ estimateView.countText }}</span>
        <span v-if="estimateView.timeText" data-estimate-time><span class="mdi mdi-timer-outline"></span> {{ estimateView.timeText }}</span>
        <span v-if="estimateView.costText" data-estimate-cost><span class="mdi mdi-cash"></span> {{ estimateView.costText }}</span>
        <span v-if="estimateView.tokensText" style="font-family:var(--font-mono);font-size:.64rem">{{ estimateView.tokensText }}</span>
        <span v-if="estimateView.timeText" style="font-size:.64rem">Rough estimate for the open commit.</span>
      </div>
      <span v-if="estimateView.remoteNote" data-module-summaries-remote style="display:flex;align-items:flex-start;gap:6px;padding:6px 10px;border-radius:6px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);font-size:.7rem;line-height:1.45"><span class="mdi mdi-alert-outline"></span>{{ estimateView.remoteNote }}</span>
    </div>
    <div data-analysis-option="auto-reanalyse" data-auto-reanalyse style="padding:12px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--om-border)"><span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ AUTO_REANALYSE_LABEL }} <span style="color:var(--om-text-muted);font-size:.72rem">— when the app regains focus on a commit with no snapshot</span></span><div data-auto-reanalyse-toggle role="switch" :aria-checked="String(values.autoReanalyseOnBranchSwitch)" :aria-label="AUTO_REANALYSE_LABEL" @click="toggle('autoReanalyseOnBranchSwitch')" :style="toggleStyle(values.autoReanalyseOnBranchSwitch)"><div :style="knobStyle(values.autoReanalyseOnBranchSwitch)"></div></div></div>
    <div data-analysis-option="semantic-search" data-semantic-search style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ SEMANTIC_SEARCH_LABEL }} <span style="color:var(--om-text-muted);font-size:.72rem">— lets Ask find code by meaning, with a local embedding model; applies from the next analysis</span></span>
        <div data-semantic-search-toggle role="switch" :aria-checked="String(values.semanticSearch)" :aria-label="SEMANTIC_SEARCH_LABEL" @click="toggleSemanticSearch" :style="toggleStyle(values.semanticSearch)"><div :style="knobStyle(values.semanticSearch)"></div></div>
      </div>
      <span v-if="needsModel" style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span>The embedding model is not downloaded.<a data-embedding-model-link href="#" @click.prevent="openEmbeddingModel" style="color:var(--om-teal);text-decoration:none;cursor:pointer">Download the embedding model in Settings →</a></span>
    </div>
    <div data-analysis-option="retrieval-mode" data-retrieval-mode style="padding:12px 14px;display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Default retrieval mode <span style="color:var(--om-text-muted);font-size:.72rem">— how Ask finds code; Ask can override it per question</span></span>
        <select class="om-select om-select--md" aria-label="Default retrieval mode" :value="shownMode" :disabled="!!saving.defaultRetrievalMode" @change="changeMode">
          <option v-for="o in options" :key="o.value" :value="o.value" :disabled="o.disabled" :title="o.reason || undefined">{{ o.label }}</option>
        </select>
      </div>
      <span v-if="unavailableReason" data-retrieval-mode-reason style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span>Semantic and Hybrid: {{ unavailableReason }}</span>
    </div>
  </div>
</template>
