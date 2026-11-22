// @vitest-environment happy-dom
// SEMRET-007 (epic 16 FR-100, §3): Settings → Analysis → Semantic search. The
// "Semantic search" switch is the persisted setting, the embedding model shows
// its download state with Download / progress / Cancel (the Epic 10 model
// manager's data seam and helpers), and the Lexical / Semantic / Hybrid
// default-mode select saves the default, with unavailable modes disabled and
// their reason as a tooltip.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const OFF = 'Semantic search is off. Turn it on in Settings → Analysis → Semantic search.';
const NO_MODEL = 'The embedding model is not downloaded. Download it in Settings → Analysis → Semantic search.';

function embedding(over = {}) {
  return { id: 'code-embed-q8', name: 'Code Embed Q8', kind: 'embedding', sizeBytes: 1 * GB, dimensions: 768, licence: 'Apache-2.0', state: 'not_downloaded', downloadedBytes: 0, active: false, ...over };
}

function makeBridge({ enabled = false, saved = null, modelState = 'not_downloaded', vectors = false, failSave = false } = {}) {
  let listeners = [];
  const state = { enabled, saved, modelState };
  const modes = () => {
    const downloaded = state.modelState === 'ready';
    const reason = !state.enabled ? OFF : !downloaded ? NO_MODEL : !vectors ? 'no vectors' : null;
    const available = reason === null;
    return {
      repoOpen: true,
      semanticSearchEnabled: state.enabled,
      embeddingModel: { id: 'code-embed-q8', name: 'Code Embed Q8', state: state.modelState },
      modelDownloaded: downloaded,
      vectorsPresent: downloaded && vectors,
      savedDefaultMode: state.saved,
      defaultMode: state.saved && (state.saved === 'lexical' || available) ? state.saved : available ? 'hybrid' : 'lexical',
      modes: { lexical: { available: true, reason: null }, semantic: { available, reason }, hybrid: { available, reason } },
    };
  };
  return {
    state,
    emit: (event) => listeners.forEach((l) => l(event)),
    settings: {
      exclusions: vi.fn(async () => null),
      onlineLookups: vi.fn(async () => true),
      secretScan: vi.fn(async () => true),
      semanticSearch: vi.fn(async () => state.enabled),
      setSemanticSearch: vi.fn(async (value) => {
        if (failSave) throw new Error('disk full');
        state.enabled = value;
        return value;
      }),
      retrievalMode: vi.fn(async () => state.saved),
      setRetrievalMode: vi.fn(async (mode) => {
        if (failSave) throw new Error('disk full');
        state.saved = mode;
        return mode;
      }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/models', totalMemBytes: 16 * GB, activeModelId: null, models: [], embeddingModels: [embedding({ state: state.modelState })] })),
      download: vi.fn(async (id) => ({ ok: true, modelId: id, started: true })),
      cancel: vi.fn(async () => true),
      onDownloadEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    ask: { retrievalModes: vi.fn(async () => modes()) },
  };
}

let pinia;
let wrapper;

async function mountSettings() {
  useInsightStore().go('settings');
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const section = (w) => w.find('[data-settings-analysis] [data-semantic-search]');
const toggle = (w) => section(w).find('[data-semantic-search-toggle]');
// REPSET-005: the embedding model is app-wide, in its own Settings card; the
// switch and the default mode are rows of the "Defaults for new repositories" card.
const card = (w) => w.find('[data-settings-analysis]');
const modelRow = (w) => w.find('[data-settings-embedding] [data-embedding-model]');
const action = (w, name) => modelRow(w).find(`[data-embedding-action="${name}"]`);
const modeSelect = (w) => card(w).find('[data-retrieval-mode] select');
const option = (w, value) => modeSelect(w).find(`option[value="${value}"]`);

describe('Settings → Analysis → Semantic search (SEMRET-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  describe('Semantic search toggle', () => {
    it('sits in the Analysis card, labelled, bound to the persisted setting', async () => {
      window.insight = makeBridge({ enabled: true });
      const w = await mountSettings();
      expect(window.insight.settings.semanticSearch).toHaveBeenCalled();
      expect(section(w).exists()).toBe(true);
      expect(section(w).text()).toContain('Semantic search');
      expect(toggle(w).attributes('role')).toBe('switch');
      expect(toggle(w).attributes('aria-checked')).toBe('true');
    });

    it('is off without a bridge', async () => {
      const w = await mountSettings();
      expect(toggle(w).attributes('aria-checked')).toBe('false');
    });

    it('clicking saves through setSemanticSearch and a fresh mount reads it back', async () => {
      window.insight = makeBridge({ enabled: false });
      let w = await mountSettings();
      await toggle(w).trigger('click');
      await flushPromises();
      expect(window.insight.settings.setSemanticSearch).toHaveBeenCalledWith(true);
      expect(toggle(w).attributes('aria-checked')).toBe('true');
      w.unmount();
      wrapper = null;
      w = await mountSettings();
      expect(toggle(w).attributes('aria-checked')).toBe('true');
    });

    it('keeps the old value when the save fails', async () => {
      window.insight = makeBridge({ enabled: false, failSave: true });
      const w = await mountSettings();
      await toggle(w).trigger('click');
      await flushPromises();
      expect(toggle(w).attributes('aria-checked')).toBe('false');
    });
  });

  describe('embedding model download state', () => {
    it('is its own app-wide card, outside the defaults card (REPSET-005)', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      expect(w.find('[data-settings-embedding]').exists()).toBe(true);
      expect(card(w).find('[data-embedding-model]').exists()).toBe(false);
      expect(w.find('[data-settings-embedding]').text()).toContain('Embedding model');
    });

    it('scrolls into view when opened from Repository Settings’ link, then clears the request (REPSET-005)', async () => {
      window.insight = makeBridge();
      const scrolled = [];
      const spy = vi.spyOn(window.HTMLElement.prototype, 'scrollIntoView').mockImplementation(function () { scrolled.push(this); });
      useInsightStore().go('settings', { stab: 'general', sanchor: 'embedding-model' });
      wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
      await flushPromises();
      expect(scrolled.some((el) => el.hasAttribute('data-settings-embedding'))).toBe(true);
      expect(useInsightStore().state.sanchor).toBeNull();
      spy.mockRestore();
    });

    it('shows the embedding model as not downloaded with a Download button that starts it by id', async () => {
      window.insight = makeBridge({ modelState: 'not_downloaded' });
      const w = await mountSettings();
      expect(modelRow(w).exists()).toBe(true);
      expect(modelRow(w).attributes('data-model-state')).toBe('not_downloaded');
      expect(modelRow(w).text()).toContain('Code Embed Q8');
      expect(modelRow(w).text()).toContain('1.0 GB');
      expect(modelRow(w).text()).toContain('Not downloaded');
      await action(w, 'download').trigger('click');
      await flushPromises();
      expect(window.insight.models.download).toHaveBeenCalledWith('code-embed-q8');
      expect(action(w, 'cancel').exists()).toBe(true);
    });

    it('shows download progress and cancels it', async () => {
      window.insight = makeBridge({ modelState: 'not_downloaded' });
      const w = await mountSettings();
      await action(w, 'download').trigger('click');
      await flushPromises();
      window.insight.emit({ type: 'progress', modelId: 'code-embed-q8', receivedBytes: 512 * MB, totalBytes: 1 * GB });
      await flushPromises();
      const bar = modelRow(w).find('[data-embedding-progress]');
      expect(bar.exists()).toBe(true);
      expect(bar.attributes('aria-valuenow')).toBe('50');
      expect(modelRow(w).text()).toContain('512 MB of 1.0 GB');
      await action(w, 'cancel').trigger('click');
      await flushPromises();
      expect(window.insight.models.cancel).toHaveBeenCalledWith('code-embed-q8');
      expect(modelRow(w).find('[data-embedding-progress]').exists()).toBe(false);
      expect(action(w, 'download').exists()).toBe(true);
    });

    it('reads as downloaded once the download finishes and refreshes the modes', async () => {
      window.insight = makeBridge({ enabled: true, modelState: 'not_downloaded' });
      const w = await mountSettings();
      await action(w, 'download').trigger('click');
      await flushPromises();
      window.insight.state.modelState = 'ready';
      const calls = window.insight.ask.retrievalModes.mock.calls.length;
      window.insight.emit({ type: 'done', modelId: 'code-embed-q8' });
      await flushPromises();
      expect(modelRow(w).attributes('data-model-state')).toBe('ready');
      expect(modelRow(w).text()).toContain('Downloaded');
      expect(action(w, 'download').exists()).toBe(false);
      expect(action(w, 'cancel').exists()).toBe(false);
      expect(window.insight.ask.retrievalModes.mock.calls.length).toBeGreaterThan(calls);
    });

    it('shows a failed download’s error', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      await action(w, 'download').trigger('click');
      await flushPromises();
      window.insight.emit({ type: 'error', modelId: 'code-embed-q8', code: 'CHECKSUM_MISMATCH', message: 'sha256 differs' });
      await flushPromises();
      expect(modelRow(w).find('[data-embedding-error]').text()).toContain('Checksum check failed: sha256 differs');
    });
  });

  describe('default retrieval mode', () => {
    it('lists Lexical / Semantic / Hybrid and disables the unavailable ones with the reason as a tooltip', async () => {
      window.insight = makeBridge({ enabled: false });
      const w = await mountSettings();
      const sel = modeSelect(w);
      expect(sel.exists()).toBe(true);
      expect(sel.findAll('option').map((o) => o.text())).toEqual(['Lexical', 'Semantic', 'Hybrid']);
      expect(sel.element.value).toBe('lexical');
      expect(option(w, 'lexical').attributes('disabled')).toBeUndefined();
      for (const mode of ['semantic', 'hybrid']) {
        expect(option(w, mode).attributes('disabled')).toBeDefined();
        expect(option(w, mode).attributes('title')).toBe(OFF);
      }
      expect(card(w).find('[data-retrieval-mode-reason]').text()).toContain(OFF);
    });

    it('enables Semantic and Hybrid once the model and vectors are present', async () => {
      window.insight = makeBridge({ enabled: true, modelState: 'ready', vectors: true });
      const w = await mountSettings();
      for (const mode of ['semantic', 'hybrid']) {
        expect(option(w, mode).attributes('disabled')).toBeUndefined();
        expect(option(w, mode).attributes('title')).toBeUndefined();
      }
      expect(modeSelect(w).element.value).toBe('hybrid');
    });

    it('saves the chosen default through setRetrievalMode and a fresh mount shows it', async () => {
      window.insight = makeBridge({ enabled: true, modelState: 'ready', vectors: true });
      let w = await mountSettings();
      await modeSelect(w).setValue('semantic');
      await flushPromises();
      expect(window.insight.settings.setRetrievalMode).toHaveBeenCalledWith('semantic');
      w.unmount();
      wrapper = null;
      w = await mountSettings();
      expect(modeSelect(w).element.value).toBe('semantic');
    });

    it('reverts the select when the save fails', async () => {
      window.insight = makeBridge({ enabled: true, modelState: 'ready', vectors: true, failSave: true });
      const w = await mountSettings();
      await modeSelect(w).setValue('lexical');
      await flushPromises();
      expect(modeSelect(w).element.value).toBe('hybrid');
    });

    it('turning semantic search on re-reads the mode availability', async () => {
      window.insight = makeBridge({ enabled: false, modelState: 'ready', vectors: true });
      const w = await mountSettings();
      expect(option(w, 'hybrid').attributes('disabled')).toBeDefined();
      await toggle(w).trigger('click');
      await flushPromises();
      expect(option(w, 'hybrid').attributes('disabled')).toBeUndefined();
    });
  });
});
