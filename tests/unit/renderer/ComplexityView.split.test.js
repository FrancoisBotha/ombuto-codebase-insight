// @vitest-environment happy-dom
// CXPERF-002 (epic 54 FR-263): the Complexity view model is split so selecting a
// row or changing the filter pill does not rebuild the panels that depend only
// on the query result (stat strip, histogram, long tail, module list), and the
// delta lookup / row shaping happens once per query result.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';

const trend = vi.hoisted(() => ({ deltaCell: null }));
vi.mock('../../../src/renderer/lib/trendModel.js', async (importOriginal) => {
  const mod = await importOriginal();
  trend.deltaCell = vi.fn(mod.complexityDeltaCell);
  return { ...mod, complexityDeltaCell: trend.deltaCell };
});

import ComplexityView from '../../../src/renderer/views/ComplexityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'abc1234'.padEnd(40, '0');
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: 1760097540, analysedAt: 1760097600, healthScore: 69 };

// symbolId, name, path, startLine, endLine, cyclomatic, previous cyclomatic
const FUNCTIONS = [
  [1, 'placeOrder', 'src/orders/checkout.js', 44, 212, 38, 30],
  [2, 'resolveTax', 'src/billing/tax.js', 18, 131, 25, 27],
  [3, 'split', 'src/billing/proration.js', 30, 118, 17, 17],
  [4, 'validate', 'src/api/validators.js', 10, 40, 12, null],
];

function summary() {
  return {
    commitSha: SHA,
    thresholds: { warn: 10, critical: 20 },
    stats: { functions: 4, files: 4, medianCc: 21, p90Cc: 38, overWarn: 4, overCritical: 2 },
    histogram: [
      { label: '1–10', min: 1, max: 11, functions: 0 },
      { label: '11–20', min: 11, max: 21, functions: 2 },
      { label: '21+', min: 21, max: null, functions: 2 },
    ],
    longTail: {
      threshold: 10, functionsOver: 4, excessTotal: 52, topShare: 0.81,
      top: [{ symbolId: 1, name: 'placeOrder', path: 'src/orders/checkout.js', excess: 28, share: 0.54 }, { symbolId: 2, name: 'resolveTax', path: 'src/billing/tax.js', excess: 15, share: 0.27 }],
      others: { functions: 2, excess: 9 },
    },
    modules: [
      { modulePath: 'src/orders', functions: 1, avgCc: 38, maxCc: 38, overCritical: 1 },
      { modulePath: 'src/billing', functions: 2, avgCc: 21, maxCc: 25, overCritical: 1 },
    ],
    topFunctions: FUNCTIONS.map(([symbolId, name, p, startLine, endLine, cyclomatic]) => ({
      symbolId, name, qualifiedName: null, kind: 'function', path: p, startLine, endLine, lines: endLine - startLine + 1,
      cyclomatic, cognitive: cyclomatic + 3, maxNesting: 2, params: 1,
    })),
  };
}

function deltas() {
  const rows = FUNCTIONS.map(([symbolId, name, p, startLine, , cyclomatic, prev]) => {
    const delta = prev === null ? null : cyclomatic - prev;
    return {
      symbolId, path: p, name, qualifiedName: null, kind: 'function', startLine, cyclomatic, cognitive: cyclomatic + 3,
      previousCyclomatic: prev, previousCognitive: prev, delta, cognitiveDelta: delta, isNew: prev === null, rising: delta !== null && delta > 0,
    };
  });
  rows.push({
    symbolId: 9, path: 'src/api/small.js', name: 'grow', qualifiedName: null, kind: 'function', startLine: 5, cyclomatic: 6, cognitive: 4,
    previousCyclomatic: 3, previousCognitive: 2, delta: 3, cognitiveDelta: 2, isNew: false, rising: true,
  });
  const rising = rows.filter((r) => r.rising);
  return { commitSha: SHA, hasTrend: true, previous: PREV, total: rows.length, rising: rising.length, functions: rows };
}

function bridge() {
  window.insight = {
    complexity: { summary: vi.fn(async () => summary()) },
    settings: { thresholds: vi.fn(async () => '10/20'), setThresholds: vi.fn(async (p) => p) },
    trends: { complexity: vi.fn(async () => deltas()) },
  };
  return window.insight;
}

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'complexity' });
  const wrapper = mount(ComplexityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const panels = (w) => {
  const { stats, hist, tail, mods } = w.vm.cx;
  return { stats, hist, tail, mods };
};
const rows = (w) => w.findAll('[data-cx-row]');
const names = (w) => rows(w).map((r) => r.find('[data-col="fn"]').text());

function expectSamePanels(before, after) {
  expect(after.stats).toBe(before.stats);
  expect(after.hist).toBe(before.hist);
  expect(after.tail).toBe(before.tail);
  expect(after.mods).toBe(before.mods);
}

describe('ComplexityView view-model split (CXPERF-002)', () => {
  afterEach(() => {
    delete window.insight;
    trend.deltaCell.mockClear();
  });

  it('does not rebuild the stat strip, histogram, long tail or module list when a row is selected', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const before = panels(wrapper);
    expect(before.stats).toHaveLength(6);
    await rows(wrapper)[2].trigger('click');
    expect(store.state.cxSel).toBe(3);
    expect(wrapper.find('[data-cx-detail]').text()).toContain('split()');
    expectSamePanels(before, panels(wrapper));
    wrapper.unmount();
  });

  it('does not rebuild the four panels when the filter pill changes, including Rising', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const before = panels(wrapper);
    await wrapper.find('[data-filter="critical"]').trigger('click');
    expect(store.state.cxF).toBe('critical');
    expect(names(wrapper)).toEqual(['placeOrder()', 'resolveTax()']);
    expectSamePanels(before, panels(wrapper));
    await wrapper.find('[data-filter="rising"]').trigger('click');
    expect(store.state.cxF).toBe('rising');
    expect(names(wrapper)).toEqual(['placeOrder()', 'grow()']);
    expectSamePanels(before, panels(wrapper));
    await wrapper.find('[data-filter="all"]').trigger('click');
    expect(rows(wrapper)).toHaveLength(4);
    expectSamePanels(before, panels(wrapper));
    wrapper.unmount();
  });

  it('shapes rows from the delta lookup once per query result, not on selection or filter changes', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const shaped = trend.deltaCell.mock.calls.length;
    // 4 table functions + 1 rising function outside the table.
    expect(shaped).toBe(5);
    await rows(wrapper)[1].trigger('click');
    await wrapper.find('[data-filter="rising"]').trigger('click');
    await rows(wrapper)[1].trigger('click');
    await wrapper.find('[data-filter="warning"]').trigger('click');
    await wrapper.find('[data-filter="all"]').trigger('click');
    expect(trend.deltaCell.mock.calls.length).toBe(shaped);
    wrapper.unmount();
  });

  it('rebuilds the panels when the thresholds toggle re-queries the main process', async () => {
    const api = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const before = panels(wrapper);
    expect(api.complexity.summary).toHaveBeenCalledTimes(1);
    await wrapper.find('[data-th="15/30"]').trigger('click');
    await flushPromises();
    expect(api.complexity.summary).toHaveBeenCalledTimes(2);
    expect(api.complexity.summary.mock.calls[1][0]).toMatchObject({ warn: 15, critical: 30 });
    expect(panels(wrapper).stats).not.toBe(before.stats);
    expect(wrapper.find('[data-stat="Over 15"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
