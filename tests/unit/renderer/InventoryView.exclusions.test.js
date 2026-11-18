// @vitest-environment happy-dom
// EXCL-006 (epic 15 FR-097): Size & Inventory's header subline says
// "Excluding N path(s) · M files" when the analysed run applied exclusions,
// with a link to Settings → Analysis; nothing when none were applied.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const INVENTORY = {
  commitSha: 'a'.repeat(40),
  totals: { files: 12, sourceFiles: 10, binaryFiles: 0, generatedFiles: 0, lines: 2113, sourceLines: 2110, bytes: 60000 },
  languages: [],
  sizeDistribution: null,
  largestFiles: [],
  folders: [],
};

function bridge(exclusions) {
  window.insight = {
    inventory: { summary: async () => INVENTORY },
    settings: { exclusions: async () => exclusions },
  };
}

function mountView() {
  const pinia = createPinia();
  const wrapper = mount(InventoryView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store: useInsightStore(pinia) };
}

describe('InventoryView exclusion note (EXCL-006)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows "Excluding 1 path · 412 files" for one applied pattern', async () => {
    bridge({ patterns: ['.ombutocode/'], applied: ['.ombutocode/'], excludedFiles: 412, pending: false });
    const { wrapper } = mountView();
    await flushPromises();
    const note = wrapper.find('[data-test="inv-exclusions"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('Excluding 1 path · 412 files');
    wrapper.unmount();
  });

  it('pluralises paths and formats the file count', async () => {
    bridge({ patterns: ['a/', 'b/'], applied: ['a/', '*.min.js'], excludedFiles: 1234, pending: true });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="inv-exclusions"]').text()).toContain('Excluding 2 paths · 1,234 files');
    wrapper.unmount();
  });

  it('links to Settings → Analysis', async () => {
    bridge({ patterns: ['.ombutocode/'], applied: ['.ombutocode/'], excludedFiles: 3, pending: false });
    const { wrapper, store } = mountView();
    await flushPromises();
    await wrapper.find('[data-test="inv-exclusions-link"]').trigger('click');
    expect(store.scr).toBe('settings');
    expect(store.state.ssec).toBe('analysis');
    wrapper.unmount();
  });

  it('shows nothing when the analysed run applied no exclusions', async () => {
    bridge({ patterns: ['.ombutocode/'], applied: [], excludedFiles: 0, pending: true });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="inv-exclusions"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Excluding');
    wrapper.unmount();
  });

  it('shows nothing before any completed run or without the bridge', async () => {
    bridge({ patterns: [], applied: null, excludedFiles: null, pending: false });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.text()).not.toContain('Excluding');
    wrapper.unmount();
  });

  it('Settings opened from the link scrolls to the Analysis section', async () => {
    window.insight = { settings: { exclusions: async () => null } };
    const scroll = vi.fn();
    const orig = window.HTMLElement.prototype.scrollIntoView;
    window.HTMLElement.prototype.scrollIntoView = scroll;
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    store.go('settings', { ssec: 'analysis' });
    const wrapper = mount(SettingsView, {
      global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
    });
    await flushPromises();
    expect(scroll).toHaveBeenCalled();
    expect(scroll.mock.contexts[0].hasAttribute('data-settings-analysis')).toBe(true);
    expect(store.state.ssec).toBeUndefined();
    window.HTMLElement.prototype.scrollIntoView = orig;
    wrapper.unmount();
  });
});
