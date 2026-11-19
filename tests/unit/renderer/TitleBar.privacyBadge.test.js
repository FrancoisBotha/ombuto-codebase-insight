// @vitest-environment happy-dom
// ASK-008 (epic 10 FR-067): the title-bar privacy badge shows "Local · Embedded"
// or "Local · Ollama" for the active local provider, read from main and
// updated when Settings switches provider.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

let pinia;
let wrapper;

async function mountTitleBar() {
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

const badge = (w) => w.find('[data-privacy-badge]');

describe('Title bar privacy badge (ASK-008)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('defaults to "Local · Embedded" with no bridge', async () => {
    const w = await mountTitleBar();
    expect(badge(w).text()).toBe('Local · Embedded');
  });

  it('shows "Local · Ollama" when main reports Ollama as the active provider', async () => {
    window.insight = { providers: { settings: vi.fn(async () => ({ activeProvider: 'ollama', badge: 'Local · Ollama', ollama: {}, cpuOnly: false })) } };
    const w = await mountTitleBar();
    expect(window.insight.providers.settings).toHaveBeenCalled();
    expect(badge(w).text()).toBe('Local · Ollama');
  });

  it('shows "Local · Embedded" when main reports Embedded', async () => {
    window.insight = { providers: { settings: vi.fn(async () => ({ activeProvider: 'embedded', badge: 'Local · Embedded', ollama: {}, cpuOnly: false })) } };
    const w = await mountTitleBar();
    expect(badge(w).text()).toBe('Local · Embedded');
  });

  it('follows the store when Settings switches the local provider', async () => {
    const w = await mountTitleBar();
    useInsightStore().setState({ llm: 'local', localProvider: 'ollama' });
    await nextTick();
    expect(badge(w).text()).toBe('Local · Ollama');
    useInsightStore().setState({ localProvider: 'embedded' });
    await nextTick();
    expect(badge(w).text()).toBe('Local · Embedded');
  });

  it('shows the remote mode labels (GUARD-007 FR-075) before main has answered', async () => {
    const w = await mountTitleBar();
    useInsightStore().setState({ llm: 'openrouter' });
    await nextTick();
    expect(badge(w).text()).toBe('OpenRouter');
    useInsightStore().setState({ llm: 'cloud' });
    await nextTick();
    expect(badge(w).text()).toBe('Direct API');
  });
});
