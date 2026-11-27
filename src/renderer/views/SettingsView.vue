<script setup>
// Settings screen (prototype lines 1532–1700; view-model in more() "// settings").
// The OpenRouter pane (with its model picker dialog), the Direct API pane and
// the Outbound Guard section are real (epic 11, GUARD-006): see components/settings/.
// Ignored Paths is not here: it is per repository and lives on the Repository
// Settings screen (views/RepoSettingsView.vue, epic 33 FR-190).
// Analysis → "Module summaries (LLM)" (epic 12 FR-079) is real: off by default,
// saved in main, with the count / time / cost estimate for the open commit.
// The Local CLI pane is real too (epic 13, LCLI-006: components/settings/LocalCliPane.vue),
// so no Prototype banner remains under LLM Provider.
// "Defaults for new repositories" (epic 33 §3, §6, REPSET-005; was the
// Analysis card): the Analysis options a repository copies the first time it
// is opened (settingsStore). The rows are components/settings/AnalysisOptions.vue,
// the same component Repository Settings binds to the open repo's own values;
// there is no Languages row (it is per commit, on Repository Settings). A muted
// line says each repository can change these, and with a repo open a link
// opens its Repository Settings. The Analysis Pipeline's "Off in Repository
// Settings" link opens Repository Settings at the option, not this screen.
// The embedding model (epic 16 FR-100, SEMRET-007) is one file shared by all
// repos, so it stays here in its own card (components/settings/EmbeddingModelSection.vue);
// Repository Settings' Semantic search row links to it (`sanchor`).
// Anti-patterns (epic 41 FR-213, XLAP-025): Rule health per rule × language for
// the open repo, and the app-wide developer setting that reveals `audit`
// findings, marked unverified (components/settings/RuleHealthSection.vue).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { usePrivacyStore } from '../stores/privacyStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { SETTINGS_THEMES, SETTINGS_KEYS, fetchProviderSettings, saveProviderSettings } from '../data/insightData.js';
import { localBadge } from '../lib/localAiModel.js';
import { privacyBadge, privacyModeFromState, privacyPanels } from '../lib/privacyModel.js';
import { tabForActiveProvider, activeProviderForTab } from '../lib/remoteAiModel.js';
import LocalEmbeddedPane from '../components/settings/LocalEmbeddedPane.vue';
import LocalOllamaPane from '../components/settings/LocalOllamaPane.vue';
import OpenRouterPane from '../components/settings/OpenRouterPane.vue';
import DirectApiPane from '../components/settings/DirectApiPane.vue';
import LocalCliPane from '../components/settings/LocalCliPane.vue';
import GuardSettingsSection from '../components/settings/GuardSettingsSection.vue';
import WhatWasSentSection from '../components/settings/WhatWasSentSection.vue';
import McpTab from '../components/settings/McpTab.vue';
import AnalysisOptions from '../components/settings/AnalysisOptions.vue';
import EmbeddingModelSection from '../components/settings/EmbeddingModelSection.vue';
import RuleHealthSection from '../components/settings/RuleHealthSection.vue';
import OmButton from '../components/ds/OmButton.vue';
import OmBadge from '../components/ds/OmBadge.vue';
import PromptsTab from '../components/settings/PromptsTab.vue';
import DatabasesTab from '../components/settings/DatabasesTab.vue';

const store = useInsightStore();
const repoStore = useRepoStore();
const S = store.state;
// Settings tabs (PROMPT-002, TOOLS-009, DBTAB-003). stab is a navigation-history
// location (epic 23), so 'databases' is restored by Back and Forward.
const SETTINGS_TABS = Object.freeze([['general', 'General'], ['prompts', 'Prompts'], ['mcp', 'MCP'], ['databases', 'Databases']]);
const settingsTab = computed(() => (SETTINGS_TABS.some(([id]) => id === S.stab) ? S.stab : 'general'));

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

// --- Open at a section (epic 33, REPSET-005) ---
// `sanchor` names a Settings section; 'embedding-model' is set by Repository
// Settings' Semantic search link when no model is downloaded. The section
// scrolls into view once, then the request is cleared. (The Analysis
// Pipeline's per-option link opens Repository Settings instead.)
const ANCHORS = Object.freeze({ 'embedding-model': '[data-settings-embedding]' });
const root = ref(null);
function focusAnchor() {
  const selector = ANCHORS[S.sanchor];
  if (!selector) return;
  nextTick(() => {
    root.value?.querySelector(selector)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    store.setState({ sanchor: null });
  });
}
onMounted(focusAnchor);
watch(() => S.sanchor, focusAnchor);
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

// --- Defaults for new repositories (epic 33 §6, REPSET-005) ---
const openRepoName = computed(() => repoStore.repo?.name || '');
const openRepoSettings = () => store.openRepoSettings();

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
    keys: SETTINGS_KEYS.map(([l, k]) => ({ l, k })),
  };
});
</script>

<template>
  <div ref="root" style="flex:1;min-height:0;overflow:auto">
    <div style="max-width:820px;margin:0 auto;padding:24px 28px 48px;display:flex;flex-direction:column;gap:28px">
      <div style="font-size:1.25rem;font-weight:600;color:var(--om-text-strong)">Settings</div>
      <div role="tablist" aria-label="Settings" style="display:flex;border-bottom:1px solid var(--om-border);gap:4px">
        <button v-for="[tab, tabLabel] in SETTINGS_TABS" :id="'settings-tab-' + tab" :key="tab" role="tab" :aria-selected="settingsTab === tab" :aria-controls="'settings-panel-' + tab" @click="store.setState({ stab: tab })" :style="{ border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '9px 14px 8px', cursor: 'pointer', color: settingsTab === tab ? 'var(--om-mint)' : 'var(--om-text-muted)', borderBottom: '2px solid ' + (settingsTab === tab ? 'var(--om-mint)' : 'transparent'), marginBottom: '-1px' }">{{ tabLabel }}</button>
      </div>
      <div v-if="settingsTab === 'prompts'" id="settings-panel-prompts" role="tabpanel" aria-labelledby="settings-tab-prompts"><PromptsTab /></div>
      <div v-if="settingsTab === 'mcp'" id="settings-panel-mcp" role="tabpanel" aria-labelledby="settings-tab-mcp"><McpTab /></div>
      <div v-if="settingsTab === 'databases'" id="settings-panel-databases" role="tabpanel" aria-labelledby="settings-tab-databases"><DatabasesTab /></div>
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

      <div data-settings-analysis data-settings-defaults style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;flex-direction:column;gap:2px">
          <span data-defaults-title style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Defaults for new repositories</span>
          <span data-defaults-note style="font-size:.76rem;color:var(--om-text-muted)">Each repository can change these in Repository Settings.</span>
          <a v-if="openRepoName" data-defaults-repo-link href="#" @click.prevent="openRepoSettings" style="font-size:.76rem;color:var(--om-teal);text-decoration:none;cursor:pointer">Change these for {{ openRepoName }} in Repository Settings →</a>
        </div>
        <!-- Every row is real (TREND-007): no Prototype banner here. The rows are shared with Repository Settings (REPSET-005). -->
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
          <AnalysisOptions scope="defaults" />
        </div>
      </div>

      <div data-settings-embedding style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Embedding model</span><span style="font-size:.76rem;color:var(--om-text-muted)">The local model Semantic search uses. One download, shared by every repository.</span></div>
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
          <EmbeddingModelSection />
        </div>
      </div>

      <!-- Anti-patterns: Rule health for the open repo and the app-wide developer setting (epic 41 FR-213, XLAP-025). -->
      <div data-settings-rule-health style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Anti-patterns</span><span style="font-size:.76rem;color:var(--om-text-muted)">How each anti-pattern rule is doing in the open repository.</span></div>
        <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
          <RuleHealthSection />
        </div>
      </div>

      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden;flex-shrink:0">
        <div style="display:flex;align-items:center;gap:14px;padding:16px;border-bottom:1px solid var(--om-border);background:var(--om-surface)">
          <div style="width:40px;height:40px;border-radius:6px;background:var(--om-tone-blue-bg);display:flex;align-items:center;justify-content:center;flex-shrink:0"><span class="mdi mdi-palette-outline" style="font-size:1.2rem;color:var(--om-tone-blue-fg)"></span></div>
          <div style="display:flex;flex-direction:column;gap:3px"><span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Appearance</span><span style="font-size:.76rem;color:var(--om-text-muted)">Customize the look and feel of the app</span></div>
        </div>
        <!-- Theme is app-wide. The title bar colour is per repository, in Repository Settings (epic 33 FR-191). -->
        <div style="display:flex;align-items:center;gap:16px;padding:14px 16px">
          <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:0"><span style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">Theme</span><span style="font-size:.74rem;color:var(--om-text-muted)">Switch between light and dark mode</span></div>
          <div style="display:flex;border:1px solid var(--om-border);border-radius:6px;overflow:hidden">
            <button v-for="t in st.themes" :key="t.id" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '7px 16px', cursor: 'pointer', color: t.fg, background: t.bg, transition: 'background-color .15s' }"><span :class="'mdi mdi-' + t.ic"></span>{{ t.l }}</button>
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
