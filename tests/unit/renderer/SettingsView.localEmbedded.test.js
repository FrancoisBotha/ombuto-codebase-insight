// @vitest-environment happy-dom
// ASK-008 (epic 10 FR-061, FR-099): Settings → LLM Provider → Local · Embedded
// lists the registry models with size, licence and the RAM recommendation, and
// drives Download / progress / Cancel / Use / Delete through window.insight.models.
// It shows the runtime backend and the "Use CPU only" toggle.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const GB = 1024 ** 3;

function model(over) {
  return {
    id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder-3B-Instruct Q4_K_M', sizeBytes: 2 * GB,
    licence: 'Qwen Research', minRamMb: 8192, contextLength: 32768, default: true,
    state: 'not_downloaded', downloadedBytes: 0, active: false, recommended: true, ...over,
  };
}

function makeBridge({ models, runtime = {}, settings = {} } = {}) {
  let listeners = [];
  const state = {
    models: models ?? [
      model({ id: 'm3b', name: 'Qwen 3B', licence: 'Qwen Research', state: 'ready', active: true }),
      model({ id: 'm15', name: 'Qwen 1.5B', sizeBytes: 1 * GB, licence: 'Apache-2.0', state: 'not_downloaded', default: false, minRamMb: 4096 }),
      model({ id: 'm7b', name: 'Qwen 7B', sizeBytes: 4.7 * GB, licence: 'Apache-2.0', state: 'ready', default: false, recommended: false, minRamMb: 16384 }),
    ],
    settings: { activeProvider: 'embedded', badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false, ...settings },
  };
  const bridge = {
    state,
    emit: (event) => listeners.forEach((l) => l(event)),
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/Users/me/AppData/models', totalMemBytes: 16 * GB, activeModelId: 'm3b', models: state.models.map((m) => ({ ...m })) })),
      download: vi.fn(async (id) => ({ ok: true, modelId: id, started: true })),
      cancel: vi.fn(async () => true),
      delete: vi.fn(async (id) => ({ ok: true, modelId: id })),
      select: vi.fn(async (id) => ({ ok: true, activeModelId: id })),
      onDownloadEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    providers: {
      settings: vi.fn(async () => ({ ...state.settings })),
      setSettings: vi.fn(async (patch) => {
        state.settings = { ...state.settings, ...patch, ...(patch.activeProvider ? { badge: patch.activeProvider === 'ollama' ? 'Local · Ollama' : 'Local · Embedded' } : {}) };
        return { ok: true, settings: { ...state.settings } };
      }),
      test: vi.fn(async () => ({ ok: true, status: 'ok', message: 'Connected', models: [] })),
      runtimeStatus: vi.fn(async () => ({ activeProvider: 'embedded', backend: 'vulkan', cpuOnly: false, cpuOnlyInUse: false, loaded: true, running: true, ...runtime })),
    },
  };
  return bridge;
}

let pinia;
let wrapper;

async function mountSettings() {
  useInsightStore().go('settings');
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const row = (w, id) => w.find(`[data-model-row="${id}"]`);
const btn = (r, name) => r.find(`[data-model-action="${name}"]`);

describe('Settings → Local · Embedded (ASK-008)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('opens on the Local · Embedded tab by default, with separate Embedded and Ollama tabs', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    expect(w.find('[data-provider-tab="embedded"]').text()).toContain('Local · Embedded');
    expect(w.find('[data-provider-tab="ollama"]').text()).toContain('Local · Ollama');
    expect(w.find('[data-local-embedded]').exists()).toBe(true);
    expect(w.find('[data-local-ollama]').exists()).toBe(false);
  });

  it('lists each registry model with name, size, licence and the RAM recommendation', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    const r3 = row(w, 'm3b');
    expect(r3.text()).toContain('Qwen 3B');
    expect(r3.text()).toContain('2.0 GB');
    expect(r3.text()).toContain('Qwen Research');
    expect(r3.text()).toContain('Recommended for this machine');
    const r7 = row(w, 'm7b');
    expect(r7.text()).toContain('4.7 GB');
    expect(r7.text()).toContain('Not recommended (needs 16 GB RAM)');
  });

  it('shows Download for a model that is not downloaded and starts it by id', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    const r = row(w, 'm15');
    expect(btn(r, 'download').exists()).toBe(true);
    expect(btn(r, 'use').exists()).toBe(false);
    expect(btn(r, 'delete').exists()).toBe(false);
    await btn(r, 'download').trigger('click');
    await flushPromises();
    expect(window.insight.models.download).toHaveBeenCalledWith('m15');
    expect(btn(row(w, 'm15'), 'cancel').exists()).toBe(true);
  });

  it('shows a progress bar while downloading, and Cancel cancels', async () => {
    const bridge = makeBridge();
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm15'), 'download').trigger('click');
    await flushPromises();
    bridge.emit({ type: 'progress', modelId: 'm15', receivedBytes: GB / 4, totalBytes: GB });
    await flushPromises();
    const r = row(w, 'm15');
    expect(r.find('[data-model-progress]').exists()).toBe(true);
    expect(r.find('[data-model-progress]').attributes('aria-valuenow')).toBe('25');
    expect(r.text()).toContain('25%');
    await btn(r, 'cancel').trigger('click');
    await flushPromises();
    expect(bridge.models.cancel).toHaveBeenCalledWith('m15');
  });

  it('shows a model already downloading (from the list) with progress', async () => {
    window.insight = makeBridge({ models: [model({ id: 'mx', state: 'downloading', downloadedBytes: GB, sizeBytes: 2 * GB })] });
    const w = await mountSettings();
    const r = row(w, 'mx');
    expect(r.find('[data-model-progress]').attributes('aria-valuenow')).toBe('50');
    expect(btn(r, 'cancel').exists()).toBe(true);
  });

  it('refreshes the list when a download finishes', async () => {
    const bridge = makeBridge();
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm15'), 'download').trigger('click');
    await flushPromises();
    bridge.state.models[1].state = 'ready';
    bridge.emit({ type: 'done', modelId: 'm15', state: 'ready' });
    await flushPromises();
    const r = row(w, 'm15');
    expect(r.find('[data-model-progress]').exists()).toBe(false);
    expect(btn(r, 'use').exists()).toBe(true);
    expect(btn(r, 'delete').exists()).toBe(true);
  });

  it('shows a checksum failure readably', async () => {
    const bridge = makeBridge();
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm15'), 'download').trigger('click');
    await flushPromises();
    bridge.emit({ type: 'error', modelId: 'm15', code: 'CHECKSUM_MISMATCH', message: 'The file failed its SHA-256 check and was deleted; download it again.' });
    await flushPromises();
    const err = row(w, 'm15').find('[data-model-error]');
    expect(err.exists()).toBe(true);
    expect(err.text()).toContain('Checksum check failed');
    expect(err.text()).toContain('SHA-256');
    expect(btn(row(w, 'm15'), 'download').exists()).toBe(true);
  });

  it('shows a network failure readably', async () => {
    const bridge = makeBridge();
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm15'), 'download').trigger('click');
    await flushPromises();
    bridge.emit({ type: 'error', modelId: 'm15', code: 'NETWORK_ERROR', message: 'getaddrinfo ENOTFOUND huggingface.co' });
    await flushPromises();
    expect(row(w, 'm15').find('[data-model-error]').text()).toBe('Network error: getaddrinfo ENOTFOUND huggingface.co');
  });

  it('shows a refused download start readably', async () => {
    const bridge = makeBridge();
    bridge.models.download = vi.fn(async () => ({ ok: false, code: 'UNKNOWN_MODEL', message: 'Unknown model "m15".' }));
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm15'), 'download').trigger('click');
    await flushPromises();
    expect(row(w, 'm15').find('[data-model-error]').text()).toContain('Unknown model');
  });

  it('marks the active model and offers Use on other downloaded models', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    expect(row(w, 'm3b').find('[data-model-active]').exists()).toBe(true);
    expect(btn(row(w, 'm3b'), 'use').exists()).toBe(false);
    await btn(row(w, 'm7b'), 'use').trigger('click');
    await flushPromises();
    expect(window.insight.models.select).toHaveBeenCalledWith('m7b');
  });

  it('Delete deletes a downloaded model and refreshes the list', async () => {
    const bridge = makeBridge();
    window.insight = bridge;
    const w = await mountSettings();
    bridge.models.delete = vi.fn(async (id) => { bridge.state.models[2].state = 'not_downloaded'; return { ok: true, modelId: id }; });
    await btn(row(w, 'm7b'), 'delete').trigger('click');
    await flushPromises();
    expect(bridge.models.delete).toHaveBeenCalledWith('m7b');
    expect(btn(row(w, 'm7b'), 'download').exists()).toBe(true);
  });

  it('shows a delete failure readably', async () => {
    const bridge = makeBridge();
    bridge.models.delete = vi.fn(async () => ({ ok: false, code: 'DELETE_FAILED', message: 'Could not delete Qwen 7B: EBUSY' }));
    window.insight = bridge;
    const w = await mountSettings();
    await btn(row(w, 'm7b'), 'delete').trigger('click');
    await flushPromises();
    expect(row(w, 'm7b').find('[data-model-error]').text()).toContain('Could not delete Qwen 7B');
  });

  it('shows a corrupt model as needing a fresh download', async () => {
    window.insight = makeBridge({ models: [model({ id: 'mc', state: 'corrupt' })] });
    const w = await mountSettings();
    const r = row(w, 'mc');
    expect(btn(r, 'download').exists()).toBe(true);
    expect(r.find('[data-model-error]').text()).toMatch(/verification/i);
  });

  it('shows a readable message when the model list is unavailable', async () => {
    const w = await mountSettings();
    expect(w.find('[data-models-unavailable]').exists()).toBe(true);
  });

  describe('runtime backend (FR-099)', () => {
    it('shows the GPU backend in use', async () => {
      window.insight = makeBridge({ runtime: { backend: 'vulkan' } });
      const w = await mountSettings();
      expect(w.find('[data-runtime-backend]').text()).toContain('GPU · Vulkan');
    });

    it('shows CPU when the runtime runs on the CPU', async () => {
      window.insight = makeBridge({ runtime: { backend: 'cpu' } });
      const w = await mountSettings();
      expect(w.find('[data-runtime-backend]').text()).toContain('CPU');
    });

    it('says the backend is detected on first load when no model is loaded', async () => {
      window.insight = makeBridge({ runtime: { backend: null, loaded: false, running: false } });
      const w = await mountSettings();
      expect(w.find('[data-runtime-backend]').text()).toMatch(/not loaded/i);
    });

    it('"Use CPU only" reflects and saves the setting', async () => {
      const bridge = makeBridge({ settings: { cpuOnly: false } });
      window.insight = bridge;
      const w = await mountSettings();
      const t = w.find('[data-cpu-only-toggle]');
      expect(t.attributes('role')).toBe('switch');
      expect(t.attributes('aria-checked')).toBe('false');
      await t.trigger('click');
      await flushPromises();
      expect(bridge.providers.setSettings).toHaveBeenCalledWith({ cpuOnly: true });
      expect(w.find('[data-cpu-only-toggle]').attributes('aria-checked')).toBe('true');
    });

    it('"Use CPU only" keeps the old value when the save fails', async () => {
      const bridge = makeBridge({ settings: { cpuOnly: true } });
      bridge.providers.setSettings = vi.fn(async () => ({ ok: false, code: 'bad_request', message: 'nope' }));
      window.insight = bridge;
      const w = await mountSettings();
      await w.find('[data-cpu-only-toggle]').trigger('click');
      await flushPromises();
      expect(w.find('[data-cpu-only-toggle]').attributes('aria-checked')).toBe('true');
    });
  });

  it('makes Embedded the active provider when Ollama was active', async () => {
    const bridge = makeBridge({ settings: { activeProvider: 'ollama', badge: 'Local · Ollama' } });
    window.insight = bridge;
    const w = await mountSettings();
    await w.find('[data-provider-tab="embedded"]').trigger('click');
    await flushPromises();
    await w.find('[data-use-local="embedded"]').trigger('click');
    await flushPromises();
    expect(bridge.providers.setSettings).toHaveBeenCalledWith({ activeProvider: 'embedded' });
    expect(useInsightStore().state.localProvider).toBe('embedded');
    expect(useInsightStore().state.llm).toBe('local');
  });

  it('has no Prototype banner on the Local · Embedded pane', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    const html = w.html();
    const banners = [...html.matchAll(/om-prototype-banner/g)].map((m) => m.index);
    // Only the Analysis section's banner remains.
    expect(banners).toHaveLength(1);
    expect(banners[0]).toBeGreaterThan(html.indexOf('>Analysis<'));
  });
});
