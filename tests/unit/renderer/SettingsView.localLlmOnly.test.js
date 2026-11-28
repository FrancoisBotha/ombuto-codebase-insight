// @vitest-environment happy-dom
// LOCLLM-002 (epic 43 §4): Settings → General → LLM Provider has a "Local LLM
// only" toggle at the top. It saves through saveProviderSettings and shows
// main's value on load. While it is on, the OpenRouter, Direct API and Local
// CLI tabs are disabled with a tooltip saying why, the active tab moves to the
// local provider main reports, and the Ollama pane says a remote endpoint
// can't be used.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SUB_LINE = 'No request is sent to an external LLM service. OpenRouter, Direct API, Local CLI and remote Ollama are turned off.';
const REMOTE_IDS = ['openrouter', 'direct'];
const isRemoteId = (id) => REMOTE_IDS.includes(id) || String(id).startsWith('cli:');
const isLoopback = (e) => /127\.0\.0\.1|localhost|\[::1\]/.test(String(e));

// A bridge that behaves like main (LOCLLM-001): turning the setting on moves a
// remote active provider to embedded; while on, remote providers are refused.
function makeBridge({ settings = {}, refuse = false } = {}) {
  const state = {
    settings: {
      activeProvider: 'embedded', badge: 'Local · Embedded',
      ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:3b', remote: false }, cpuOnly: false,
      localLlmOnly: false,
      openRouter: { model: '', routing: { sort: '', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: [] },
      direct: { provider: 'anthropic', model: 'claude-x', models: { anthropic: 'claude-x', openai: 'gpt-x' }, askBeforeEachRequest: false },
      ...settings,
    },
  };
  const view = () => structuredClone({ ...state.settings, keys: { openrouter: false, anthropic: false, openai: false } });
  return {
    state,
    models: {
      list: vi.fn(async () => ({ modelsDir: '/m', totalMemBytes: 1, activeModelId: 'a', models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => view()),
      setSettings: vi.fn(async (patch) => {
        if (refuse) return { ok: false, code: 'bad_request', message: 'refused by main' };
        const s = state.settings;
        if (patch.localLlmOnly === false) s.localLlmOnly = false;
        const localAfter = patch.localLlmOnly ?? s.localLlmOnly;
        if (localAfter && patch.activeProvider && isRemoteId(patch.activeProvider)) {
          return { ok: false, code: 'local_only', message: 'is turned off while "Local LLM only" is on' };
        }
        if (patch.activeProvider) s.activeProvider = patch.activeProvider;
        if (patch.ollama) s.ollama = { ...s.ollama, ...patch.ollama, remote: !isLoopback(patch.ollama.endpoint ?? s.ollama.endpoint) };
        if (patch.localLlmOnly === true) {
          if (isRemoteId(s.activeProvider) || (s.activeProvider === 'ollama' && s.ollama.remote)) s.activeProvider = 'embedded';
          s.localLlmOnly = true;
        }
        return { ok: true, settings: view() };
      }),
      test: vi.fn(async ({ endpoint } = {}) => ({ ok: true, endpoint, message: 'Connected.', models: [] })),
      runtimeStatus: vi.fn(async () => ({ backend: null })),
      keyStatus: vi.fn(async () => ({ openrouter: false, anthropic: false, openai: false })),
      openRouterModels: vi.fn(async () => ({ ok: true, models: [] })),
    },
  };
}

let pinia;
let wrapper;

async function mountSettings(ptab) {
  const store = useInsightStore();
  store.go('settings');
  if (ptab) store.setState({ ptab });
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const toggle = (w) => w.find('[data-local-llm-only-toggle]');
const tab = (w, id) => w.find(`[data-provider-tab="${id}"]`);

describe('Settings → LLM Provider → Local LLM only (LOCLLM-002)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  describe('the toggle', () => {
    it('sits at the top of the LLM Provider card with the epic 43 sub-line', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      const row = w.find('[data-local-llm-only]');
      expect(row.exists()).toBe(true);
      expect(row.text()).toContain('Local LLM only');
      expect(w.find('[data-local-llm-only-sub]').text()).toBe(SUB_LINE);
      expect(toggle(w).attributes('role')).toBe('switch');
      expect(toggle(w).attributes('aria-label')).toBe('Local LLM only');
      // At the top: before the provider tabs.
      const html = w.html();
      expect(html.indexOf('data-local-llm-only')).toBeGreaterThan(-1);
      expect(html.indexOf('data-local-llm-only')).toBeLessThan(html.indexOf('data-provider-tab'));
    });

    it("reflects main's value on load", async () => {
      window.insight = makeBridge();
      let w = await mountSettings();
      expect(toggle(w).attributes('aria-checked')).toBe('false');
      w.unmount();
      setActivePinia((pinia = createPinia()));
      window.insight = makeBridge({ settings: { localLlmOnly: true } });
      w = wrapper = await mountSettings();
      expect(toggle(w).attributes('aria-checked')).toBe('true');
    });

    it('saves through saveProviderSettings, both ways', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      await toggle(w).trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenLastCalledWith({ localLlmOnly: true });
      expect(toggle(w).attributes('aria-checked')).toBe('true');
      await toggle(w).trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenLastCalledWith({ localLlmOnly: false });
      expect(toggle(w).attributes('aria-checked')).toBe('false');
      expect(tab(w, 'openrouter').attributes('disabled')).toBeUndefined();
    });

    it("keeps main's value when the save is refused", async () => {
      window.insight = makeBridge({ refuse: true });
      const w = await mountSettings();
      await toggle(w).trigger('click');
      await flushPromises();
      expect(toggle(w).attributes('aria-checked')).toBe('false');
      expect(useInsightStore().state.toast).toMatch(/refused by main/);
    });

    it('turning it on with OpenRouter active moves to the local provider main reports', async () => {
      window.insight = makeBridge({ settings: { activeProvider: 'openrouter' } });
      const w = await mountSettings('openrouter');
      expect(w.find('[data-openrouter-pane]').exists()).toBe(true);
      await toggle(w).trigger('click');
      await flushPromises();
      const store = useInsightStore();
      expect(store.state.llm).toBe('local');
      expect(store.state.localProvider).toBe('embedded');
      expect(w.find('[data-openrouter-pane]').exists()).toBe(false);
      expect(w.find('[data-local-embedded]').exists()).toBe(true);
      expect(tab(w, 'embedded').find('[data-active-dot]').attributes('data-on')).toBe('true');
    });
  });

  describe('while it is on', () => {
    it('disables the OpenRouter, Direct API and Local CLI tabs with a tooltip saying why', async () => {
      window.insight = makeBridge({ settings: { localLlmOnly: true } });
      const w = await mountSettings();
      for (const id of ['openrouter', 'cloud', 'cli']) {
        const t = tab(w, id);
        expect(t.attributes('disabled')).toBeDefined();
        expect(t.attributes('aria-disabled')).toBe('true');
        const tip = w.find(`[data-provider-tab-tip="${id}"]`);
        expect(tip.exists()).toBe(true);
        // A styled OmTooltip, not a native title.
        expect(tip.find('[role="tooltip"]').text()).toMatch(/Local LLM only/);
        expect(tip.find('[role="tooltip"]').text()).toMatch(/external LLM service/);
        expect(t.attributes('title')).toBeUndefined();
      }
      for (const id of ['embedded', 'ollama']) {
        expect(tab(w, id).attributes('disabled')).toBeUndefined();
        expect(w.find(`[data-provider-tab-tip="${id}"]`).exists()).toBe(false);
      }
    });

    it('a disabled tab cannot be picked', async () => {
      window.insight = makeBridge({ settings: { localLlmOnly: true } });
      const w = await mountSettings();
      await tab(w, 'cloud').trigger('click');
      await flushPromises();
      expect(w.find('[data-local-embedded]').exists()).toBe(true);
      expect(useInsightStore().state.ptab).not.toBe('cloud');
    });

    it('a remote tab left open moves to the local provider main reports', async () => {
      window.insight = makeBridge({ settings: { localLlmOnly: true, activeProvider: 'ollama' } });
      const w = await mountSettings('cli');
      expect(w.find('[data-local-ollama]').exists()).toBe(true);
      expect(tab(w, 'ollama').attributes('style')).toContain('var(--om-mint)');
      expect(w.find('[data-use-provider]').exists()).toBe(false);
    });

    it("the Ollama pane says a remote endpoint can't be used", async () => {
      window.insight = makeBridge({ settings: { localLlmOnly: true } });
      const w = await mountSettings('ollama');
      const note = w.find('[data-ollama-local-only-notice]');
      expect(note.exists()).toBe(true);
      expect(note.text()).toMatch(/Local LLM only/);
      expect(note.text()).toMatch(/remote endpoint can.t be used/i);
      // Loopback: still usable.
      expect(w.find('[data-use-local="ollama"]').attributes('disabled')).toBeUndefined();
      // A remote endpoint: no "guarded" notice, and it can't be used.
      await w.find('[data-ollama-endpoint]').setValue('http://192.168.1.20:11434');
      expect(w.find('[data-ollama-remote-notice]').exists()).toBe(false);
      expect(w.find('[data-ollama-local-only-notice]').attributes('data-remote')).toBe('true');
      expect(w.find('[data-use-local="ollama"]').attributes('disabled')).toBeDefined();
    });

    it('the Ollama pane has no such notice while it is off', async () => {
      window.insight = makeBridge();
      const w = await mountSettings('ollama');
      expect(w.find('[data-ollama-local-only-notice]').exists()).toBe(false);
    });
  });
});
