// @vitest-environment happy-dom
// GUARD-007 (epic 11 FR-075): the title-bar privacy badge shows the active
// mode from main — Local · Embedded, Local · Ollama, OpenRouter, Direct API,
// Remote · Ollama — and updates when main reports a provider change.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';

let pinia;
let wrapper;

const MODES = {
  local_embedded: { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'qwen' },
  local_ollama: { mode: 'local_ollama', label: 'Local · Ollama', remote: false, provider: 'ollama', model: 'qwen' },
  openrouter: { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: 'openrouter', model: 'a/b' },
  direct: { mode: 'direct', label: 'Direct API', remote: true, provider: 'anthropic', model: 'claude' },
  remote_ollama: { mode: 'remote_ollama', label: 'Remote · Ollama', remote: true, provider: 'ollama', model: 'llama' },
};

function makeBridge(initial) {
  let listeners = [];
  const b = {
    emit: (m) => listeners.forEach((l) => l(m)),
    listenerCount: () => listeners.length,
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'embedded', badge: 'Local · Embedded', ollama: {}, cpuOnly: false })),
      privacyMode: vi.fn(async () => initial),
      onPrivacyMode: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
  };
  window.insight = b;
  return b;
}

async function mountTitleBar() {
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}
const badge = () => wrapper.find('[data-privacy-badge]');

describe('Title bar privacy badge modes (GUARD-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it.each(Object.values(MODES))('shows $label for $mode', async (m) => {
    makeBridge(m);
    await mountTitleBar();
    // HELP-011: the Direct API badge also names its provider ("Direct API · Anthropic").
    expect(badge().text()).toBe(m.mode === 'direct' ? 'Direct API · Anthropic' : m.label);
    expect(wrapper.find('[data-privacy-mode]').attributes('data-privacy-mode')).toBe(m.mode);
    expect(wrapper.find('[data-privacy-mode]').attributes('data-remote')).toBe(String(m.remote));
  });

  it('updates when main reports a provider change', async () => {
    const b = makeBridge(MODES.local_embedded);
    await mountTitleBar();
    expect(badge().text()).toBe('Local · Embedded');
    b.emit(MODES.openrouter);
    await flushPromises();
    expect(badge().text()).toBe('OpenRouter');
    b.emit(MODES.remote_ollama);
    await flushPromises();
    expect(badge().text()).toBe('Remote · Ollama');
    b.emit(MODES.local_ollama);
    await flushPromises();
    expect(badge().text()).toBe('Local · Ollama');
  });

  it('stops listening when unmounted', async () => {
    const b = makeBridge(MODES.direct);
    await mountTitleBar();
    expect(b.listenerCount()).toBe(1);
    wrapper.unmount();
    wrapper = null;
    expect(b.listenerCount()).toBe(0);
  });
});
