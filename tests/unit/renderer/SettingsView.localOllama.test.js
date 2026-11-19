// @vitest-environment happy-dom
// ASK-008 (epic 10 FR-098, NFR-017): Settings → LLM Provider → Local · Ollama
// sets the endpoint and the model (listed from the server), tests the
// connection and makes Ollama the active provider. A non-loopback endpoint
// shows the NFR-017 explanation and can't be used.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

function makeBridge({ settings = {}, test } = {}) {
  const state = {
    settings: { activeProvider: 'embedded', badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:3b' }, cpuOnly: false, ...settings },
  };
  return {
    state,
    models: {
      list: vi.fn(async () => ({ modelsDir: '/m', totalMemBytes: 1, activeModelId: 'a', models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => structuredClone(state.settings)),
      setSettings: vi.fn(async (patch) => {
        if (patch.ollama?.endpoint && !/127\.0\.0\.1|localhost|\[::1\]/.test(patch.ollama.endpoint)) {
          return { ok: false, code: 'not_loopback', message: 'not loopback (from main)' };
        }
        state.settings = {
          ...state.settings, ...patch, ollama: { ...state.settings.ollama, ...(patch.ollama || {}) },
          badge: (patch.activeProvider || state.settings.activeProvider) === 'ollama' ? 'Local · Ollama' : 'Local · Embedded',
        };
        return { ok: true, settings: structuredClone(state.settings) };
      }),
      test: vi.fn(test ?? (async ({ endpoint } = {}) => ({
        ok: true, status: 'ok', endpoint, message: `Connected to Ollama at ${endpoint}: 2 models.`,
        models: ['qwen2.5-coder:3b', 'llama3.1:8b'], modelAvailable: true,
      }))),
      runtimeStatus: vi.fn(async () => ({ backend: null })),
    },
  };
}

let pinia;
let wrapper;

async function mountOllama() {
  const store = useInsightStore();
  store.go('settings');
  store.setState({ ptab: 'ollama' });
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const endpoint = (w) => w.find('[data-ollama-endpoint]');
const modelSelect = (w) => w.find('[data-ollama-model]');

describe('Settings → Local · Ollama (ASK-008)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows the saved endpoint and lists the models from the server', async () => {
    window.insight = makeBridge();
    const w = await mountOllama();
    expect(w.find('[data-local-ollama]').exists()).toBe(true);
    expect(endpoint(w).element.value).toBe('http://127.0.0.1:11434');
    expect(window.insight.providers.test).toHaveBeenCalledWith({ endpoint: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:3b' });
    const options = modelSelect(w).findAll('option').map((o) => o.element.value);
    expect(options).toEqual(['qwen2.5-coder:3b', 'llama3.1:8b']);
    expect(modelSelect(w).element.value).toBe('qwen2.5-coder:3b');
  });

  it('Test reports a successful connection', async () => {
    window.insight = makeBridge();
    const w = await mountOllama();
    await w.find('[data-ollama-test]').trigger('click');
    await flushPromises();
    const result = w.find('[data-ollama-test-result]');
    expect(result.attributes('data-ok')).toBe('true');
    expect(result.text()).toContain('Connected to Ollama');
  });

  it('Test reports Ollama not responding', async () => {
    window.insight = makeBridge({
      test: async () => ({ ok: false, status: 'not_reachable', message: "Ollama isn't responding at http://127.0.0.1:11434." }),
    });
    const w = await mountOllama();
    const result = w.find('[data-ollama-test-result]');
    expect(result.attributes('data-ok')).toBe('false');
    expect(result.text()).toContain("Ollama isn't responding");
    expect(modelSelect(w).findAll('option').map((o) => o.element.value)).toEqual(['qwen2.5-coder:3b']);
  });

  it('Test reports a server with no models', async () => {
    window.insight = makeBridge({
      test: async () => ({ ok: false, status: 'no_models', message: 'Connected to Ollama, but it has no models.', models: [] }),
    });
    const w = await mountOllama();
    expect(w.find('[data-ollama-test-result]').text()).toContain('no models');
  });

  it('tests a changed endpoint as a candidate', async () => {
    window.insight = makeBridge();
    const w = await mountOllama();
    await endpoint(w).setValue('http://localhost:11500');
    await w.find('[data-ollama-test]').trigger('click');
    await flushPromises();
    expect(window.insight.providers.test).toHaveBeenLastCalledWith({ endpoint: 'http://localhost:11500', model: 'qwen2.5-coder:3b' });
  });

  it('"Use Ollama" saves endpoint and model and makes Ollama active', async () => {
    window.insight = makeBridge();
    const w = await mountOllama();
    await modelSelect(w).setValue('llama3.1:8b');
    await w.find('[data-use-local="ollama"]').trigger('click');
    await flushPromises();
    expect(window.insight.providers.setSettings).toHaveBeenCalledWith({
      activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama3.1:8b' },
    });
    const store = useInsightStore();
    expect(store.state.llm).toBe('local');
    expect(store.state.localProvider).toBe('ollama');
    expect(w.find('[data-provider-tab="ollama"]').find('[data-active-dot]').attributes('data-on')).toBe('true');
  });

  it('when Ollama is active, Save keeps endpoint and model changes', async () => {
    window.insight = makeBridge({ settings: { activeProvider: 'ollama', badge: 'Local · Ollama' } });
    const w = await mountOllama();
    expect(w.find('[data-use-local="ollama"]').exists()).toBe(false);
    await modelSelect(w).setValue('llama3.1:8b');
    await w.find('[data-ollama-save]').trigger('click');
    await flushPromises();
    expect(window.insight.providers.setSettings).toHaveBeenCalledWith({
      ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama3.1:8b' },
    });
  });

  // GUARD-006 (epic 11, lifts NFR-017): a non-loopback endpoint is accepted
  // and treated as remote, so every request goes through the outbound guard.
  describe('non-loopback endpoint (remote, guarded)', () => {
    it('accepts it, says it will be treated as remote and guarded, and saves it', async () => {
      const bridge = makeBridge();
      bridge.providers.setSettings = vi.fn(async (patch) => ({ ok: true, settings: { ...bridge.state.settings, ...patch, ollama: { ...bridge.state.settings.ollama, ...patch.ollama, remote: true } } }));
      window.insight = bridge;
      const w = await mountOllama();
      expect(w.find('[data-ollama-remote-notice]').exists()).toBe(false);
      await endpoint(w).setValue('http://192.168.1.20:11434');
      const note = w.find('[data-ollama-remote-notice]');
      expect(note.exists()).toBe(true);
      expect(note.text()).toMatch(/remote/i);
      expect(note.text()).toMatch(/guard/i);
      expect(w.find('[data-ollama-loopback-warning]').exists()).toBe(false);
      expect(w.find('[data-ollama-test]').attributes('disabled')).toBeUndefined();
      expect(w.find('[data-use-local="ollama"]').attributes('disabled')).toBeUndefined();
      await w.find('[data-ollama-test]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.test).toHaveBeenLastCalledWith({ endpoint: 'http://192.168.1.20:11434', model: 'qwen2.5-coder:3b' });
      await w.find('[data-use-local="ollama"]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({
        activeProvider: 'ollama', ollama: { endpoint: 'http://192.168.1.20:11434', model: 'qwen2.5-coder:3b' },
      });
    });

    it('shows the remote notice for a saved non-loopback endpoint', async () => {
      window.insight = makeBridge({ settings: { ollama: { endpoint: 'http://10.0.0.5:11434', model: '' } } });
      const w = await mountOllama();
      expect(w.find('[data-ollama-remote-notice]').exists()).toBe(true);
    });

    it('shows main’s refusal if the save is rejected', async () => {
      const bridge = makeBridge();
      bridge.providers.setSettings = vi.fn(async () => ({ ok: false, code: 'invalid_endpoint', message: 'give the server address only, without a path' }));
      window.insight = bridge;
      const w = await mountOllama();
      await w.find('[data-use-local="ollama"]').trigger('click');
      await flushPromises();
      expect(w.find('[data-ollama-save-error]').text()).toContain('without a path');
      expect(useInsightStore().state.localProvider).not.toBe('ollama');
    });
  });

  it('has no Prototype banner on the Local · Ollama pane', async () => {
    window.insight = makeBridge();
    const w = await mountOllama();
    expect(w.findAll('.om-prototype-banner')).toHaveLength(1);
    expect(w.html().indexOf('om-prototype-banner')).toBeGreaterThan(w.html().indexOf('>Analysis<'));
  });
});
