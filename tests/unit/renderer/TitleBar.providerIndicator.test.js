// @vitest-environment happy-dom
// HELP-011 (epic 21 FR-149): the title bar's read-only provider indicator —
// method · provider · model with a readiness dot, a details tooltip
// (OmTooltip) on hover and focus, live updates from PRIVACY_MODE_EVENT, and
// no click action.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';

let pinia;
let wrapper;

const MODES = {
  embedded: { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'Qwen2.5-Coder 3B', readiness: 'ready' },
  ollama: { mode: 'local_ollama', label: 'Local · Ollama', remote: false, provider: 'ollama', model: 'llama3.1:8b', readiness: 'ready' },
  openrouter: { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: null, model: 'anthropic/claude-sonnet', readiness: 'ready' },
  direct: { mode: 'direct', label: 'Direct API', remote: true, provider: 'anthropic', model: 'claude-sonnet', readiness: 'ready' },
  cli: { mode: 'local_cli', label: 'Local CLI · Claude Code', remote: true, provider: 'cli:claude', model: 'Claude Code', bypass: false, readiness: 'ready' },
};

const SETTINGS = {
  activeProvider: 'embedded',
  badge: 'Local · Embedded',
  ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama3.1:8b', remote: false },
  openRouter: { model: 'anthropic/claude-sonnet', routing: { sort: '', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: [] },
  cpuOnly: false,
};

function makeBridge(initial, settings = SETTINGS) {
  let listeners = [];
  const b = {
    emit: (m) => listeners.forEach((l) => l(m)),
    providers: {
      settings: vi.fn(async () => settings),
      privacyMode: vi.fn(async () => initial),
      onPrivacyMode: vi.fn((cb) => {
        listeners.push(cb);
        return () => {
          listeners = listeners.filter((l) => l !== cb);
        };
      }),
    },
  };
  window.insight = b;
  return b;
}

async function mountTitleBar() {
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } }, attachTo: document.body });
  await flushPromises();
  return wrapper;
}

const indicator = () => wrapper.find('[data-provider-indicator]');
const label = () => wrapper.find('[data-provider-label]');
const dot = () => wrapper.find('[data-readiness-dot]');
const tip = () => wrapper.find('[data-provider-indicator-tip]');
const tipShown = () => {
  const el = wrapper.find('[role="tooltip"]');
  return el.exists() && el.element.style.display !== 'none' && el.find('[data-provider-indicator-tip]').exists();
};

describe('Title bar provider indicator (HELP-011)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it.each([
    ['embedded', 'Local · Embedded · Qwen2.5-Coder 3B'],
    ['ollama', 'Local · Ollama · llama3.1:8b'],
    ['openrouter', 'OpenRouter · anthropic/claude-sonnet'],
    ['direct', 'Direct API · Anthropic · claude-sonnet'],
    ['cli', 'Local CLI · Claude Code'],
  ])('%s shows "%s"', async (key, text) => {
    makeBridge(MODES[key]);
    await mountTitleBar();
    expect(label().text()).toBe(text);
    expect(indicator().attributes('data-privacy-mode')).toBe(MODES[key].mode);
  });

  it.each([
    ['ready', '--om-mint'],
    ['downloading', '--om-blue'],
    ['not_configured', '--om-tone-yellow-fg'],
    ['model_missing', '--om-tone-yellow-fg'],
    ['unreachable', '--om-danger'],
  ])('readiness %s colours the dot %s', async (readiness, token) => {
    makeBridge({ ...MODES.embedded, readiness });
    await mountTitleBar();
    expect(indicator().attributes('data-readiness')).toBe(readiness);
    expect(dot().attributes('style')).toContain(`var(${token})`);
  });

  it('shows the label text at full contrast', async () => {
    makeBridge(MODES.ollama);
    await mountTitleBar();
    const style = indicator().attributes('style');
    expect(style).not.toMatch(/rgba\(255,\s*255,\s*255,\s*0?\.65\)/);
    expect(style).toMatch(/color:\s*(#fff|rgb\(255,\s*255,\s*255\))/i);
  });

  it('truncates a long model name and keeps the full name in the tooltip', async () => {
    const long = 'meta-llama/llama-3.1-405b-instruct-turbo-preview';
    makeBridge({ ...MODES.openrouter, model: long });
    await mountTitleBar();
    expect(wrapper.find('[data-provider-model]').text()).not.toBe(long);
    expect(wrapper.find('[data-provider-model]').text().endsWith('…')).toBe(true);
    expect(tip().text()).toContain(long);
  });

  it('opens the details tooltip on focus with the Ollama endpoint and guard state', async () => {
    makeBridge(MODES.ollama);
    await mountTitleBar();
    expect(tipShown()).toBe(false);
    await wrapper.find('[data-provider-indicator-anchor] .om-tooltip-anchor').trigger('focusin');
    await flushPromises();
    expect(tipShown()).toBe(true);
    const text = tip().text();
    expect(text).toContain('http://127.0.0.1:11434');
    expect(text).toMatch(/never leaves this machine/);
    expect(text).toMatch(/Guard/);
  });

  it('opens the details tooltip on hover', async () => {
    vi.useFakeTimers();
    try {
      makeBridge(MODES.embedded);
      await mountTitleBar();
      await wrapper.find('[data-provider-indicator-anchor]').trigger('mouseenter');
      vi.advanceTimersByTime(300);
      await flushPromises();
      expect(tipShown()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows OpenRouter routing and data collection', async () => {
    makeBridge(MODES.openrouter);
    await mountTitleBar();
    const text = tip().text();
    expect(text).toMatch(/openrouter\.ai/);
    expect(text).toMatch(/OpenRouter picks the provider/);
    expect(text).toMatch(/Denied/);
  });

  it('shows "Guard bypassed" for a CLI with bypass on', async () => {
    makeBridge({ ...MODES.cli, bypass: true });
    await mountTitleBar();
    expect(tip().text()).toMatch(/Guard bypassed/);
    expect(wrapper.find('[data-guard-bypassed]').exists()).toBe(true);
  });

  it('updates live when the provider or model changes in Settings', async () => {
    const b = makeBridge(MODES.embedded);
    await mountTitleBar();
    expect(label().text()).toBe('Local · Embedded · Qwen2.5-Coder 3B');
    b.emit({ ...MODES.embedded, model: 'Qwen2.5-Coder 7B', readiness: 'model_missing' });
    await flushPromises();
    expect(label().text()).toBe('Local · Embedded · Qwen2.5-Coder 7B');
    expect(indicator().attributes('data-readiness')).toBe('model_missing');
    b.emit(MODES.direct);
    await flushPromises();
    expect(label().text()).toBe('Direct API · Anthropic · claude-sonnet');
    b.emit({ ...MODES.ollama, readiness: 'unreachable' });
    await flushPromises();
    expect(label().text()).toBe('Local · Ollama · llama3.1:8b');
    expect(indicator().attributes('data-readiness')).toBe('unreachable');
  });

  it('re-reads the provider settings when the mode changes (endpoint and routing follow)', async () => {
    const b = makeBridge(MODES.embedded);
    await mountTitleBar();
    const calls = b.providers.settings.mock.calls.length;
    b.emit(MODES.ollama);
    await flushPromises();
    expect(b.providers.settings.mock.calls.length).toBeGreaterThan(calls);
  });

  it('is display only: clicking it does not change the provider', async () => {
    const b = makeBridge(MODES.embedded);
    b.providers.setSettings = vi.fn();
    await mountTitleBar();
    await indicator().trigger('click');
    await flushPromises();
    expect(b.providers.setSettings).not.toHaveBeenCalled();
    expect(label().text()).toBe('Local · Embedded · Qwen2.5-Coder 3B');
  });
});
