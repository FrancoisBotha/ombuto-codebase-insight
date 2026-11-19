// @vitest-environment happy-dom
// GUARD-006 (epic 11 FR-068, FR-069, FR-070, FR-072, NFR-020): Settings →
// OpenRouter and Direct API are real panes (key set / not set with Replace and
// Remove, model picker fed by the real model list, routing and allowed
// providers, Direct API provider / model / "ask before each request"), and the
// Outbound Guard section sets the per-check actions, the deny-list and
// "Keep full sent text".
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as settingsMock from '../../../src/renderer/mock/screens/settings.js';

const SECRET_KEY = 'sk-or-v1-THIS-IS-A-TEST-KEY-1234567890';

const MODELS = [
  { id: 'anthropic/claude-sonnet-4.5', name: 'Anthropic: Claude Sonnet 4.5', description: '', contextLength: 200000, pricing: { promptPerMillion: 3, completionPerMillion: 15 } },
  { id: 'openai/gpt-5-mini', name: 'OpenAI: GPT-5 Mini', description: '', contextLength: 400000, pricing: { promptPerMillion: 0.25, completionPerMillion: 2 } },
  { id: 'qwen/qwen3-coder:free', name: 'Qwen: Qwen3 Coder (free)', description: '', contextLength: 262000, pricing: { promptPerMillion: 0, completionPerMillion: 0 } },
];

function makeBridge({ settings = {}, keys = {}, guard = {}, models = MODELS } = {}) {
  const state = {
    keys: { openrouter: false, anthropic: false, openai: false, ...keys },
    settings: {
      activeProvider: 'embedded', badge: 'Local · Embedded',
      ollama: { endpoint: 'http://127.0.0.1:11434', model: '', remote: false }, cpuOnly: false,
      openRouter: { model: '', routing: { sort: '', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: [] },
      direct: { provider: 'anthropic', model: 'claude-sonnet-4-5', models: { anthropic: 'claude-sonnet-4-5', openai: 'gpt-5-mini' }, askBeforeEachRequest: false },
      ...settings,
    },
    guard: {
      actions: { secrets: 'redact', pii: 'warn', denyList: 'block' }, denyTerms: [], denyPaths: [], keepFullSentText: false, ...guard,
    },
  };
  const view = () => structuredClone({ ...state.settings, keys: state.keys });
  return {
    state,
    models: {
      list: vi.fn(async () => ({ modelsDir: '/m', totalMemBytes: 1, activeModelId: 'a', models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => view()),
      setSettings: vi.fn(async (patch) => {
        const s = state.settings;
        if (patch.activeProvider) s.activeProvider = patch.activeProvider;
        if (patch.ollama) s.ollama = { ...s.ollama, ...patch.ollama };
        if (patch.openRouter) {
          s.openRouter = {
            ...s.openRouter, ...patch.openRouter,
            routing: { ...s.openRouter.routing, ...(patch.openRouter.routing || {}) },
          };
        }
        if (patch.direct) {
          const provider = patch.direct.provider ?? s.direct.provider;
          const models = { ...s.direct.models };
          if (patch.direct.model !== undefined) models[provider] = patch.direct.model;
          s.direct = { ...s.direct, ...patch.direct, provider, models, model: models[provider] };
        }
        return { ok: true, settings: view() };
      }),
      test: vi.fn(async ({ endpoint } = {}) => ({ ok: true, endpoint, message: 'Connected.', models: [] })),
      runtimeStatus: vi.fn(async () => ({ backend: null })),
      keyStatus: vi.fn(async () => ({ ...state.keys })),
      setKey: vi.fn(async (provider) => {
        state.keys[provider] = true;
        return { ok: true, keys: { ...state.keys } };
      }),
      removeKey: vi.fn(async (provider) => {
        state.keys[provider] = false;
        return { ok: true, keys: { ...state.keys } };
      }),
      openRouterModels: vi.fn(async () => ({ ok: true, models })),
    },
    guard: {
      settings: vi.fn(async () => structuredClone(state.guard)),
      setSettings: vi.fn(async (patch) => {
        state.guard = { ...state.guard, ...patch, actions: { ...state.guard.actions, ...(patch.actions || {}) } };
        return { ok: true, settings: structuredClone(state.guard) };
      }),
    },
  };
}

let pinia;
let wrapper;

async function mountTab(ptab) {
  const store = useInsightStore();
  store.go('settings');
  store.setState({ ptab });
  wrapper = mount(SettingsView, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const keyField = (w, provider) => w.find(`[data-api-key="${provider}"]`);

describe('Settings → remote providers and the outbound guard (GUARD-006)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  describe('OpenRouter pane (FR-068, FR-070)', () => {
    it('shows only "not set" with no key, saves the key through IPC and clears the input', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      expect(w.find('[data-openrouter-pane]').exists()).toBe(true);
      const field = keyField(w, 'openrouter');
      expect(field.find('[data-key-status]').attributes('data-set')).toBe('false');
      expect(field.find('[data-key-status]').text()).toMatch(/not set/i);
      const input = field.find('[data-key-input]');
      expect(input.attributes('type')).toBe('password');
      await input.setValue(SECRET_KEY);
      await field.find('[data-key-save]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setKey).toHaveBeenCalledWith('openrouter', SECRET_KEY);
      const after = keyField(w, 'openrouter');
      expect(after.find('[data-key-status]').attributes('data-set')).toBe('true');
      expect(after.find('[data-key-status]').text()).toMatch(/key set/i);
      // The input is cleared (or gone) and the key is nowhere in the rendered page.
      const left = after.find('[data-key-input]');
      if (left.exists()) expect(left.element.value).toBe('');
      expect(w.html()).not.toContain(SECRET_KEY);
    });

    it('never keeps the key in renderer state beyond the input field (NFR-020)', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      const field = keyField(w, 'openrouter');
      await field.find('[data-key-input]').setValue(SECRET_KEY);
      expect(JSON.stringify(useInsightStore().state)).not.toContain(SECRET_KEY);
      await field.find('[data-key-save]').trigger('click');
      await flushPromises();
      expect(JSON.stringify(useInsightStore().state)).not.toContain(SECRET_KEY);
      // Nothing in the component tree's reactive setup state holds it either.
      const holders = [];
      const walk = (vm) => {
        if (!vm) return;
        const setup = vm.setupState || {};
        for (const [k, v] of Object.entries(setup)) {
          try {
            const val = v && typeof v === 'object' && 'value' in v ? v.value : v;
            if (typeof val === 'string' && val.includes(SECRET_KEY)) holders.push(k);
          } catch { /* ignore */ }
        }
        const sub = vm.subTree;
        const visit = (vnode) => {
          if (!vnode) return;
          if (vnode.component) walk(vnode.component);
          if (Array.isArray(vnode.children)) vnode.children.forEach((c) => typeof c === 'object' && visit(c));
        };
        visit(sub);
      };
      walk(w.vm.$);
      expect(holders).toEqual([]);
    });

    it('shows Replace and Remove when a key is set; Remove deletes it through IPC', async () => {
      window.insight = makeBridge({ keys: { openrouter: true } });
      const w = await mountTab('openrouter');
      const field = keyField(w, 'openrouter');
      expect(field.find('[data-key-status]').attributes('data-set')).toBe('true');
      expect(field.find('[data-key-replace]').exists()).toBe(true);
      expect(field.find('[data-key-remove]').exists()).toBe(true);
      expect(field.text()).not.toMatch(/sk-or/);
      await field.find('[data-key-remove]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.removeKey).toHaveBeenCalledWith('openrouter');
      expect(keyField(w, 'openrouter').find('[data-key-status]').attributes('data-set')).toBe('false');
    });

    it('Replace opens the key input and saves the new key', async () => {
      window.insight = makeBridge({ keys: { openrouter: true } });
      const w = await mountTab('openrouter');
      await keyField(w, 'openrouter').find('[data-key-replace]').trigger('click');
      const input = keyField(w, 'openrouter').find('[data-key-input]');
      expect(input.exists()).toBe(true);
      await input.setValue('sk-or-v1-new');
      await keyField(w, 'openrouter').find('[data-key-save]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setKey).toHaveBeenCalledWith('openrouter', 'sk-or-v1-new');
    });

    it('clears the input even when main refuses the key, and shows the reason', async () => {
      const bridge = makeBridge();
      bridge.providers.setKey = vi.fn(async () => ({ ok: false, code: 'encryption_unavailable', message: 'OS encryption is not available' }));
      window.insight = bridge;
      const w = await mountTab('openrouter');
      await keyField(w, 'openrouter').find('[data-key-input]').setValue(SECRET_KEY);
      await keyField(w, 'openrouter').find('[data-key-save]').trigger('click');
      await flushPromises();
      expect(keyField(w, 'openrouter').find('[data-key-input]').element.value).toBe('');
      expect(keyField(w, 'openrouter').find('[data-key-error]').text()).toContain('encryption');
    });

    it('the model picker dialog lists the real OpenRouter models and saves the chosen one', async () => {
      window.insight = makeBridge({ keys: { openrouter: true } });
      const w = await mountTab('openrouter');
      await w.find('[data-openrouter-choose-model]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.openRouterModels).toHaveBeenCalled();
      const dlg = w.find('[data-openrouter-model-dialog]');
      expect(dlg.exists()).toBe(true);
      const rows = dlg.findAll('[data-model-row]').map((r) => r.attributes('data-model-row'));
      expect(rows.sort()).toEqual(MODELS.map((m) => m.id).sort());
      await dlg.find('[data-model-search]').setValue('gpt');
      expect(w.find('[data-openrouter-model-dialog]').findAll('[data-model-row]').map((r) => r.attributes('data-model-row'))).toEqual(['openai/gpt-5-mini']);
      await w.find('[data-model-row="openai/gpt-5-mini"]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ openRouter: { model: 'openai/gpt-5-mini' } });
      expect(w.find('[data-openrouter-model-dialog]').exists()).toBe(false);
      expect(w.find('[data-openrouter-model]').text()).toContain('openai/gpt-5-mini');
    });

    it('the model picker shows the failure when the model list cannot be fetched', async () => {
      const bridge = makeBridge({ keys: { openrouter: true } });
      bridge.providers.openRouterModels = vi.fn(async () => ({ ok: false, code: 'unauthorized', message: 'OpenRouter rejected the key' }));
      window.insight = bridge;
      const w = await mountTab('openrouter');
      await w.find('[data-openrouter-choose-model]').trigger('click');
      await flushPromises();
      expect(w.find('[data-model-error]').text()).toContain('rejected the key');
    });

    it('the model picker is disabled until a key is set', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      expect(w.find('[data-openrouter-choose-model]').attributes('disabled')).toBeDefined();
    });

    it('routing controls save sort, fallbacks and data collection', async () => {
      window.insight = makeBridge({ keys: { openrouter: true } });
      const w = await mountTab('openrouter');
      await w.find('[data-openrouter-sort]').setValue('price');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ openRouter: { routing: { sort: 'price' } } });
      const fallbacks = w.find('[data-openrouter-fallbacks]');
      expect(fallbacks.attributes('aria-checked')).toBe('true');
      await fallbacks.trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ openRouter: { routing: { allowFallbacks: false } } });
      expect(w.find('[data-openrouter-fallbacks]').attributes('aria-checked')).toBe('false');
      const noTraining = w.find('[data-openrouter-data-collection]');
      expect(noTraining.attributes('aria-checked')).toBe('true');
      await noTraining.trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ openRouter: { routing: { dataCollection: 'allow' } } });
    });

    it('allowed providers can be added and removed', async () => {
      window.insight = makeBridge({ keys: { openrouter: true }, settings: { openRouter: { model: '', routing: { sort: '', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: ['anthropic'] } } });
      const w = await mountTab('openrouter');
      const editor = () => w.find('[data-list-editor="allowed-providers"]');
      expect(editor().find('[data-list-item="anthropic"]').exists()).toBe(true);
      await editor().find('[data-list-input]').setValue('openai');
      await editor().find('[data-list-add]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ openRouter: { allowedProviders: ['anthropic', 'openai'] } });
      expect(editor().find('[data-list-item="openai"]').exists()).toBe(true);
      await editor().find('[data-list-item="anthropic"]').find('[data-list-remove]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenLastCalledWith({ openRouter: { allowedProviders: ['openai'] } });
    });

    it('"Use This Provider" makes OpenRouter the active provider in main', async () => {
      window.insight = makeBridge({ keys: { openrouter: true } });
      const w = await mountTab('openrouter');
      await w.find('[data-use-provider]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ activeProvider: 'openrouter' });
      expect(useInsightStore().state.llm).toBe('openrouter');
      expect(w.find('[data-provider-tab="openrouter"]').find('[data-active-dot]').attributes('data-on')).toBe('true');
      expect(w.find('[data-use-provider]').exists()).toBe(false);
    });

    it('reflects OpenRouter as active when main says so', async () => {
      window.insight = makeBridge({ settings: { activeProvider: 'openrouter' } });
      const w = await mountTab('openrouter');
      expect(useInsightStore().state.llm).toBe('openrouter');
      expect(w.find('[data-provider-tab="openrouter"]').find('[data-active-dot]').attributes('data-on')).toBe('true');
    });
  });

  describe('Direct API pane (FR-069, FR-070)', () => {
    it('chooses Anthropic or OpenAI and shows that provider’s key and model', async () => {
      window.insight = makeBridge({ keys: { openai: true } });
      const w = await mountTab('cloud');
      expect(w.find('[data-direct-pane]').exists()).toBe(true);
      const select = w.find('[data-direct-provider]');
      expect(select.findAll('option').map((o) => o.element.value)).toEqual(['anthropic', 'openai']);
      expect(keyField(w, 'anthropic').exists()).toBe(true);
      expect(keyField(w, 'anthropic').find('[data-key-status]').attributes('data-set')).toBe('false');
      expect(w.find('[data-direct-model]').element.value).toBe('claude-sonnet-4-5');
      await select.setValue('openai');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ direct: { provider: 'openai' } });
      expect(keyField(w, 'openai').exists()).toBe(true);
      expect(keyField(w, 'openai').find('[data-key-status]').attributes('data-set')).toBe('true');
      expect(keyField(w, 'openai').find('[data-key-replace]').exists()).toBe(true);
      expect(keyField(w, 'openai').find('[data-key-remove]').exists()).toBe(true);
      expect(w.find('[data-direct-model]').element.value).toBe('gpt-5-mini');
    });

    it('saves the key for the chosen provider and clears the input', async () => {
      window.insight = makeBridge();
      const w = await mountTab('cloud');
      await keyField(w, 'anthropic').find('[data-key-input]').setValue('sk-ant-test-123');
      await keyField(w, 'anthropic').find('[data-key-save]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setKey).toHaveBeenCalledWith('anthropic', 'sk-ant-test-123');
      expect(keyField(w, 'anthropic').find('[data-key-status]').attributes('data-set')).toBe('true');
      expect(w.html()).not.toContain('sk-ant-test-123');
      expect(JSON.stringify(useInsightStore().state)).not.toContain('sk-ant-test-123');
    });

    it('saves the model id', async () => {
      window.insight = makeBridge();
      const w = await mountTab('cloud');
      await w.find('[data-direct-model]').setValue('claude-opus-4-1');
      await w.find('[data-direct-model-save]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ direct: { provider: 'anthropic', model: 'claude-opus-4-1' } });
    });

    it('toggles "Show exactly what will be sent and ask before each request"', async () => {
      window.insight = makeBridge();
      const w = await mountTab('cloud');
      const toggle = w.find('[data-direct-ask-before]');
      expect(w.find('[data-direct-pane]').text()).toContain('Show exactly what will be sent and ask before each request');
      expect(toggle.attributes('aria-checked')).toBe('false');
      await toggle.trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ direct: { askBeforeEachRequest: true } });
      expect(w.find('[data-direct-ask-before]').attributes('aria-checked')).toBe('true');
    });

    it('"Use This Provider" makes the Direct API the active provider in main', async () => {
      window.insight = makeBridge();
      const w = await mountTab('cloud');
      await w.find('[data-use-provider]').trigger('click');
      await flushPromises();
      expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ activeProvider: 'direct' });
      expect(w.find('[data-provider-tab="cloud"]').find('[data-active-dot]').attributes('data-on')).toBe('true');
    });
  });

  describe('Prototype banner', () => {
    it.each(['openrouter', 'cloud'])('is gone from the real %s pane (only the Analysis one is left)', async (ptab) => {
      window.insight = makeBridge();
      const w = await mountTab(ptab);
      const banners = w.findAll('.om-prototype-banner');
      expect(banners).toHaveLength(1);
      expect(w.html().indexOf('om-prototype-banner')).toBeGreaterThan(w.html().indexOf('>Analysis<'));
    });

    it('stays on the Local CLI pane', async () => {
      window.insight = makeBridge();
      const w = await mountTab('cli');
      expect(w.findAll('.om-prototype-banner')).toHaveLength(2);
    });
  });

  describe('Outbound guard section (FR-072, FR-073)', () => {
    it('shows the default actions redact / warn / block', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      const section = w.find('[data-guard-settings]');
      expect(section.exists()).toBe(true);
      const pressed = (check) => section.find(`[data-guard-action="${check}"]`).find('[aria-pressed="true"]').attributes('data-action');
      expect(pressed('secrets')).toBe('redact');
      expect(pressed('pii')).toBe('warn');
      expect(pressed('denyList')).toBe('block');
      for (const check of ['secrets', 'pii', 'denyList']) {
        expect(section.find(`[data-guard-action="${check}"]`).findAll('[data-action]').map((b) => b.attributes('data-action'))).toEqual(['off', 'warn', 'redact', 'block']);
      }
    });

    it('shows the defaults even without a saved guard setting', async () => {
      const bridge = makeBridge();
      bridge.guard.settings = vi.fn(async () => null);
      window.insight = bridge;
      const w = await mountTab('cloud');
      const pressed = (check) => w.find(`[data-guard-action="${check}"]`).find('[aria-pressed="true"]').attributes('data-action');
      expect([pressed('secrets'), pressed('pii'), pressed('denyList')]).toEqual(['redact', 'warn', 'block']);
    });

    it('changes an action through IPC', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      await w.find('[data-guard-action="pii"]').find('[data-action="block"]').trigger('click');
      await flushPromises();
      expect(window.insight.guard.setSettings).toHaveBeenCalledWith({ actions: { pii: 'block' } });
      expect(w.find('[data-guard-action="pii"]').find('[aria-pressed="true"]').attributes('data-action')).toBe('block');
    });

    it('edits deny-list terms and paths', async () => {
      window.insight = makeBridge({ guard: { denyTerms: ['ProjectX'], denyPaths: [] } });
      const w = await mountTab('openrouter');
      const terms = () => w.find('[data-list-editor="deny-terms"]');
      const paths = () => w.find('[data-list-editor="deny-paths"]');
      expect(terms().find('[data-list-item="ProjectX"]').exists()).toBe(true);
      await terms().find('[data-list-input]').setValue('Acme Corp');
      await terms().find('[data-list-add]').trigger('click');
      await flushPromises();
      expect(window.insight.guard.setSettings).toHaveBeenCalledWith({ denyTerms: ['ProjectX', 'Acme Corp'] });
      await paths().find('[data-list-input]').setValue('internal/**');
      await paths().find('[data-list-input]').trigger('keydown', { key: 'Enter' });
      await flushPromises();
      expect(window.insight.guard.setSettings).toHaveBeenCalledWith({ denyPaths: ['internal/**'] });
      await terms().find('[data-list-item="ProjectX"]').find('[data-list-remove]').trigger('click');
      await flushPromises();
      expect(window.insight.guard.setSettings).toHaveBeenLastCalledWith({ denyTerms: ['Acme Corp'] });
    });

    it('toggles "Keep full sent text"', async () => {
      window.insight = makeBridge();
      const w = await mountTab('openrouter');
      const toggle = w.find('[data-guard-keep-sent]');
      expect(w.find('[data-guard-settings]').text()).toContain('Keep full sent text');
      expect(toggle.attributes('aria-checked')).toBe('false');
      await toggle.trigger('click');
      await flushPromises();
      expect(window.insight.guard.setSettings).toHaveBeenCalledWith({ keepFullSentText: true });
      expect(w.find('[data-guard-keep-sent]').attributes('aria-checked')).toBe('true');
    });
  });

  describe('Settings mock (epic 11 §8)', () => {
    it('has no entries for the OpenRouter, Direct API or local providers', () => {
      const ids = (settingsMock.SETTINGS_PROVIDERS || []).map(([id]) => id);
      expect(ids).not.toContain('openrouter');
      expect(ids).not.toContain('cloud');
      expect(ids).not.toContain('local');
      expect(Object.keys(settingsMock.SETTINGS_ACTIVE_NAMES || {})).not.toContain('openrouter');
      expect(Object.keys(settingsMock.SETTINGS_ACTIVE_NAMES || {})).not.toContain('cloud');
      expect(settingsMock.SETTINGS_TOGGLES || {}).not.toHaveProperty('confirm');
      expect(settingsMock.SETTINGS_TOGGLES || {}).not.toHaveProperty('redact');
    });
  });
});
