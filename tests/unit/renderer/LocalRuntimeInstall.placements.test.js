// @vitest-environment happy-dom
// NPX-006 (epic 44 §3.3): the "Install local AI runtime" panel appears where
// the built-in model and on-device embeddings say "model not downloaded":
// Settings → LLM Provider → Local · Embedded, Settings → Semantic search's
// embedding model, and the Ask first-run panel (embedded provider only). A
// successful install refreshes the provider status there, so the model
// download step follows. A bundled runtime shows none of it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import LocalEmbeddedPane from '../../../src/renderer/components/settings/LocalEmbeddedPane.vue';
import EmbeddingModelSection from '../../../src/renderer/components/settings/EmbeddingModelSection.vue';
import AskView from '../../../src/renderer/views/AskView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const GB = 1024 ** 3;
const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2 * GB, default: true, state: 'not_downloaded', downloadedBytes: 0, active: true, recommended: true, licence: 'Qwen Research' };
const EMB = { id: 'emb', name: 'Embedding model', sizeBytes: 0.3 * GB, state: 'not_downloaded', downloadedBytes: 0, licence: 'Apache-2.0', dimensions: 768 };

function makeBridge({ runtime = 'missing', activeProvider = 'embedded' } = {}) {
  let runtimeListeners = [];
  const b = {
    runtime: { status: runtime },
    emitRuntime: (ev) => runtimeListeners.forEach((l) => l(ev)),
    localRuntime: {
      status: vi.fn(async () => ({ status: b.runtime.status, version: null, pinnedVersion: '3.22.3', installing: false })),
      install: vi.fn(async () => ({ ok: true, started: true })),
      cancel: vi.fn(async () => true),
      onInstallEvent: vi.fn((cb) => { runtimeListeners.push(cb); return () => { runtimeListeners = runtimeListeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 16 * GB, activeModelId: M3B.id, models: [{ ...M3B }], embeddingModels: [{ ...EMB }] })),
      download: vi.fn(async (id) => ({ ok: true, modelId: id, started: true })),
      cancel: vi.fn(async () => true),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => ({ activeProvider, badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false })),
      setSettings: vi.fn(async () => ({ ok: true, settings: {} })),
      runtimeStatus: vi.fn(async () => ({ activeProvider, backend: null, cpuOnly: false, cpuOnlyInUse: null, localRuntime: { status: b.runtime.status, version: null } })),
      privacyMode: vi.fn(async () => null),
      onPrivacyMode: vi.fn(() => () => {}),
    },
    ask: {
      start: vi.fn(),
      again: vi.fn(),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => []),
      retrievalModes: vi.fn(async () => ({ embeddingModel: { id: 'emb' }, modes: {} })),
      investigateSupport: vi.fn(async () => ({ supported: false, reason: 'x' })),
      onEvent: vi.fn(() => () => {}),
    },
    files: { content: vi.fn(async () => null) },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = { name: 'CodeView', props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'], template: '<pre></pre>' };

let pinia;
let wrapper;

async function mountIt(component) {
  wrapper = mount(component, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } } });
  await flushPromises();
  return wrapper;
}

async function mountAsk() {
  useRepoStore(pinia).repo = { repoId: 'repo-1', name: 'demo', path: 'C:/code/demo', headSha: 'a'.repeat(40) };
  return mountIt(AskView);
}

async function installAndSucceed(b, w) {
  await w.find('[data-local-runtime-action="install"]').trigger('click');
  await flushPromises();
  b.runtime.status = 'installed';
  b.emitRuntime({ type: 'done', runtime: { status: 'installed', version: '3.22.3', pinnedVersion: '3.22.3' } });
  await flushPromises();
}

describe('Install local AI runtime: where it appears (NPX-006)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('Settings → Local · Embedded shows it when missing; success refreshes the runtime and the models', async () => {
    const b = makeBridge();
    const w = await mountIt(LocalEmbeddedPane);
    expect(w.find('[data-local-runtime]').exists()).toBe(true);
    expect(w.text()).toContain('Local AI runtime not installed');
    const lists = b.models.list.mock.calls.length;
    const statuses = b.providers.runtimeStatus.mock.calls.length;
    await installAndSucceed(b, w);
    expect(b.models.list.mock.calls.length).toBeGreaterThan(lists);
    expect(b.providers.runtimeStatus.mock.calls.length).toBeGreaterThan(statuses);
    // The model download step follows.
    expect(w.find(`[data-model-row="${M3B.id}"] [data-model-action="download"]`).exists()).toBe(true);
  });

  it('Settings → Semantic search shows it when missing; success refreshes the retrieval modes', async () => {
    const b = makeBridge();
    const w = await mountIt(EmbeddingModelSection);
    expect(w.find('[data-local-runtime]').exists()).toBe(true);
    const modes = b.ask.retrievalModes.mock.calls.length;
    await installAndSucceed(b, w);
    expect(b.ask.retrievalModes.mock.calls.length).toBeGreaterThan(modes);
    expect(w.find('[data-embedding-action="download"]').exists()).toBe(true);
  });

  it('Ask shows it with the first-run panel for the embedded provider; success refreshes the provider', async () => {
    const b = makeBridge();
    const w = await mountAsk();
    expect(w.find('[data-local-runtime]').exists()).toBe(true);
    expect(w.find('[data-test="ask-first-run"]').exists()).toBe(true);
    const settingsCalls = b.providers.settings.mock.calls.length;
    await installAndSucceed(b, w);
    expect(b.providers.settings.mock.calls.length).toBeGreaterThan(settingsCalls);
    expect(w.find('[data-test="ask-first-run"] [data-test="ask-download"]').exists()).toBe(true);
  });

  it('Ask does not show it for Ollama (or other providers that do not need it)', async () => {
    makeBridge({ activeProvider: 'ollama' });
    const w = await mountAsk();
    expect(w.find('[data-local-runtime]').exists()).toBe(false);
  });

  it.each([
    ['Local · Embedded', LocalEmbeddedPane],
    ['Semantic search', EmbeddingModelSection],
  ])('%s: a bundled runtime (source builds) shows none of it', async (_name, component) => {
    makeBridge({ runtime: 'bundled' });
    const w = await mountIt(component);
    expect(w.find('[data-local-runtime]').exists()).toBe(false);
    expect(w.text()).not.toContain('Local AI runtime');
  });

  it('Ask: a bundled runtime shows none of it', async () => {
    makeBridge({ runtime: 'bundled' });
    const w = await mountAsk();
    expect(w.find('[data-local-runtime]').exists()).toBe(false);
  });
});
