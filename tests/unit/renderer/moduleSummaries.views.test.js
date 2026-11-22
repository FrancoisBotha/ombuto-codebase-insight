// @vitest-environment happy-dom
// AIEXP-006 (epic 12 FR-079, FR-080, §10): module summaries on screen.
// Settings → Analysis "Module summaries (LLM)" toggle (off by default, bound
// to the setting in main) with the count / time / cost estimate; the Indexing
// AI enrichment row as the optional stage; the Architecture inspector AI block
// with provider, model, commit, date and Regenerate; the Files Summary tab
// with the file's module summary or a Generate action.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const SHA = 'a91f3c2deadbeef0000000000000000000000000';
const EST = { commitSha: SHA, modules: 12, cached: 0, toSummarise: 12, estimatedPromptTokens: 24000, estimatedOutputTokens: 3600 };
const summaryFor = (modulePath, text = 'Handles billing and invoices.') => ({
  modulePath, summaryMd: text, provider: 'ollama', model: 'llama3.1:8b', commitSha: SHA, createdAt: Date.UTC(2026, 10, 18) / 1000, guardLogId: null,
});

let pinia;
let wrapper;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
  setModuleLayoutRunner(null);
  document.body.innerHTML = '';
});

// --- Settings --------------------------------------------------------------------

function settingsBridge({ initial = false, estimate = EST, privacy = null } = {}) {
  let value = initial;
  return {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: {
      onlineLookups: vi.fn(async () => true),
      setOnlineLookups: vi.fn(async (e) => e),
      secretScan: vi.fn(async () => true),
      setSecretScan: vi.fn(async (e) => e),
      moduleSummaries: vi.fn(async () => value),
      setModuleSummaries: vi.fn(async (e) => { value = e; return value; }),
    },
    moduleSummaries: { estimate: vi.fn(async () => estimate), get: vi.fn(), regenerate: vi.fn() },
    ...(privacy ? { providers: { privacyMode: vi.fn(async () => privacy), onPrivacyMode: vi.fn(() => () => {}) } } : {}),
  };
}

async function mountSettings() {
  useInsightStore().go('settings');
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const sToggle = (w) => w.find('[data-module-summaries-toggle]');

describe('Settings → Analysis → Module summaries (LLM)', () => {
  it('is in the Analysis section, labelled, and off by default without a bridge', async () => {
    const w = await mountSettings();
    const row = w.find('[data-settings-analysis]').find('[data-module-summaries]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain('Module summaries (LLM)');
    expect(sToggle(w).attributes('role')).toBe('switch');
    expect(sToggle(w).attributes('aria-checked')).toBe('false');
  });

  it('reads the setting from main and saves clicks through setModuleSummaries', async () => {
    window.insight = settingsBridge({ initial: false });
    const w = await mountSettings();
    expect(window.insight.settings.moduleSummaries).toHaveBeenCalled();
    expect(sToggle(w).attributes('aria-checked')).toBe('false');
    await sToggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setModuleSummaries).toHaveBeenCalledWith(true);
    expect(sToggle(w).attributes('aria-checked')).toBe('true');
  });

  it('keeps the old value when the save fails', async () => {
    window.insight = settingsBridge({ initial: false });
    window.insight.settings.setModuleSummaries = vi.fn(async () => ({ ok: false, code: 'bad_request', message: 'x' }));
    const w = await mountSettings();
    await sToggle(w).trigger('click');
    await flushPromises();
    expect(sToggle(w).attributes('aria-checked')).toBe('false');
  });

  it('shows the number of modules to summarise and a rough time estimate before the first run', async () => {
    window.insight = settingsBridge({ initial: false });
    const w = await mountSettings();
    expect(window.insight.moduleSummaries.estimate).toHaveBeenCalled();
    const est = w.find('[data-module-summaries-estimate]');
    expect(est.exists()).toBe(true);
    expect(est.text()).toContain('12 modules to summarise');
    expect(est.text()).toMatch(/about|under a minute/);
    expect(w.find('[data-module-summaries-remote]').exists()).toBe(false);
  });

  it('notes the remote provider and a rough cost when the provider is remote', async () => {
    window.insight = settingsBridge({ privacy: { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: 'openrouter', model: 'x' } });
    const w = await mountSettings();
    const est = w.find('[data-module-summaries-estimate]');
    expect(est.text()).toMatch(/\$\d/);
    expect(w.find('[data-module-summaries-remote]').text()).toContain('OpenRouter');
  });

  it('the old prototype "Write module summaries after indexing" row is gone', async () => {
    const w = await mountSettings();
    expect(w.text()).not.toContain('Write module summaries after indexing');
  });
});

// --- Indexing --------------------------------------------------------------------

const REPO = { path: 'C:\\dev\\harbor-api', repoId: 'id1', name: 'harbor-api', headSha: SHA, branch: 'main', committedAt: 1, lastAnalysedAt: null };
let listeners;
function indexingBridge() {
  listeners = [];
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: null, fileCount: 0, lastRun: null })),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: {
      status: vi.fn(async () => null),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => {}; }),
    },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
    settings: { moduleSummaries: vi.fn(async () => false) },
  };
}
const ev = (type, fields = {}) => ({ type, runId: 7, repoId: 'id1', commitSha: SHA, ...fields });

describe('Indexing · AI enrichment optional stage', () => {
  it('shows AI enrichment as the optional LLM stage, skipped with the reason when the setting is off', async () => {
    window.insight = indexingBridge();
    const repoStore = useRepoStore();
    repoStore.start();
    await repoStore.setOpened({ ok: true, status: 'indexing', repo: REPO, run: null });
    useInsightStore().go('indexing');
    wrapper = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    const push = (e) => listeners.forEach((l) => l(e));
    push(ev(WORKER_MSG.RUN_STARTED, { stages: [{ id: 'extract_files', label: 'Extract files' }, { id: 'ai_enrichment', label: 'AI enrichment' }] }));
    await flushPromises();
    let row = wrapper.find('[data-stage="ai_enrichment"]');
    expect(row.text()).toContain('Optional · LLM');
    expect(row.text()).toContain('Off in Repository Settings');
    push(ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'ai_enrichment', reason: 'Module summaries (LLM) is off in Settings → Analysis.' }));
    await flushPromises();
    row = wrapper.find('[data-stage="ai_enrichment"]');
    expect(row.attributes('data-status')).toBe('skipped');
    expect(row.text()).toContain('Skipped');
    expect(row.text()).toContain('Off in Repository Settings');
    expect(row.find('[data-stage-message]').text()).toContain('off in Settings');
    expect(row.text()).not.toContain('not built yet');
  });
});

// --- Architecture ----------------------------------------------------------------

const elk = new ELK();
const mod = (path) => ({ path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null });
const GRAPH = { commitSha: SHA, modules: [mod('src/billing'), mod('src/shared')], edges: [{ from: 'src/billing', to: 'src/shared', importCount: 1, inCycle: false }], cycles: [], unresolvedImports: null };

function archBridge(summaries = {}) {
  const store = { ...summaries };
  window.insight = {
    architecture: { moduleGraph: async () => GRAPH, module: async () => null },
    moduleSummaries: {
      get: vi.fn(async (p) => ({ ok: true, summary: store[p] ?? null })),
      regenerate: vi.fn(async (p) => { store[p] = summaryFor(p, 'Fresh summary of ' + p); return { ok: true, summary: store[p] }; }),
      estimate: vi.fn(async () => EST),
    },
  };
  return window.insight.moduleSummaries;
}

async function until(fn, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    await flushPromises();
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('Architecture inspector · module summary AI block', () => {
  beforeEach(() => setModuleLayoutRunner((g) => runElkLayout(elk, g)));

  it('shows the selected module summary with provider, model, commit and date, and Regenerate replaces it', async () => {
    const api = archBridge({ 'src/billing': summaryFor('src/billing') });
    useInsightStore().setState({ arch: 'module', node: 'src/billing' });
    wrapper = mount(ArchitectureView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
    await until(() => wrapper.find('[data-module-summary]').text().includes('Handles billing'));
    const block = wrapper.find('[data-inspector] [data-module-summary]');
    expect(api.get).toHaveBeenCalledWith('src/billing');
    expect(block.text()).toContain('Module summary · AI');
    expect(block.find('[data-ai-meta]').text()).toBe('ollama · llama3.1:8b · a91f3c2 · 2026-11-18');
    const btn = block.find('[data-ai-action]');
    expect(btn.text()).toContain('Regenerate');
    await btn.trigger('click');
    await flushPromises();
    expect(api.regenerate).toHaveBeenCalledWith('src/billing');
    expect(wrapper.find('[data-module-summary]').text()).toContain('Fresh summary of src/billing');
  });

  it('with no summary for the module it offers Generate', async () => {
    archBridge({});
    useInsightStore().setState({ arch: 'module', node: 'src/shared' });
    wrapper = mount(ArchitectureView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
    await until(() => wrapper.find('[data-module-summary] [data-ai-action]').exists());
    expect(wrapper.find('[data-module-summary] [data-ai-action]').text()).toContain('Generate');
    expect(wrapper.find('[data-module-summary]').text()).not.toContain('not available yet');
  });
});

// --- Files -----------------------------------------------------------------------

function fileBridge(summaries = {}) {
  const store = { ...summaries };
  window.insight = {
    files: {
      tree: async () => ({ commitSha: SHA, fileCount: 1, children: [] }),
      content: async (p) => ({ path: p, language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false, content: 'a\n' }),
      search: async () => [],
      metrics: async (p) => ({ file: { path: p, modulePath: 'src/billing', loc: 3, lines: 3, functionCount: 0, complexitySum: 0, complexityAvg: 0, complexityMax: 0, isTest: false }, functions: [] }),
      dependencies: async (p) => ({ commitSha: SHA, path: p, modulePath: 'src/billing', inCycle: false, cycleId: null, imports: [], importers: [] }),
    },
    history: { status: async () => null },
    moduleSummaries: {
      get: vi.fn(async (p) => ({ ok: true, summary: store[p] ?? null })),
      regenerate: vi.fn(async (p) => { store[p] = summaryFor(p, 'Generated summary'); return { ok: true, summary: store[p] }; }),
      estimate: vi.fn(async () => EST),
    },
  };
  return window.insight.moduleSummaries;
}

function mountFiles(state) {
  const store = useInsightStore(pinia);
  store.setState(state);
  wrapper = mount(FileView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
  return wrapper;
}

describe('Files · Summary tab shows the module summary', () => {
  it('shows the summary of the file\'s module in an AI block instead of "Not analysed yet"', async () => {
    const api = fileBridge({ 'src/billing': summaryFor('src/billing') });
    const w = mountFiles({ fsel: 'src/billing/invoice.js', ftab: 'summary' });
    await flushPromises();
    await flushPromises();
    expect(api.get).toHaveBeenCalledWith('src/billing');
    const block = w.find('[data-module-summary]');
    expect(block.exists()).toBe(true);
    expect(block.text()).toContain('Handles billing and invoices.');
    expect(block.find('[data-ai-meta]').text()).toContain('llama3.1:8b');
    expect(block.find('[data-ai-action]').text()).toContain('Regenerate');
    expect(w.text()).not.toContain('Not analysed yet');
  });

  it('with no summary it shows a Generate action that writes one', async () => {
    const api = fileBridge({});
    const w = mountFiles({ fsel: 'src/billing/invoice.js', ftab: 'summary' });
    await flushPromises();
    await flushPromises();
    const btn = w.find('[data-module-summary] [data-ai-action]');
    expect(btn.text()).toContain('Generate');
    expect(w.text()).not.toContain('Not analysed yet');
    await btn.trigger('click');
    await flushPromises();
    expect(api.regenerate).toHaveBeenCalledWith('src/billing');
    expect(w.find('[data-module-summary]').text()).toContain('Generated summary');
  });
});
