// @vitest-environment happy-dom
// EXCL-006 (epic 15 FR-097): Size & Inventory's header subline says
// "Excluding N path(s) · M files" when the analysed run applied exclusions,
// with a link to Repository Settings (EXCL-009); nothing when none were applied.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';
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

  it('links to Repository Settings, not Settings → Analysis (EXCL-009)', async () => {
    bridge({ patterns: ['.ombutocode/'], applied: ['.ombutocode/'], excludedFiles: 3, pending: false });
    const { wrapper, store } = mountView();
    store.go('inventory');
    await flushPromises();
    await wrapper.find('[data-test="inv-exclusions-link"]').trigger('click');
    expect(store.scr).toBe('repo-settings'); // REPSET-003: a screen, not a modal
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
});
