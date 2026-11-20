// @vitest-environment happy-dom
// Hotspots inspector "Changes Together With" (MODST-008, epic 6 FR-040): the
// selected file's co-change partners from hotspots:cochange with a coupling
// score (confidence), a NO IMPORT tag on pairs with has_import_edge = 0, each
// linking to the file; clean empty states without history or partners.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { tipFor } from './metricTipAssertions.js';

const SHA = 'c0ffee'.padEnd(40, '0');
const PATHS = ['src/core/engine.js', 'src/ui/panel.js'];

function summary({ history = true } = {}) {
  return {
    commitSha: SHA, metric: 'churn_x_complexity', historyAvailable: history, headCommittedAt: 1_760_000_000, fixKeywords: ['fix'],
    files: PATHS.map((p, i) => ({
      rank: i + 1, path: p, modulePath: p.split('/').slice(0, -1).join('/'), language: 'javascript', lines: 100, loc: 100,
      functionCount: 1, complexitySum: 10, complexityMax: 10, churnCommits: history ? 3 : null, churnLines: null,
      firstCommitAt: null, lastCommitAt: null, codeAgeDays: history ? 1 : null, fixCommits: history ? 0 : null,
      authorCount: null, busFactor: null, topOwnerName: null, topOwnerShare: null, isTest: false, isGenerated: false,
      metrics: { churn_x_complexity: history ? 30 - i : null, complexity: 10 },
    })),
  };
}

const PARTNERS = {
  'src/core/engine.js': [
    { path: 'src/core/parser.js', coCommits: 8, support: 0.08, confidence: 0.71, hasImportEdge: true },
    { path: 'docs/engine.md', coCommits: 5, support: 0.05, confidence: 0.44, hasImportEdge: false },
  ],
};

function bridge({ history = true, partners = PARTNERS } = {}) {
  window.insight = {
    hotspots: {
      summary: vi.fn(async () => summary({ history })),
      fileTimeline: vi.fn(async () => null),
      fileOwnership: vi.fn(async () => null),
      cochange: vi.fn(async (p) => ({ commitSha: SHA, path: p, partners: partners[p] ?? [] })),
    },
    history: {
      status: async () => (history
        ? { commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' }
        : { commitSha: SHA, available: false, reason: 'shallow', message: null, stageStatus: 'skipped' }),
    },
  };
  return window.insight;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const panel = (w) => w.find('[data-test="hs-cochange"]');

afterEach(() => {
  delete window.insight;
});

describe('Hotspots Changes Together With', () => {
  it('fetchCochange calls the bridge and degrades to null without it', async () => {
    await expect(data.fetchCochange('x')).resolves.toBeNull();
    const api = bridge();
    await expect(data.fetchCochange('src/core/engine.js')).resolves.toMatchObject({ partners: expect.any(Array) });
    expect(api.hotspots.cochange).toHaveBeenCalledWith('src/core/engine.js', expect.objectContaining({ limit: expect.any(Number) }));
    api.hotspots.cochange = async () => { throw new Error('boom'); };
    await expect(data.fetchCochange('x')).resolves.toBeNull();
  });

  it('lists partners with a coupling score and NO IMPORT on pairs without an import edge (AC3)', async () => {
    const api = bridge();
    const { wrapper } = mountView({ sel: 'src/core/engine.js' });
    await flushPromises();
    expect(api.hotspots.cochange).toHaveBeenCalledWith('src/core/engine.js', expect.anything());
    const rows = panel(wrapper).findAll('[data-test="hs-cochange-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('parser.js');
    expect(rows[0].text()).toContain('0.71');
    expect(rows[0].text()).not.toMatch(/no import/i);
    expect(rows[1].text()).toContain('engine.md');
    expect(rows[1].text()).toContain('0.44');
    expect(rows[1].find('[data-test="hs-no-import"]').exists()).toBe(true);
    expect(rows[1].text()).toMatch(/no import/i);
    wrapper.unmount();
  });

  it('entries link to the file (AC3)', async () => {
    bridge();
    const { wrapper, store } = mountView({ sel: 'src/core/engine.js' });
    await flushPromises();
    await panel(wrapper).findAll('[data-test="hs-cochange-row"]')[1].trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('docs/engine.md');
    wrapper.unmount();
  });

  it('shows a clean empty state when the file has no co-change partners (AC5)', async () => {
    bridge();
    const { wrapper } = mountView({ sel: 'src/ui/panel.js' });
    await flushPromises();
    expect(panel(wrapper).findAll('[data-test="hs-cochange-row"]')).toHaveLength(0);
    expect(panel(wrapper).text()).toMatch(/No files changed together/);
    expect(panel(wrapper).text()).not.toContain('Not analysed yet');
    wrapper.unmount();
  });

  it('says History unavailable without git history (AC5)', async () => {
    bridge({ history: false });
    const { wrapper } = mountView({ sel: 'src/core/engine.js' });
    await flushPromises();
    expect(panel(wrapper).findAll('[data-test="hs-cochange-row"]')).toHaveLength(0);
    expect(panel(wrapper).text()).toContain('History unavailable');
    wrapper.unmount();
  });

  // HELP-004 (FR-148): each coupling score is a cochange_confidence MetricTip
  // with its value; using the tooltip does not open the row's file.
  it('wraps each coupling score in a cochange_confidence MetricTip (HELP-004)', async () => {
    bridge();
    const { wrapper, store } = mountView({ sel: 'src/core/engine.js' });
    await flushPromises();
    const scores = panel(wrapper).findAll('[data-test="hs-cochange-score"]');
    expect(scores.map((s) => s.text())).toEqual(['0.71', '0.44']);
    for (const s of scores) {
      expect(s.attributes('title')).toBeUndefined();
      const t = tipFor(wrapper, s);
      expect(t.props('metric')).toBe('cochange_confidence');
      expect(t.props('value')).toBe(s.text());
    }
    await tipFor(wrapper, scores[0]).find('.om-metric-tip__more').trigger('click');
    expect(store.state.screen).not.toBe('file');
    wrapper.unmount();
  });
});
