// @vitest-environment happy-dom
// REPSET-005 (epic 33 FR-190, FR-192): components/settings/AnalysisOptions.vue
// holds the Analysis rows used by both Repository Settings (bound to the open
// repo's preferences, REPSET-001 IPC) and Settings → "Defaults for new
// repositories" (bound to settingsStore). Same controls, texts, estimates and
// warnings in both; the Semantic search row is the switch only, and on the
// repo screen it links to Settings' embedding model when none is downloaded.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AnalysisOptions from '../../../src/renderer/components/settings/AnalysisOptions.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'a91f3c2deadbeef0000000000000000000000000';
const EST = { commitSha: SHA, modules: 12, cached: 0, toSummarise: 12, estimatedPromptTokens: 24000, estimatedOutputTokens: 3600 };
const BASE = Object.freeze({
  titleBarColor: null,
  historyRange: 'all',
  onlineDependencyLookups: true,
  secretScan: true,
  moduleSummaries: false,
  autoReanalyseOnBranchSwitch: false,
  semanticSearch: false,
  defaultRetrievalMode: null,
});

/** A bridge with per-repo preferences (keyed by repoId) and the app-wide defaults. */
function makeBridge({ repos = {}, defaults = {}, modelDownloaded = false, privacy = null } = {}) {
  const prefs = Object.fromEntries(Object.entries(repos).map(([id, p]) => [id, { ...BASE, ...p }]));
  const globals = { ...BASE, ...defaults };
  const resolve = (id) => (prefs[id] ??= { ...globals });
  return {
    prefs,
    globals,
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: {
      repoPreferences: vi.fn(async (id) => ({ ...resolve(id) })),
      setRepoPreferences: vi.fn(async (id, patch) => {
        Object.assign(resolve(id), patch);
        return { ok: true, preferences: { ...resolve(id) } };
      }),
      historyRange: vi.fn(async () => globals.historyRange),
      setHistoryRange: vi.fn(async (v) => (globals.historyRange = v)),
      onlineLookups: vi.fn(async () => globals.onlineDependencyLookups),
      setOnlineLookups: vi.fn(async (v) => (globals.onlineDependencyLookups = v)),
      secretScan: vi.fn(async () => globals.secretScan),
      setSecretScan: vi.fn(async (v) => (globals.secretScan = v)),
      moduleSummaries: vi.fn(async () => globals.moduleSummaries),
      setModuleSummaries: vi.fn(async (v) => (globals.moduleSummaries = v)),
      autoReanalyse: vi.fn(async () => globals.autoReanalyseOnBranchSwitch),
      setAutoReanalyse: vi.fn(async (v) => (globals.autoReanalyseOnBranchSwitch = v)),
      semanticSearch: vi.fn(async () => globals.semanticSearch),
      setSemanticSearch: vi.fn(async (v) => (globals.semanticSearch = v)),
      retrievalMode: vi.fn(async () => globals.defaultRetrievalMode),
      setRetrievalMode: vi.fn(async (v) => (globals.defaultRetrievalMode = v)),
    },
    moduleSummaries: { estimate: vi.fn(async () => EST), get: vi.fn(), regenerate: vi.fn() },
    ask: {
      retrievalModes: vi.fn(async () => ({
        repoOpen: true,
        semanticSearchEnabled: true,
        embeddingModel: { id: 'code-embed-q8', name: 'Code Embed Q8', state: modelDownloaded ? 'ready' : 'not_downloaded' },
        modelDownloaded,
        vectorsPresent: modelDownloaded,
        savedDefaultMode: null,
        defaultMode: modelDownloaded ? 'hybrid' : 'lexical',
        modes: {
          lexical: { available: true, reason: null },
          semantic: { available: modelDownloaded, reason: modelDownloaded ? null : 'no model' },
          hybrid: { available: modelDownloaded, reason: modelDownloaded ? null : 'no model' },
        },
      })),
    },
    ...(privacy ? { providers: { privacyMode: vi.fn(async () => privacy), onPrivacyMode: vi.fn(() => () => {}) } } : {}),
  };
}

let pinia;
let wrapper;

async function mountOptions(props) {
  wrapper = mount(AnalysisOptions, { props, global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

const checked = (w, name) => w.find(`[data-${name}-toggle]`).attributes('aria-checked');

describe('AnalysisOptions.vue (REPSET-005)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('holds every Analysis row, in order, with today’s texts and notes', async () => {
    window.insight = makeBridge({ repos: { ra: {} } });
    const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
    const rows = w.findAll('[data-analysis-option]').map((r) => r.attributes('data-analysis-option'));
    expect(rows).toEqual(['history-range', 'online-lookups', 'secret-scan', 'module-summaries', 'auto-reanalyse', 'semantic-search', 'retrieval-mode']);
    expect(w.find('[data-history-range]').text()).toContain('Git history range');
    expect(w.find('[data-history-range-note]').text()).toMatch(/Applies from the next analysis/);
    expect(w.find('[data-online-lookups]').text()).toContain('Online dependency lookups');
    expect(w.find('[data-online-lookups-note]').text()).toContain('Package names and versions are checked online');
    expect(w.find('[data-secret-scan]').text()).toContain('Scan for secrets');
    expect(w.find('[data-module-summaries]').text()).toContain('Module summaries (LLM)');
    expect(w.find('[data-module-summaries-estimate]').text()).toContain('12 modules to summarise');
    expect(w.find('[data-auto-reanalyse]').text()).toContain('Auto re-analyse on branch switch');
    expect(w.find('[data-semantic-search]').text()).toContain('applies from the next analysis');
    expect(w.find('[data-retrieval-mode]').text()).toContain('Default retrieval mode');
    // No Languages row: the repo screen adds its own for the open commit.
    expect(w.find('[data-languages]').exists()).toBe(false);
  });

  it('Semantic search is the switch only: the embedding model stays in Settings', async () => {
    window.insight = makeBridge({ repos: { ra: {} } });
    const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
    expect(w.find('[data-semantic-search-toggle]').exists()).toBe(true);
    expect(w.find('[data-embedding-model]').exists()).toBe(false);
    expect(w.find('[data-embedding-action]').exists()).toBe(false);
  });

  it('shows the remote-provider warning on Module summaries for a remote provider', async () => {
    window.insight = makeBridge({ repos: { ra: {} }, privacy: { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: 'openrouter', model: 'x' } });
    const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
    expect(w.find('[data-module-summaries-estimate]').text()).toMatch(/\$\d/);
    expect(w.find('[data-module-summaries-remote]').text()).toContain('OpenRouter');
  });

  describe('bound to a repo', () => {
    it('reads the repo’s own values, not the defaults', async () => {
      window.insight = makeBridge({
        repos: { ra: { historyRange: '6', onlineDependencyLookups: false, secretScan: false, moduleSummaries: true, autoReanalyseOnBranchSwitch: true, semanticSearch: true } },
      });
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      expect(window.insight.settings.repoPreferences).toHaveBeenCalledWith('ra');
      expect(w.find('[data-history-range] select').element.value).toBe('6');
      expect(checked(w, 'online-lookups')).toBe('false');
      expect(checked(w, 'secret-scan')).toBe('false');
      expect(checked(w, 'module-summaries')).toBe('true');
      expect(checked(w, 'auto-reanalyse')).toBe('true');
      expect(checked(w, 'semantic-search')).toBe('true');
      expect(window.insight.settings.onlineLookups).not.toHaveBeenCalled();
    });

    it('saves each change to the repo through setRepoPreferences, never the defaults', async () => {
      window.insight = makeBridge({ repos: { ra: {} }, modelDownloaded: true });
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      const set = window.insight.settings.setRepoPreferences;
      await w.find('[data-online-lookups-toggle]').trigger('click');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { onlineDependencyLookups: false });
      await w.find('[data-secret-scan-toggle]').trigger('click');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { secretScan: false });
      await w.find('[data-module-summaries-toggle]').trigger('click');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { moduleSummaries: true });
      await w.find('[data-auto-reanalyse-toggle]').trigger('click');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { autoReanalyseOnBranchSwitch: true });
      await w.find('[data-semantic-search-toggle]').trigger('click');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { semanticSearch: true });
      await w.find('[data-history-range] select').setValue('12');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { historyRange: '12' });
      expect(w.find('[data-history-range-note]').text()).toContain('Saved. Applies from the next analysis');
      await w.find('[data-retrieval-mode] select').setValue('semantic');
      await flushPromises();
      expect(set).toHaveBeenLastCalledWith('ra', { defaultRetrievalMode: 'semantic' });
      expect(checked(w, 'online-lookups')).toBe('false');
      expect(checked(w, 'module-summaries')).toBe('true');
      for (const name of ['setOnlineLookups', 'setSecretScan', 'setModuleSummaries', 'setAutoReanalyse', 'setSemanticSearch', 'setHistoryRange', 'setRetrievalMode']) {
        expect(window.insight.settings[name]).not.toHaveBeenCalled();
      }
    });

    it('changing an option on one repo leaves another repo’s values unchanged', async () => {
      window.insight = makeBridge({ repos: { ra: {}, rb: {} } });
      let w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      await w.find('[data-module-summaries-toggle]').trigger('click');
      await w.find('[data-online-lookups-toggle]').trigger('click');
      await flushPromises();
      await w.find('[data-history-range] select').setValue('3');
      await flushPromises();
      expect(window.insight.prefs.ra).toMatchObject({ moduleSummaries: true, onlineDependencyLookups: false, historyRange: '3' });
      expect(window.insight.prefs.rb).toEqual({ ...BASE });
      w.unmount();
      w = await mountOptions({ scope: 'repo', repoId: 'rb' });
      expect(checked(w, 'module-summaries')).toBe('false');
      expect(checked(w, 'online-lookups')).toBe('true');
      expect(w.find('[data-history-range] select').element.value).toBe('all');
      w.unmount();
      w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      expect(checked(w, 'module-summaries')).toBe('true');
      wrapper = w;
    });

    it('reloads when the repo changes', async () => {
      window.insight = makeBridge({ repos: { ra: { secretScan: false }, rb: { secretScan: true } } });
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      expect(checked(w, 'secret-scan')).toBe('false');
      await w.setProps({ repoId: 'rb' });
      await flushPromises();
      expect(checked(w, 'secret-scan')).toBe('true');
    });

    it('keeps the old value when the save is refused', async () => {
      window.insight = makeBridge({ repos: { ra: {} } });
      window.insight.settings.setRepoPreferences = vi.fn(async () => ({ ok: false, message: 'disk full' }));
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      await w.find('[data-secret-scan-toggle]').trigger('click');
      await flushPromises();
      expect(checked(w, 'secret-scan')).toBe('true');
    });

    it('links the Semantic search row to Settings’ embedding model when none is downloaded', async () => {
      window.insight = makeBridge({ repos: { ra: {} }, modelDownloaded: false });
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      const link = w.find('[data-semantic-search] [data-embedding-model-link]');
      expect(link.exists()).toBe(true);
      expect(link.text()).toMatch(/embedding model/i);
      expect(link.text()).toContain('Settings');
      await link.trigger('click');
      const store = useInsightStore();
      expect(store.scr).toBe('settings');
      expect(store.state.stab).toBe('general');
      expect(store.state.sanchor).toBe('embedding-model');
    });

    it('has no embedding model link once the model is downloaded', async () => {
      window.insight = makeBridge({ repos: { ra: {} }, modelDownloaded: true });
      const w = await mountOptions({ scope: 'repo', repoId: 'ra' });
      expect(w.find('[data-embedding-model-link]').exists()).toBe(false);
    });
  });

  describe('bound to the defaults (settingsStore)', () => {
    it('reads and saves the app-wide settings, never a repo', async () => {
      window.insight = makeBridge({ defaults: { secretScan: false, historyRange: '24' } });
      const w = await mountOptions({ scope: 'defaults' });
      expect(checked(w, 'secret-scan')).toBe('false');
      expect(w.find('[data-history-range] select').element.value).toBe('24');
      await w.find('[data-secret-scan-toggle]').trigger('click');
      await flushPromises();
      expect(window.insight.settings.setSecretScan).toHaveBeenCalledWith(true);
      expect(checked(w, 'secret-scan')).toBe('true');
      expect(window.insight.settings.repoPreferences).not.toHaveBeenCalled();
      expect(window.insight.settings.setRepoPreferences).not.toHaveBeenCalled();
    });

    it('has no embedding model link (the model is on the same screen)', async () => {
      window.insight = makeBridge({ modelDownloaded: false });
      const w = await mountOptions({ scope: 'defaults' });
      expect(w.find('[data-embedding-model-link]').exists()).toBe(false);
    });
  });
});
