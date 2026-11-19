// @vitest-environment happy-dom
// Complexity Δ per function and the Rising filter versus the previous snapshot
// (epic 14 FR-089, TREND-006), from the trends:complexity IPC query.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ComplexityView from '../../../src/renderer/views/ComplexityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'abc1234'.padEnd(40, '0');
const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 60, analysedAt: OCT10, healthScore: 69 };

// symbolId, name, path, startLine, endLine, cyclomatic
const FUNCTIONS = [
  [1, 'placeOrder', 'src/orders/checkout.js', 44, 212, 38],
  [2, 'resolveTax', 'src/billing/tax.js', 18, 131, 25],
  [3, 'split', 'src/billing/proration.js', 30, 118, 17],
  [4, 'validate', 'src/api/validators.js', 10, 40, 12],
];

// symbolId → [previousCyclomatic | null (new)]
const PREVIOUS = { 1: 30, 2: 27, 3: 17, 4: null };
// A rising function outside the most-complex table.
const OUTSIDE = { symbolId: 9, path: 'src/api/small.js', name: 'grow', qualifiedName: null, kind: 'function', startLine: 5, cyclomatic: 6, cognitive: 4, previousCyclomatic: 3, previousCognitive: 2 };

function summary() {
  const topFunctions = FUNCTIONS.map(([symbolId, name, p, startLine, endLine, cyclomatic]) => ({
    symbolId, name, qualifiedName: null, kind: 'function', path: p, startLine, endLine, lines: endLine - startLine + 1,
    cyclomatic, cognitive: cyclomatic + 3, maxNesting: 2, params: 1,
  }));
  return {
    commitSha: SHA,
    thresholds: { warn: 10, critical: 20 },
    stats: { functions: 5, files: 5, medianCc: 17, p90Cc: 38, overWarn: 4, overCritical: 2 },
    histogram: [{ label: '1–2', min: 1, max: 3, functions: 1 }],
    longTail: { threshold: 10, functionsOver: 0, excessTotal: 0, topShare: 0, top: [], others: { functions: 0, excess: 0 } },
    modules: [],
    topFunctions,
  };
}

function deltas({ risingOnly = false } = {}) {
  const rows = [
    ...FUNCTIONS.map(([symbolId, name, p, startLine, , cyclomatic]) => {
      const prev = PREVIOUS[symbolId];
      const delta = prev === null ? null : cyclomatic - prev;
      return {
        symbolId, path: p, name, qualifiedName: null, kind: 'function', startLine, cyclomatic, cognitive: cyclomatic + 3,
        previousCyclomatic: prev, previousCognitive: prev, delta, cognitiveDelta: delta, isNew: prev === null, rising: delta !== null && delta > 0,
      };
    }),
    { ...OUTSIDE, delta: 3, cognitiveDelta: 2, isNew: false, rising: true },
  ];
  const rising = rows.filter((r) => r.rising);
  return { commitSha: SHA, hasTrend: true, previous: PREV, total: rows.length, rising: rising.length, functions: risingOnly ? rising : rows };
}

function bridge({ trend = true } = {}) {
  window.insight = {
    complexity: { summary: vi.fn(async () => summary()) },
    settings: { thresholds: vi.fn(async () => '10/20'), setThresholds: vi.fn(async (p) => p) },
    trends: {
      complexity: vi.fn(async (o) =>
        trend ? deltas(o) : { commitSha: SHA, hasTrend: false, previous: null, total: 0, rising: 0, functions: [] },
      ),
    },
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

const rows = (w) => w.findAll('[data-cx-row]');
const names = (w) => rows(w).map((r) => r.find('[data-col="fn"]').text());
const deltaOf = (w, name) => rows(w).find((r) => r.find('[data-col="fn"]').text() === name).find('[data-col="delta"]');

describe('ComplexityView Δ and Rising (TREND-006)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows the cyclomatic delta per function versus the previous snapshot', async () => {
    const api = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(api.trends.complexity).toHaveBeenCalled();
    expect(deltaOf(wrapper, 'placeOrder()').text()).toBe('+8');
    expect(deltaOf(wrapper, 'placeOrder()').attributes('style')).toContain('var(--om-danger)');
    expect(deltaOf(wrapper, 'placeOrder()').attributes('title')).toBe('Cyclomatic 30 → 38 since 10 Oct');
    expect(deltaOf(wrapper, 'resolveTax()').text()).toBe('−2');
    expect(deltaOf(wrapper, 'resolveTax()').attributes('style')).toContain('var(--om-success)');
    expect(deltaOf(wrapper, 'split()').text()).toBe('0');
    expect(deltaOf(wrapper, 'validate()').text()).toBe('new');
    expect(wrapper.find('[data-cx-head]').text()).toContain('Δ');
    wrapper.unmount();
  });

  it('enables the Rising filter with the rising count and filters to functions whose complexity rose', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const rising = wrapper.find('[data-filter="rising"]');
    expect(rising.attributes('disabled')).toBeUndefined();
    expect(rising.text()).toContain('2');
    await rising.trigger('click');
    expect(store.state.cxF).toBe('rising');
    // Only functions whose complexity rose, largest rise first, including one outside the most-complex table.
    expect(names(wrapper)).toEqual(['placeOrder()', 'grow()']);
    expect(deltaOf(wrapper, 'grow()').text()).toBe('+3');
    await wrapper.find('[data-filter="all"]').trigger('click');
    expect(rows(wrapper)).toHaveLength(4);
    wrapper.unmount();
  });

  it('keeps Rising disabled with the first-snapshot note when there is no previous snapshot', async () => {
    bridge({ trend: false });
    const { wrapper, store } = mountView();
    await flushPromises();
    const rising = wrapper.find('[data-filter="rising"]');
    expect(rising.attributes('disabled')).toBeDefined();
    expect(rising.attributes('title')).toMatch(/Trends start from the first analysed snapshot/);
    await rising.trigger('click');
    expect(store.state.cxF).toBeUndefined();
    expect(deltaOf(wrapper, 'placeOrder()').text()).toBe('—');
    wrapper.unmount();
  });
});
