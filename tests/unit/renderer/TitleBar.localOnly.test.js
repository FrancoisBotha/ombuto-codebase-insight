// @vitest-environment happy-dom
// LOCLLM-002 (epic 43 §4): the title-bar privacy badge says "Local only" while
// "Local LLM only" is on, and not otherwise.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';

let pinia;
let wrapper;
let listeners;

function bridge(mode) {
  listeners = [];
  window.insight = {
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'embedded', ollama: {}, cpuOnly: false, localLlmOnly: mode.localLlmOnly === true })),
      privacyMode: vi.fn(async () => mode),
      onPrivacyMode: vi.fn((cb) => { listeners.push(cb); return () => {}; }),
    },
  };
}

async function mountTitleBar() {
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

const EMBEDDED = { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'qwen', readiness: 'ready' };

describe('Title bar: Local only badge (LOCLLM-002)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows "Local only" while the setting is on', async () => {
    bridge({ ...EMBEDDED, localLlmOnly: true });
    const w = await mountTitleBar();
    const chip = w.find('[data-local-only]');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toBe('Local only');
    expect(w.find('[data-privacy-badge]').text()).toBe('Local · Embedded');
  });

  it('hides it while the setting is off, and follows the mode event', async () => {
    bridge(EMBEDDED);
    const w = await mountTitleBar();
    expect(w.find('[data-local-only]').exists()).toBe(false);
    listeners.forEach((l) => l({ ...EMBEDDED, localLlmOnly: true }));
    await flushPromises();
    expect(w.find('[data-local-only]').exists()).toBe(true);
    listeners.forEach((l) => l(EMBEDDED));
    await flushPromises();
    expect(w.find('[data-local-only]').exists()).toBe(false);
  });
});
