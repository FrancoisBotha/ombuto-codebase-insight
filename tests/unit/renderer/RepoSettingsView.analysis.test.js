// @vitest-environment happy-dom
// REPSET-005 (epic 33 FR-190, FR-192, §3): the Repository Settings ANALYSIS
// card. It holds the read-only Languages detected row for the open commit and
// AnalysisOptions bound to the open repo's preferences. The Analysis
// Pipeline's "Off in Repository Settings" link opens this screen at a row
// (`sfocus`, moved here from Settings).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import AnalysisOptions from '../../../src/renderer/components/settings/AnalysisOptions.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };
const BETA = { path: 'D:\\work\\beta', repoId: 'rb', name: 'beta', headSha: 'bbbbbbb2222', branch: 'dev' };
const BASE = { titleBarColor: null, historyRange: 'all', onlineDependencyLookups: true, secretScan: true, moduleSummaries: false, autoReanalyseOnBranchSwitch: false, semanticSearch: false, defaultRetrievalMode: null };

function makeBridge({ languages = null, prefs = { ra: { ...BASE }, rb: { ...BASE } } } = {}) {
  return {
    prefs,
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: { summary: vi.fn(async () => (languages ? { available: true, summary: { languages } } : null)) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], pending: false })),
      repoPreferences: vi.fn(async (id) => ({ ...(prefs[id] ?? BASE) })),
      setRepoPreferences: vi.fn(async (id, patch) => {
        prefs[id] = { ...(prefs[id] ?? BASE), ...patch };
        return { ok: true, preferences: { ...prefs[id] } };
      }),
      secretScan: vi.fn(async () => true),
      setSecretScan: vi.fn(async (v) => v),
    },
  };
}

let pinia;
let wrapper;

async function mountScreen({ repo = ALPHA, sfocus } = {}) {
  useRepoStore().repo = repo;
  const store = useInsightStore();
  store.go('repo-settings', sfocus ? { sfocus } : undefined);
  wrapper = mount(RepoSettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const card = (w) => w.find('[data-repo-settings-section="analysis"]');

describe('Repository Settings → Analysis (REPSET-005)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
    vi.restoreAllMocks();
  });

  it('uses AnalysisOptions bound to the open repo', async () => {
    window.insight = makeBridge();
    const w = await mountScreen();
    const options = card(w).findComponent(AnalysisOptions);
    expect(options.exists()).toBe(true);
    expect(options.props('scope')).toBe('repo');
    expect(options.props('repoId')).toBe('ra');
    for (const row of ['history-range', 'online-lookups', 'secret-scan', 'module-summaries', 'auto-reanalyse', 'semantic-search', 'retrieval-mode']) {
      expect(card(w).find(`[data-analysis-option="${row}"]`).exists()).toBe(true);
    }
    expect(window.insight.settings.repoPreferences).toHaveBeenCalledWith('ra');
  });

  it('a change saves to the open repo only', async () => {
    window.insight = makeBridge();
    const w = await mountScreen();
    await card(w).find('[data-secret-scan-toggle]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setRepoPreferences).toHaveBeenCalledWith('ra', { secretScan: false });
    expect(window.insight.settings.setSecretScan).not.toHaveBeenCalled();
    expect(window.insight.prefs.rb.secretScan).toBe(true);
  });

  it('follows a repo switch while open', async () => {
    window.insight = makeBridge({ prefs: { ra: { ...BASE, secretScan: false }, rb: { ...BASE, secretScan: true } } });
    const w = await mountScreen();
    expect(card(w).find('[data-secret-scan-toggle]').attributes('aria-checked')).toBe('false');
    useRepoStore().repo = BETA;
    await flushPromises();
    expect(card(w).findComponent(AnalysisOptions).props('repoId')).toBe('rb');
    expect(card(w).find('[data-secret-scan-toggle]').attributes('aria-checked')).toBe('true');
  });

  it('shows the open commit’s Languages detected, read-only, above the options', async () => {
    window.insight = makeBridge({ languages: [{ language: 'javascript', loc: 900, share: 0.9 }, { language: 'sql', loc: 100, share: 0.1 }] });
    const w = await mountScreen();
    const langs = card(w).find('[data-languages]');
    expect(langs.exists()).toBe(true);
    expect(langs.text()).toContain('Languages Detected');
    expect(langs.findAll('[data-language]')).toHaveLength(2);
    expect(langs.text()).toContain('JavaScript');
    expect(langs.find('input, select, [role="switch"]').exists()).toBe(false);
    const html = card(w).html();
    expect(html.indexOf('data-languages')).toBeLessThan(html.indexOf('data-analysis-option'));
  });

  it('says so when the open commit has not been analysed', async () => {
    window.insight = makeBridge();
    const w = await mountScreen();
    const langs = card(w).find('[data-languages]');
    expect(langs.findAll('[data-language]')).toHaveLength(0);
    expect(langs.text()).toMatch(/Analyse this repository to see its languages|Open and analyse a repository/);
  });

  it('opens at the row named by sfocus and clears the request', async () => {
    window.insight = makeBridge();
    const scrolled = [];
    vi.spyOn(window.HTMLElement.prototype, 'scrollIntoView').mockImplementation(function () { scrolled.push(this); });
    await mountScreen({ sfocus: 'module-summaries' });
    await flushPromises();
    expect(scrolled.some((el) => el.hasAttribute('data-module-summaries'))).toBe(true);
    expect(useInsightStore().state.sfocus).toBeNull();
  });
});
