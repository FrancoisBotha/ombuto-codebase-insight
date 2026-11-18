// @vitest-environment happy-dom
// Files blame-age strip (OWNHI-005, epic 4 FR-028): the open file's blame from
// files:blame colours the code pane's 4px gutter from new to old with design
// tokens and a date / author tooltip; the legend uses the same tokens and says
// "history unavailable" or "—" when there is no blame.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import CodeView from '../../../src/renderer/components/CodeView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'a'.repeat(40);
const DAY = 86_400;
const HEAD_AT = Date.UTC(2026, 10, 1) / 1000;
const file = (p) => ({ type: 'file', name: p.split('/').pop(), path: p, language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false });
const TREE = { commitSha: SHA, fileCount: 1, children: [file('src/app.js')] };

const STRIP = {
  commitSha: SHA, path: 'src/app.js', historyAvailable: true, blamed: true, lines: 3,
  headCommittedAt: HEAD_AT, oldestAt: HEAD_AT - 400 * DAY, newestAt: HEAD_AT - DAY,
  ranges: [
    { startLine: 1, endLine: 2, lineCount: 2, sha: '1'.repeat(40), authoredAt: HEAD_AT - 400 * DAY, authorName: 'Ann Author' },
    { startLine: 3, endLine: 3, lineCount: 1, sha: '2'.repeat(40), authoredAt: HEAD_AT - DAY, authorName: 'Bo Builder' },
  ],
};

function bridge(strip = STRIP) {
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: 'a\nb\nc\n' }),
      search: async () => [],
      metrics: async () => null,
      history: async () => null,
      blame: vi.fn(async (p) => (strip ? { ...strip, path: p } : null)),
    },
  };
  return window.insight.files;
}

function mountView(state = {}, stubs = { Teleport: true, CodeView: true }) {
  const pinia = createPinia();
  useInsightStore(pinia).setState(state);
  return mount(FileView, { global: { plugins: [pinia], directives: { hover: {} }, stubs } });
}

afterEach(() => {
  delete window.insight;
});

describe('Files blame-age strip', () => {
  it('loads files:blame for the open file and hands CodeView a line → colour/tooltip function', async () => {
    const api = bridge();
    const wrapper = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    expect(api.blame).toHaveBeenCalledWith('src/app.js');
    const blame = wrapper.findComponent(CodeView).props('blame');
    expect(typeof blame).toBe('function');
    expect(blame(1).bg).toBe('var(--om-gray-700)');
    expect(blame(3).bg).toBe('var(--om-mint)');
    expect(blame(1).tip).toContain('Ann Author');
    expect(blame(1).tip).toContain(new Date((HEAD_AT - 400 * DAY) * 1000).toISOString().slice(0, 10));
    wrapper.unmount();
  });

  it('renders the gutter with token colours and date/author tooltips in the code pane', async () => {
    bridge();
    const wrapper = mountView({ fsel: 'src/app.js' }, { Teleport: true });
    await flushPromises();
    const bars = wrapper.findAll('.cv-age-bar');
    expect(bars.length).toBeGreaterThanOrEqual(3);
    expect(bars[0].attributes('style')).toContain('var(--om-gray-700)');
    expect(bars[2].attributes('style')).toContain('var(--om-mint)');
    expect(bars[2].attributes('title')).toContain('Bo Builder');
    wrapper.unmount();
  });

  it('shows the legend from new to old in design tokens, with no hard-coded colours', async () => {
    bridge();
    const wrapper = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    const legend = wrapper.find('[data-test="blame-legend"]');
    expect(legend.exists()).toBe(true);
    const swatches = legend.findAll('[data-test="blame-swatch"]').map((s) => s.attributes('style'));
    expect(swatches).toHaveLength(4);
    expect(swatches[0]).toContain('var(--om-mint)');
    expect(swatches[3]).toContain('var(--om-gray-700)');
    expect(legend.text()).toContain('new → old');
    expect(legend.text()).not.toMatch(/not analysed yet|history unavailable/i);
    const src = fs.readFileSync(path.join(ROOT, 'src/renderer/views/FileView.vue'), 'utf8');
    expect(src).not.toMatch(/#6dd4a0|#4fa077|#444c56|#2d333b/i);
    wrapper.unmount();
  });

  it('says history unavailable when the strip reports no history, and passes no blame', async () => {
    bridge({ ...STRIP, historyAvailable: false, blamed: false, ranges: [], oldestAt: null, newestAt: null });
    const wrapper = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    expect(wrapper.find('[data-test="blame-legend"]').text()).toContain('history unavailable');
    expect(wrapper.findComponent(CodeView).props('blame')).toBeNull();
    wrapper.unmount();
  });

  it('shows — when the file was not blamed', async () => {
    bridge({ ...STRIP, blamed: false, ranges: [], oldestAt: null, newestAt: null });
    const wrapper = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    const legend = wrapper.find('[data-test="blame-legend"]');
    expect(legend.text()).toContain('—');
    expect(legend.text()).not.toMatch(/history unavailable/i);
    expect(wrapper.findComponent(CodeView).props('blame')).toBeNull();
    wrapper.unmount();
  });
});
