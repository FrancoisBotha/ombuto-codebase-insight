<script setup>
// Settings screen (prototype lines 1532–1700; view-model in more() "// settings").
// The OpenRouter pane (with its model picker dialog), the Direct API pane and
// the Outbound Guard section are real (epic 11, GUARD-006): see components/settings/.
// Ignored Paths is not here: it is per repository and lives in the Repository
// Settings panel (components/shell/RepoSettingsPanel.vue, epic 15 §14).
// Analysis → "Module summaries (LLM)" (epic 12 FR-079) is real: off by default,
// saved in main, with the count / time / cost estimate for the open commit.
// The Local CLI pane is real too (epic 13, LCLI-006: components/settings/LocalCliPane.vue),
// so no Prototype banner remains under LLM Provider.
// The Analysis card is real end to end (epic 14 TREND-007), so it has no
// Prototype banner either: Languages Detected lists the open commit's
// languages, the git history range select saves the range the pipeline applies
// from the next run (FR-092), and "Auto re-analyse on branch switch" is the
// persisted setting main's focus check reads (FR-091). Its last row is
// Semantic search (epic 16 FR-100, SEMRET-007: components/settings/SemanticSearchSection.vue):
// the switch, the embedding model's download state and the default retrieval mode.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { usePrivacyStore } from '../stores/privacyStore.js';
import {
  SETTINGS_THEMES, SETTINGS_SWATCHES, SETTINGS_KEYS,
  getOnlineLookups, saveOnlineLookups, getSecretScan, saveSecretScan, fetchProviderSettings, saveProviderSettings,
  getModuleSummaries, saveModuleSummaries, fetchModuleSummaryEstimate,
  getAutoReanalyse, saveAutoReanalyse, getHistoryRange, saveHistoryRange, HISTORY_RANGE_OPTIONS, fetchOverview,
} from '../data/insightData.js';
import { localBadge } from '../lib/localAiModel.js';
import { SUMMARIES_SETTING_LABEL, summaryEstimateView } from '../lib/moduleSummaryModel.js';
import { privacyBadge, privacyModeFromState, privacyPanels } from '../lib/privacyModel.js';
import { tabForActiveProvider, activeProviderForTab } from '../lib/remoteAiModel.js';
import { languageSegments } from '../lib/overviewModel.js';
import LocalEmbeddedPane from '../components/settings/LocalEmbeddedPane.vue';
import LocalOllamaPane from '../components/settings/LocalOllamaPane.vue';
import OpenRouterPane from '../components/settings/OpenRouterPane.vue';
import DirectApiPane from '../components/settings/DirectApiPane.vue';
import LocalCliPane from '../components/settings/LocalCliPane.vue';
import GuardSettingsSection from '../components/settings/GuardSettingsSection.vue';
import WhatWasSentSection from '../components/settings/WhatWasSentSection.vue';
import SemanticSearchSection from '../components/settings/SemanticSearchSection.vue';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import PromptsTab from '../components/settings/PromptsTab.vue';

const store = useInsightStore();
const S = store.state;
const settingsTab = computed(() => S.stab === 'prompts' ? 'prompts' : 'general');

// --- LLM Provider (epic 10 FR-061, FR-067, FR-098, FR-099; epic 11 FR-068, FR-069) ---
// `S.llm === 'local'` means a local provider is active; which one
// (S.localProvider: 'embedded' | 'ollama') is saved in main. 'openrouter' and
// 'cloud' (main's 'direct') are the remote providers; 'cli' is a local CLI
// (main's 'cli:<name>', epic 13), which sends prompts to its own provider.
// Every tab is real.
const LOCAL_TABS = ['embedded', 'ollama'];
const REMOTE_TABS = ['openrouter', 'cloud', 'cli'];
const PROVIDER_TABS = [
  ['embedded', 'Local · Embedded', 'Runs a downloaded model inside the app. Nothing is sent over the network.', 'laptop'],
  ['ollama', 'Local · Ollama', 'Uses an Ollama server. On this machine nothing leaves it; a remote server is guarded.', 'server'],
  ['openrouter', 'OpenRouter', 'One key for Anthropic, OpenAI, Google and open models. Guarded snippets are sent via openrouter.ai.', 'router-network'],
  ['cloud', 'Direct API', 'Use an Anthropic or OpenAI API key directly. Guarded snippets are sent to that provider.', 'cloud-outline'],
  ['cli', 'Local CLI', 'Reuse a coding CLI already signed in here — Claude Code, Codex or Gemini CLI.', 'console'],
];
const localProvider = computed(() => (S.localProvider === 'ollama' ? 'ollama' : 'embedded'));
const providerTab = computed(() => {
  const t = S.ptab || (S.llm === 'local' ? localProvider.value : S.llm);
  return PROVIDER_TABS.some(([id]) => id === t) ? t : localProvider.value;
});

const providerSettings = ref(null);
// Mirror main's active provider: a remote one selects its tab family; a local
// one sets which local provider (and replaces a remote S.llm that main no longer has).
function applyActiveProvider(active) {
  if (!active) return;
  const family = tabForActiveProvider(active);
  if (family !== 'local') store.setState({ llm: family });
  else store.setState((s) => ({ localProvider: active, ...(REMOTE_TABS.includes(s.llm) ? { llm: 'local' } : {}) }));
}
function loadProviderSettings() {
  return fetchProviderSettings().then((settings) => {
    providerSettings.value = settings ?? null;
    applyActiveProvider(settings?.activeProvider);
  });
}
loadProviderSettings();

// --- "Sent per request" / "Never sent" (epic 11 GUARD-007, FR-075) ---
// Describe the real behaviour of the active privacy mode reported by main, and
// follow it when the provider changes (the provider settings are re-read for
// the Ollama endpoint and the Direct API's "ask before each request").
const privacy = usePrivacyStore();
onMounted(() => privacy.start());
onBeforeUnmount(() => privacy.stop());

// --- Open at an option (epic 32 §6, PIPE-005) ---
// `sfocus` names an option row by its data attribute (without `data-`), e.g.
// the Analysis Pipeline's "Off in Settings" link sets 'semantic-search'. The
// row scrolls into view once, then the request is cleared.
function focusOption() {
  const id = S.sfocus;
  if (typeof id !== 'string' || !/^[a-z-]+$/.test(id)) return;
  nextTick(() => {
    document.querySelector(`[data-${id}]`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    store.setState({ sfocus: null });
  });
}
onMounted(focusOption);
watch(() => S.sfocus, focusOption);
watch(() => privacy.mode, (now, before) => { if (before) loadProviderSettings(); });
const activeMode = computed(() => privacyModeFromState({ llm: S.llm, localProvider: localProvider.value, privacyMode: privacy.mode }));
// The Local CLI pane reports the bypass setting as soon as it changes; main's
// privacy mode carries it too (it is null until the pane has loaded).
const cliBypass = ref(null);
const panels = computed(() => privacyPanels(activeMode.value, {
  endpoint: providerSettings.value?.ollama?.endpoint,
  askBeforeEachRequest: providerSettings.value?.direct?.askBeforeEachRequest === true,
  ...(typeof cliBypass.value === 'boolean' ? { bypass: cliBypass.value } : {}),
}));
const sentBypass = computed(() => activeMode.value.mode === 'local_cli' && (typeof cliBypass.value === 'boolean' ? cliBypass.value : activeMode.value.bypass === true));

// --- Local CLI (epic 13 FR-082..FR-084, LCLI-006) ---
// The pane reports the selected CLI; "Use This Provider" activates it through
// the existing provider flow (main's 'cli:<name>'). A missing CLI cannot be used.
const cliSelected = ref(null); // { id, installed, displayName }
const onCliSelected = (sel) => { cliSelected.value = sel; };
const onCliBypass = (on) => { cliBypass.value = on === true; };

// "Use This Provider" on the OpenRouter / Direct API / Local CLI tabs: saved in main first.
const activating = ref(false);
async function useRemote(tab, title) {
  if (tab === 'cli' && cliSelected.value?.installed !== true) return;
  const id = activeProviderForTab(tab, cliSelected.value?.id);
  if (!id || activating.value) return;
  activating.value = true;
  try {
    const res = await saveProviderSettings({ activeProvider: id });
    if (!res?.ok) {
      store.toast(res?.message || 'Could not switch the LLM provider');
      return;
    }
    applyActiveProvider(res.settings?.activeProvider ?? id);
    if (tab === 'cli') privacy.refresh();
    store.toast((tab === 'cli' && cliSelected.value?.displayName ? 'Local CLI · ' + cliSelected.value.displayName : title) + ' is now the active LLM provider');
  } finally {
    activating.value = false;
  }
}

function onLocalActivated(settings) {
  const id = settings?.activeProvider === 'ollama' ? 'ollama' : 'embedded';
  store.setState({ llm: 'local', localProvider: id });
  store.toast(localBadge(id) + ' is now the active LLM provider');
}
const onLocalSaved = () => store.toast('Ollama settings saved');

// --- Analysis → Online dependency lookups (epic 8 FR-054) ---
// App-wide switch persisted in main; on by default. Applies from the next run.
const ONLINE_LOOKUPS_NOTE = 'Package names and versions are checked online';
const onlineLookups = ref(true);
const onlineLookupsSaving = ref(false);
getOnlineLookups().then((value) => { onlineLookups.value = value; });

async function toggleOnlineLookups() {
  if (onlineLookupsSaving.value) return;
  const next = !onlineLookups.value;
  onlineLookupsSaving.value = true;
  try {
    const saved = await saveOnlineLookups(next);
    if (saved === null) {
      store.toast('Could not save the online dependency lookups setting');
      return;
    }
    onlineLookups.value = saved;
  } finally {
    onlineLookupsSaving.value = false;
  }
}
const onlineLookupsToggle = computed(() => ({ bg: onlineLookups.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: onlineLookups.value ? '16px' : '2px' }));

// --- Analysis → Secret scan (epic 9 FR-060) ---
// App-wide switch persisted in main; on by default. Applies from the next run.
const secretScan = ref(true);
const secretScanSaving = ref(false);
getSecretScan().then((value) => { secretScan.value = value; });

async function toggleSecretScan() {
  if (secretScanSaving.value) return;
  const next = !secretScan.value;
  secretScanSaving.value = true;
  try {
    const saved = await saveSecretScan(next);
    if (saved === null) {
      store.toast('Could not save the secret scan setting');
      return;
    }
    secretScan.value = saved;
  } finally {
    secretScanSaving.value = false;
  }
}
const secretScanToggle = computed(() => ({ bg: secretScan.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: secretScan.value ? '16px' : '2px' }));

// --- Analysis → Module summaries (LLM) (epic 12 FR-079, §10) ---
// App-wide switch persisted in main; off by default. Applies from the next run.
// The estimate (modules without a summary for the open commit, rough time, and
// rough cost for a remote provider) is shown before the first enabled run.
const moduleSummaries = ref(false);
const moduleSummariesSaving = ref(false);
const summaryEstimate = ref(null);
getModuleSummaries().then((value) => { moduleSummaries.value = value; });
fetchModuleSummaryEstimate().then((e) => { summaryEstimate.value = e; });

async function toggleModuleSummaries() {
  if (moduleSummariesSaving.value) return;
  const next = !moduleSummaries.value;
  moduleSummariesSaving.value = true;
  try {
    const saved = await saveModuleSummaries(next);
    if (saved === null) {
      store.toast('Could not save the module summaries setting');
      return;
    }
    moduleSummaries.value = saved;
  } finally {
    moduleSummariesSaving.value = false;
  }
}
const moduleSummariesToggle = computed(() => ({ bg: moduleSummaries.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: moduleSummaries.value ? '16px' : '2px' }));
const estimateView = computed(() => {
  const badge = privacyBadge(activeMode.value);
  return summaryEstimateView(summaryEstimate.value, { remote: badge.remote, providerLabel: badge.label });
});

// --- Analysis → Languages Detected ---
// The open commit's languages (overview summary, by lines of code); nothing
// before a repository has been analysed.
const languages = ref([]);
fetchOverview().then((o) => { languages.value = o?.available ? languageSegments(o.summary?.languages) : []; });

// --- Analysis → git history range (epic 14 FR-092) ---
// App-wide, persisted in main ('all' by default). Every run start sends it to
// the worker, which records the window in raw_snapshot.history_since; so a new
// range applies from the next analysis.
const historyRange = ref('all');
const historyRangeSaving = ref(false);
const historyRangeChanged = ref(false);
getHistoryRange().then((value) => { historyRange.value = value; });

async function changeHistoryRange(e) {
  const next = e.target.value;
  const previous = historyRange.value;
  if (next === previous || historyRangeSaving.value) {
    e.target.value = previous;
    return;
  }
  historyRange.value = next;
  historyRangeSaving.value = true;
  try {
    const saved = await saveHistoryRange(next);
    if (saved === null) {
      historyRange.value = previous;
      e.target.value = previous;
      store.toast('Could not save the git history range');
      return;
    }
    historyRange.value = saved;
    historyRangeChanged.value = true;
  } finally {
    historyRangeSaving.value = false;
  }
}

// --- Analysis → Auto re-analyse on branch switch (epic 14 FR-091) ---
// App-wide, persisted in main; off by default. Main reads it each time the
// window regains focus on a new HEAD without a snapshot.
const AUTO_REANALYSE_LABEL = 'Auto re-analyse on branch switch';
const autoReanalyse = ref(false);
const autoReanalyseSaving = ref(false);
getAutoReanalyse().then((value) => { autoReanalyse.value = value; });

async function toggleAutoReanalyse() {
  if (autoReanalyseSaving.value) return;
  const next = !autoReanalyse.value;
  autoReanalyseSaving.value = true;
  try {
    const saved = await saveAutoReanalyse(next);
    if (saved === null) {
      store.toast('Could not save the auto re-analyse setting');
      return;
    }
    autoReanalyse.value = saved;
  } finally {
    autoReanalyseSaving.value = false;
  }
}
const autoReanalyseToggle = computed(() => ({ bg: autoReanalyse.value ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', kl: autoReanalyse.value ? '16px' : '2px' }));

const st = computed(() => {
  const theme = store.theme;
  const PT = providerTab.value;
  const c = PROVIDER_TABS.find((x) => x[0] === PT);
  const isLocalTab = LOCAL_TABS.includes(PT);
  const tabActive = (id) => (LOCAL_TABS.includes(id) ? S.llm === 'local' && localProvider.value === id : S.llm === id);
  return {
    isEmbedded: PT === 'embedded', isOllama: PT === 'ollama', isLocalTab,
    isCloud: PT === 'cloud', isOR: PT === 'openrouter', isCli: PT === 'cli',
    cards: PROVIDER_TABS.map(([id, t, d, ic]) => {
      const cur = PT === id, act = tabActive(id);
      return { id, t, d, ic, act, cur, fg: cur ? 'var(--om-mint)' : 'var(--om-text-muted)', bd: cur ? 'var(--om-mint)' : 'transparent', dot: act ? 'var(--om-mint)' : 'transparent', pick: () => store.setState({ ptab: id }) };
    }),
    // The local panes have their own "Use Embedded" / "Use Ollama" buttons,
    // which save the choice in main first.
    pane: {
      t: c[1], d: c[2], ic: c[3], isActive: tabActive(PT), notActive: !tabActive(PT) && !isLocalTab,
      // A missing (or not yet detected) CLI cannot be made the provider.
      unavailable: PT === 'cli' && cliSelected.value?.installed !== true,
      use: () => (REMOTE_TABS.includes(PT) ? useRemote(PT, c[1]) : undefined),
    },
    // Every mode, the local CLIs included, comes from main.
    activeName: privacyBadge(activeMode.value).label,
    sent: panels.value.sent,
    dest: panels.value.dest,
    never: panels.value.never,
    themes: SETTINGS_THEMES.map(([id, l, ic]) => {
      const on = id === theme;
      return { id, l, ic, fg: on ? '#fff' : 'var(--om-text-muted)', bg: on ? 'var(--om-blue-action)' : 'transparent', pick: () => store.setState({ theme: id }) };
    }),
    swatches: SETTINGS_SWATCHES.map((col) => ({ c: col, ring: S.tbColor === col ? '0 0 0 2px var(--om-card), 0 0 0 4px var(--om-text-strong)' : 'none', pick: () => store.setState({ tbColor: col }) })),
    tbReset: () => store.setState({ tbColor: null }),
    tbResetRing: !S.tbColor ? '0 0 0 2px var(--om-card), 0 0 0 4px var(--om-text-strong)' : 'none',
    keys: SETTINGS_KEYS.map(([l, k]) => ({ l, k })),
  };
});

const toggleStyle = (t) => ({ width: '34px', height: '18px', borderRadius: '999px', background: t.bg, position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (t) => ({ position: 'absolute', top: '2px', left: t.kl, width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
</script>

<template>
  <div style="flex:1;min-height:0;overflow:auto">
    <div style="max-width:820px;margin:0 auto;padding:24px 28px 48px;display:flex;flex-direction:column;gap:28px">
      <div style="font-size:1.25rem;font-weight:600;color:var(--om-text-strong)">Settings</div>
      <div role="tablist" aria-label="Settings" style="display:flex;border-bottom:1px solid var(--om-border);gap:4px">
        <button v-for="tab in ['general', 'prompts']" :id="'settings-tab-' + tab" :key="tab" role="tab" :aria-selected="settingsTab === tab" :aria-controls="'settings-panel-' + tab" @click="store.setState({ stab: tab })" :style="{ border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '9px 14px 8px', cursor: 'pointer', color: settingsTab === tab ? 'var(--om-mint)' : 'var(--om-text-muted)', borderBottom: '2px solid ' + (settingsTab === tab ? 'var(--om-mint)' : 'transparent'), marginBottom: '-1px' }">{{ tab === 'general' ? 'General' : 'Prompts' }}</button>
      </div>
      <div v-if="settingsTab === 'prompts'" id="settings-panel-prompts" role="tabpanel" aria-labelledby="settings-tab-prompts"><PromptsTab /></div>
      <div v-show="settingsTab === 'general'" id="settings-panel-general" role="tabpanel" aria-labelledby="settings-tab-general" style="display:flex;flex-direction:column;gap:28px">
      <div style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">LLM Provider</span><span style="font-size:.76rem;color:var(--om-text-muted)">Used for summaries, Q&amp;A, tours and explanations. Deterministic analysis never uses an LLM.</span></div>
        <div style="display:flex;align-items:flex-end;border-bottom:1px solid var(--om-border);gap:4px;flex-wrap:wrap">
          <button v-for="c in st.cards" :key="c.id" :data-provider-tab="c.id" @click="c.pick" v-hover="'color:var(--om-text-strong)'" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '9px 14px 8px', cursor: 'pointer', color: c.fg, borderBottom: '2px solid ' + c.bd, marginBottom: '-1px', whiteSpace: 'nowrap' }">
            <span :class="'mdi mdi-' + c.ic"></span>{{ c.t }}<span data-active-dot :data-on="String(c.act)" title="Active provider" :style="{ width: '6px', height: '6px', borderRadius: '50%', background: c.dot }"></span>
          </button>
          <span style="margin-left:auto;padding-bottom:9px;font-size:.68rem;color:var(--om-text-muted);white-space:nowrap">Active: <span style="color:var(--om-mint);font-weight:500">{{ st.activeName }}</span></span>
        </div>
        <div style="display:flex;align-items:center;gap:12px">
          <span :class="'mdi mdi-' + st.pane.ic" style="font-size:1.2rem;color:var(--om-text-muted)"></span>
          <div style="flex:1;display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-size:.88rem;font-weight:600;color:var(--om-text-strong)">{{ st.pane.t }}</span><span style="font-size:.74rem;color:var(--om-text-muted)">{{ st.pane.d }}</span></div>
          <OmBadge v-if="st.pane.isActive" kind="flag" tone="green" icon="check">ACTIVE</OmBadge>
          <OmButton v-if="st.pane.notActive" data-use-provider variant="primary" icon="swap-horizontal" :disabled="activating || st.pane.unavailable" @click="st.pane.use">Use This Provider</OmButton>
        </div>
        <!-- Every LLM Provider pane is real (ASK-008, GUARD-006, LCLI-006): no Prototype banner here. -->
        <LocalEmbeddedPane v-if="st.isEmbedded" :is-active="st.pane.isActive" @activated="onLocalActivated" />
        <LocalOllamaPane v-if="st.isOllama" :is-active="st.pane.isActive" @activated="onLocalActivated" @saved="onLocalSaved" />
        <OpenRouterPane v-if="st.isOR" />
        <LocalCliPane v-if="st.isCli" @selected="onCliSelected" @bypass="onCliBypass" />
        <DirectApiPane v-if="st.isCloud" />
        <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px">
          <div data-sent-panel :data-privacy-mode="activeMode.mode" :data-bypass="String(sentBypass)" style="border-radius:8px;padding:12px 14px;background:var(--om-tone-blue-bg);display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-tone-blue-fg)">Sent per request</span>
            <div v-for="s in st.sent" :key="s" style="display:flex;gap:6px;font-size:.76rem;color:var(--om-text)"><span class="mdi mdi-arrow-right" style="color:var(--om-tone-blue-fg)"></span>{{ s }}</div>
            <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-tone-blue-fg);margin-top:2px">To: {{ st.dest }}</span>
          </div>
          <div data-never-panel style="border-radius:8px;padding:12px 14px;background:var(--om-mint-tint);display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-mint)">Never sent</span>
            <div v-for="s in st.never" :key="s" style="display:flex;gap:6px;font-size:.76rem;color:var(--om-text)"><span class="mdi mdi-close" style="color:var(--om-mint)"></span>{{ s }}</div>
          </div>
        </div>
      </div>

      <GuardSettingsSection />

      <WhatWasSentSection />

      <div data-settings-analysis style="display:flex;flex-direction:column;gap:12px">
        <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Analysis</span>
        <!-- Every Analysis row is real (TREND-007): no Prototype banner here. -->
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
          <div data-languages style="padding:12px 14px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
            <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Languages Detected</span>
            <div v-if="languages.length" style="display:flex;flex-wrap:wrap;gap:14px">
              <span v-for="l in languages" :key="l.key" data-language style="display:flex;align-items:center;gap:6px;font-size:.78rem;color:var(--om-text)"><span :style="{ width: '8px', height: '8px', borderRadius: '2px', background: l.c }"></span>{{ l.name }}<span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)">{{ l.pct }}</span></span>
            </div>
            <span v-else style="font-size:.74rem;color:var(--om-text-muted)">Open and analyse a repository to see its languages.</span>
          </div>
          <div data-history-range style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
            <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Git history range <span style="color:var(--om-text-muted);font-size:.72rem">— commits read for hotspots, ownership and co-change</span></span><select class="om-select om-select--md" aria-label="Git history range" :value="historyRange" :disabled="historyRangeSaving" @change="changeHistoryRange"><option v-for="o in HISTORY_RANGE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option></select></div>
            <span data-history-range-note style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span>{{ historyRangeChanged ? 'Saved. Applies from the next analysis (⌘R).' : 'Applies from the next analysis; the Hotspots and Commit History periods stay inside it.' }}</span>
          </div>
          <div data-online-lookups style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
            <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Online dependency lookups <span style="color:var(--om-text-muted);font-size:.72rem">— latest versions, licences and advisories (OSV.dev)</span></span><div data-online-lookups-toggle role="switch" :aria-checked="String(onlineLookups)" aria-label="Online dependency lookups" @click="toggleOnlineLookups" :style="toggleStyle(onlineLookupsToggle)"><div :style="knobStyle(onlineLookupsToggle)"></div></div></div>
            <span v-if="onlineLookups" data-online-lookups-note style="display:flex;align-items:center;gap:6px;font-size:.7rem;color:var(--om-tone-blue-fg)"><span class="mdi mdi-earth"></span>{{ ONLINE_LOOKUPS_NOTE }}</span>
          </div>
          <div data-secret-scan style="padding:12px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--om-border)"><span style="flex:1;font-size:.8rem;color:var(--om-text)">Scan for secrets <span style="color:var(--om-text-muted);font-size:.72rem">— known key and token patterns, results stay local</span></span><div data-secret-scan-toggle role="switch" :aria-checked="String(secretScan)" aria-label="Scan for secrets" @click="toggleSecretScan" :style="toggleStyle(secretScanToggle)"><div :style="knobStyle(secretScanToggle)"></div></div></div>
          <div data-module-summaries style="padding:12px 14px;display:flex;flex-direction:column;gap:6px;border-bottom:1px solid var(--om-border)">
            <div style="display:flex;align-items:center;gap:10px"><span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ SUMMARIES_SETTING_LABEL }} <span style="color:var(--ai);font-size:.72rem">— writes one AI summary per module after indexing, using the LLM provider</span></span><div data-module-summaries-toggle role="switch" :aria-checked="String(moduleSummaries)" :aria-label="SUMMARIES_SETTING_LABEL" @click="toggleModuleSummaries" :style="toggleStyle(moduleSummariesToggle)"><div :style="knobStyle(moduleSummariesToggle)"></div></div></div>
            <div data-module-summaries-estimate style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:.7rem;color:var(--om-text-muted)">
              <span style="display:flex;align-items:center;gap:5px;color:var(--om-text-value)"><span class="mdi mdi-cube-outline"></span>{{ estimateView.countText }}</span>
              <span v-if="estimateView.timeText" data-estimate-time><span class="mdi mdi-timer-outline"></span> {{ estimateView.timeText }}</span>
              <span v-if="estimateView.costText" data-estimate-cost><span class="mdi mdi-cash"></span> {{ estimateView.costText }}</span>
              <span v-if="estimateView.tokensText" style="font-family:var(--font-mono);font-size:.64rem">{{ estimateView.tokensText }}</span>
              <span v-if="estimateView.timeText" style="font-size:.64rem">Rough estimate for the open commit.</span>
            </div>
            <span v-if="estimateView.remoteNote" data-module-summaries-remote style="display:flex;align-items:flex-start;gap:6px;padding:6px 10px;border-radius:6px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);font-size:.7rem;line-height:1.45"><span class="mdi mdi-alert-outline"></span>{{ estimateView.remoteNote }}</span>
          </div>
          <div data-auto-reanalyse style="padding:12px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--om-border)"><span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ AUTO_REANALYSE_LABEL }} <span style="color:var(--om-text-muted);font-size:.72rem">— when the app regains focus on a commit with no snapshot</span></span><div data-auto-reanalyse-toggle role="switch" :aria-checked="String(autoReanalyse)" :aria-label="AUTO_REANALYSE_LABEL" @click="toggleAutoReanalyse" :style="toggleStyle(autoReanalyseToggle)"><div :style="knobStyle(autoReanalyseToggle)"></div></div></div>
          <SemanticSearchSection />
        </div>
      </div>

      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden;flex-shrink:0">
        <div style="display:flex;align-items:center;gap:14px;padding:16px;border-bottom:1px solid var(--om-border);background:var(--om-surface)">
          <div style="width:40px;height:40px;border-radius:6px;background:var(--om-tone-blue-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0"><span class="mdi mdi-palette-outline" style="font-size:1.2rem;color:var(--om-tone-blue-fg)"></span></div>
          <div style="display:flex;flex-direction:column;gap:3px"><span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Appearance</span><span style="font-size:.76rem;color:var(--om-text-muted)">Customize the look and feel of the app</span></div>
        </div>
        <div style="display:flex;align-items:center;gap:16px;padding:14px 16px;border-bottom:1px solid var(--om-border)">
          <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:0"><span style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">Theme</span><span style="font-size:.74rem;color:var(--om-text-muted)">Switch between light and dark mode</span></div>
          <div style="display:flex;border:1px solid var(--om-border);border-radius:6px;overflow:hidden">
            <button v-for="t in st.themes" :key="t.id" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '7px 16px', cursor: 'pointer', color: t.fg, background: t.bg, transition: 'background-color .15s' }"><span :class="'mdi mdi-' + t.ic"></span>{{ t.l }}</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:16px;padding:14px 16px;flex-wrap:wrap">
          <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:220px"><span style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">Title Bar Color</span><span style="font-size:.74rem;color:var(--om-text-muted)">Tint the window title bar to tell multiple instances apart</span></div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end">
            <button @click="st.tbReset" title="Default" :style="{ width: '26px', height: '26px', borderRadius: '4px', border: '1px dashed var(--om-gray-400)', background: 'transparent', color: 'var(--om-text-muted)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: st.tbResetRing }"><span class="mdi mdi-close"></span></button>
            <button v-for="c in st.swatches" :key="c.c" @click="c.pick" :title="c.c" v-hover="'transform:scale(1.08)'" :style="{ width: '26px', height: '26px', borderRadius: '4px', border: 'none', background: c.c, cursor: 'pointer', boxShadow: c.ring, transition: 'transform .12s' }"></button>
          </div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:12px">
        <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Keyboard</span>
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr))">
          <div v-for="k in st.keys" :key="k.l" style="display:flex;justify-content:space-between;align-items:center;padding:8px 14px;border-bottom:1px solid var(--om-border);font-size:.78rem;color:var(--om-text)">{{ k.l }}<span style="font-family:var(--font-mono);font-size:.66rem;padding:1px 6px;border:1px solid var(--om-border);border-radius:3px;color:var(--om-text-label)">{{ k.k }}</span></div>
        </div>
        <span style="font-size:.66rem;color:var(--om-text-muted)">Shown with ⌘ on macOS and Ctrl on Windows and Linux.</span>
      </div>
      </div>
    </div>
  </div>
</template>
