// @vitest-environment happy-dom
// FLOW-005 (epic 27 FR-170): Hotspots' Top Files list gains a sortable "Flow
// reach" column (reach_prod / total with a small bar), a breakdown tooltip by
// kind with the weak-edge count, a "Chokepoints only" filter, a chokepoint
// mark and an untested mark (has_test = 0). The sort and the filter are
// location state, so Back / Forward restore them.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore, LOCATION_KEYS } from '../../../src/renderer/stores/insightStore.js';
import { tipFor } from './metricTipAssertions.js';

const SHA = 'f00dbee'.padEnd(40, '0');
const HEAD_AT = 1_760_000_000;

// path, loc, churn×complexity score, hasTest
const FILES = [
  ['src/core/engine.js', 900, 900, true],
  ['src/core/parser.js', 400, 500, false],
  ['src/services/ledger.js', 300, 100, false],
  ['lib/helpers.js', 120, 10, null],
];

const FLOW = {
  commitSha: SHA, totalProd: 38, totalTest: 12,
  files: [
    { path: 'src/services/ledger.js', reachProd: 31, reachProdWeak: 34, reachTest: 4, totalProd: 38, chokepointCount: 9, byKind: { http_route: 29, main: 2 }, approximate: false },
    { path: 'lib/helpers.js', reachProd: 20, reachProdWeak: 20, reachTest: 0, totalProd: 38, chokepointCount: 0, byKind: { http_route: 20 }, approximate: true },
    { path: 'src/core/parser.js', reachProd: 2, reachProdWeak: 2, reachTest: 1, totalProd: 38, chokepointCount: 1, byKind: { cli_command: 2 }, approximate: false },
  ],
};

function file([p, loc, score, hasTest], i) {
  return {
    rank: i + 1, path: p, modulePath: p.split('/').slice(0, -1).join('/'), language: 'javascript', lines: loc, loc,
    functionCount: 3, complexitySum: 10, complexityMax: 5, churnCommits: 5, churnLines: 50, firstCommitAt: HEAD_AT - 9e6,
    lastCommitAt: HEAD_AT - 86_400, codeAgeDays: 1, fixCommits: 0, isTest: false, isGenerated: false, hasTest,
    metrics: { churn_x_complexity: score, churn: 5, complexity: 10, code_age: 1, bug_fixes: 0 },
  };
}

function bridge({ flow = FLOW } = {}) {
  window.insight = {
    hotspots: {
      summary: vi.fn(async () => ({
        commitSha: SHA, metric: 'churn_x_complexity', historyAvailable: true, headCommittedAt: HEAD_AT, fixKeywords: ['fix'],
        files: FILES.map(file),
      })),
      fileTimeline: vi.fn(async () => null),
    },
    flow: { list: vi.fn(async () => flow) },
  };
  return window.insight;
}

async function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('hotspots');
  const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return { wrapper, store };
}

const rankPaths = (w) => w.findAll('[data-test="hs-rank"]').map((r) => r.attributes('data-path'));
const flowCell = (w, p) => w.find(`[data-test="hs-rank"][data-path="${p}"] [data-test="hs-flow"]`);

afterEach(() => {
  delete window.insight;
});

describe('Hotspots → Flow reach column (FLOW-005)', () => {
  it('shows a Flow reach header with the glossary tooltip, and reach_prod / total with a bar per row', async () => {
    bridge();
    const { wrapper } = await mountView();
    const head = wrapper.find('[data-test="hs-flow-head"]');
    expect(head.exists()).toBe(true);
    expect(head.text()).toContain('Flow reach');
    expect(tipFor(wrapper, head)?.props('metric')).toBe('flow_reach');
    expect(flowCell(wrapper, 'src/services/ledger.js').text()).toContain('31 / 38');
    const bar = flowCell(wrapper, 'src/services/ledger.js').find('[data-test="hs-flow-bar"]');
    expect(bar.exists()).toBe(true);
    expect(bar.attributes('style')).toContain(`width: ${((31 / 38) * 100).toFixed(1)}%`);
    // A file no entry point reaches: 0 / M.
    expect(flowCell(wrapper, 'src/core/engine.js').text()).toContain('0 / 38');
    wrapper.unmount();
  });

  it('has a tooltip with the breakdown by kind and the weak-edge count', async () => {
    bridge();
    const { wrapper } = await mountView();
    const tip = tipFor(wrapper, flowCell(wrapper, 'src/services/ledger.js'));
    expect(tip?.props('metric')).toBe('flow_reach');
    expect(tip.props('note')).toContain('Reached by 31 of 38 entry points (29 HTTP routes, 2 mains)');
    expect(tip.props('note')).toContain('34 including name-only (weak) edges');
    wrapper.unmount();
  });

  it('marks chokepoints with the chokepoint glossary tooltip and untested files (has_test = 0)', async () => {
    bridge();
    const { wrapper } = await mountView();
    const mark = flowCell(wrapper, 'src/services/ledger.js').find('[data-test="hs-chokepoint"]');
    expect(mark.exists()).toBe(true);
    expect(mark.classes()).toContain('mdi-source-branch-sync');
    const markTip = tipFor(wrapper, mark);
    expect(markTip?.props('metric')).toBe('chokepoint');
    expect(markTip.props('note')).toBe('Chokepoint for 9 entry points');
    expect(flowCell(wrapper, 'lib/helpers.js').find('[data-test="hs-chokepoint"]').exists()).toBe(false);
    // has_test: false → untested; true or null (not analysed) → no mark.
    expect(flowCell(wrapper, 'src/services/ledger.js').find('[data-test="hs-untested"]').exists()).toBe(true);
    expect(flowCell(wrapper, 'src/core/engine.js').find('[data-test="hs-untested"]').exists()).toBe(false);
    expect(flowCell(wrapper, 'lib/helpers.js').find('[data-test="hs-untested"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('sorts by Flow reach from the header and back by the metric', async () => {
    bridge();
    const { wrapper, store } = await mountView();
    expect(rankPaths(wrapper)).toEqual(['src/core/engine.js', 'src/core/parser.js', 'src/services/ledger.js', 'lib/helpers.js']);
    await wrapper.find('[data-test="hs-flow-head"]').trigger('click');
    expect(store.state.hsSort).toBe('flow');
    expect(rankPaths(wrapper)).toEqual(['src/services/ledger.js', 'lib/helpers.js', 'src/core/parser.js', 'src/core/engine.js']);
    expect(wrapper.find('[data-test="hs-flow-head"]').attributes('aria-sort')).toBe('descending');
    await wrapper.find('[data-test="hs-metric-head"]').trigger('click');
    expect(store.state.hsSort).toBe('metric');
    expect(rankPaths(wrapper)[0]).toBe('src/core/engine.js');
    wrapper.unmount();
  });

  it('filters to chokepoints only', async () => {
    bridge();
    const { wrapper, store } = await mountView();
    const filter = wrapper.find('[data-test="hs-choke-filter"]');
    expect(filter.text()).toContain('Chokepoints only');
    await filter.trigger('click');
    expect(store.state.hsChoke).toBe(true);
    expect(rankPaths(wrapper)).toEqual(['src/core/parser.js', 'src/services/ledger.js']);
    await filter.trigger('click');
    expect(rankPaths(wrapper)).toHaveLength(4);
    wrapper.unmount();
  });

  it('keeps the sort and the filter as location state for Back / Forward', async () => {
    expect(LOCATION_KEYS.hotspots).toEqual(expect.arrayContaining(['hsSort', 'hsChoke']));
    bridge();
    const { wrapper, store } = await mountView();
    await wrapper.find('[data-test="hs-flow-head"]').trigger('click');
    await wrapper.find('[data-test="hs-choke-filter"]').trigger('click');
    store.go('overview');
    store.setState({ hsSort: 'metric', hsChoke: false });
    store.back();
    expect(store.scr).toBe('hotspots');
    expect(store.state.hsSort).toBe('flow');
    expect(store.state.hsChoke).toBe(true);
    wrapper.unmount();
  });

  it('shows no Flow reach column when flow reach is not available', async () => {
    bridge({ flow: null });
    const { wrapper } = await mountView();
    expect(wrapper.find('[data-test="hs-flow-head"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="hs-choke-filter"]').exists()).toBe(false);
    expect(rankPaths(wrapper)).toHaveLength(4);
    wrapper.unmount();
  });
});
