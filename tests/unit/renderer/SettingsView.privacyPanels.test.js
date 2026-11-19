// @vitest-environment happy-dom
// GUARD-007 (epic 11 FR-075): Settings' "Sent per request" / "Never sent"
// panels describe the real behaviour of the active mode reported by main, and
// follow it when the provider changes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';

const MODES = {
  embedded: { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'qwen' },
  openrouter: { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: 'openrouter', model: 'anthropic/claude-sonnet' },
  direct: { mode: 'direct', label: 'Direct API', remote: true, provider: 'openai', model: 'gpt-x' },
};

function makeBridge(initial, settings = {}) {
  let listeners = [];
  const b = {
    emit: (m) => listeners.forEach((l) => l(m)),
    models: {
      list: vi.fn(async () => ({ modelsDir: '/m', totalMemBytes: 1, activeModelId: 'a', models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'embedded', badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false, ...settings })),
      runtimeStatus: vi.fn(async () => ({ backend: null })),
      privacyMode: vi.fn(async () => initial),
      onPrivacyMode: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    settings: {},
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;
async function mountSettings() {
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}
const sent = () => wrapper.find('[data-sent-panel]');
const never = () => wrapper.find('[data-never-panel]');

describe('Settings privacy panels (GUARD-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('local embedded: nothing leaves this machine', async () => {
    makeBridge(MODES.embedded);
    await mountSettings();
    expect(sent().text()).toMatch(/Your question/);
    expect(sent().text()).toMatch(/never leaves this machine/i);
    expect(sent().text()).not.toMatch(/outbound guard/i);
    expect(never().text()).toMatch(/network/i);
  });

  it('OpenRouter: question + snippets after the guard; never keys, full repo, git history', async () => {
    makeBridge(MODES.openrouter);
    await mountSettings();
    expect(sent().text()).toMatch(/after the outbound guard/i);
    expect(sent().text()).toMatch(/openrouter\.ai/);
    expect(never().text()).toMatch(/API key/i);
    expect(never().text()).toMatch(/full repository/i);
    expect(never().text()).toMatch(/git history/i);
    expect(wrapper.text()).toContain('Active: OpenRouter');
  });

  it('Direct API with "ask before each request" mentions the approval', async () => {
    makeBridge(MODES.direct, { activeProvider: 'direct', direct: { provider: 'openai', model: 'gpt-x', askBeforeEachRequest: true } });
    await mountSettings();
    expect(sent().text()).toMatch(/api\.openai\.com/);
    expect(sent().text()).toMatch(/only after you approve/i);
  });

  it('follows a provider change reported by main', async () => {
    const b = makeBridge(MODES.embedded);
    await mountSettings();
    expect(sent().text()).toMatch(/never leaves this machine/i);
    b.emit(MODES.openrouter);
    await flushPromises();
    expect(sent().text()).toMatch(/openrouter\.ai/);
  });
});
