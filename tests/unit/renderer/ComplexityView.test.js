// @vitest-environment happy-dom
// Complexity screen on real data (FR-013, FR-014, FR-017): stat strip,
// distribution, long tail, modules and most-complex table from the
// complexity:summary IPC query; All/Critical/Warning filters; row selection
// and Open File at the function's lines; the 10/20 ↔ 15/30 thresholds toggle
// persisted through main's settings; "—" / "Not measured" for metrics the
// schema doesn't carry; and the empty state.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ComplexityView from '../../../src/renderer/views/ComplexityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { labelIds, tipFor, expectScreenTips } from './metricTipAssertions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'abc1234'.padEnd(40, '0');

// name, path, startLine, endLine, cyclomatic, cognitive, nesting, params
const FUNCTIONS = [
  [1, 'placeOrder', 'src/orders/checkout.js', 44, 212, 38, 61, 6, 3],
  [2, 'resolveTax', 'src/billing/tax.js', 18, 131, 25, 40, 4, 2],
  [3, 'split', 'src/billing/proration.js', 30, 118, 17, 22, 3, 5],
  [4, 'validate', 'src/api/validators.js', 10, 40, 12, 9, 2, 1],
  [5, 'tiny', 'src/api/util.js', 1, 3, 2, 1, 0, 0],
];

const sev = (cc, { warn, critical }) => (cc > critical ? 'critical' : cc > warn ? 'warning' : 'info');

function summary({ warn = 10, critical = 20 } = {}, fns = FUNCTIONS) {
  const th = { warn, critical };
  const topFunctions = fns.map(([symbolId, name, p, startLine, endLine, cyclomatic, cognitive, maxNesting, params]) => ({
    symbolId, name, qualifiedName: null, kind: 'function', path: p, startLine, endLine, lines: endLine - startLine + 1,
    cyclomatic, cognitive, maxNesting, params, band: 'x', severity: sev(cyclomatic, th),
  }));
  const over = topFunctions.filter((f) => f.cyclomatic > warn);
  const excessTotal = over.reduce((s, f) => s + f.cyclomatic - warn, 0);
  return {
    commitSha: SHA,
    thresholds: th,
    stats: {
      functions: fns.length, files: fns.length, medianCc: fns.length ? 17 : 0, p90Cc: fns.length ? 38 : 0,
      overWarn: over.length, overCritical: topFunctions.filter((f) => f.cyclomatic > critical).length,
    },
    histogram: [
      { label: '1–2', min: 1, max: 3, functions: fns.length ? 1 : 0 },
      { label: '3–5', min: 3, max: 6, functions: 0 },
      { label: '6–10', min: 6, max: 11, functions: 0 },
      { label: '11–15', min: 11, max: 16, functions: fns.length ? 1 : 0 },
      { label: '16–20', min: 16, max: 21, functions: fns.length ? 1 : 0 },
      { label: '21–30', min: 21, max: 31, functions: fns.length ? 1 : 0 },
      { label: '31+', min: 31, max: null, functions: fns.length ? 1 : 0 },
    ],
    longTail: {
      threshold: warn, functionsOver: over.length, excessTotal, topShare: over.length ? 1 : 0,
      top: over.map((f) => ({ symbolId: f.symbolId, name: f.name, qualifiedName: null, path: f.path, cyclomatic: f.cyclomatic, excess: f.cyclomatic - warn, share: (f.cyclomatic - warn) / excessTotal })),
      others: { functions: 0, excess: 0 },
    },
    modules: fns.length
      ? [
          { modulePath: 'src/orders', functions: 1, avgCc: 38, maxCc: 38, overWarn: 1, overCritical: 1 },
          { modulePath: 'src/billing', functions: 2, avgCc: 21, maxCc: 25, overWarn: 2, overCritical: critical < 25 ? 1 : 0 },
          { modulePath: 'src/api', functions: 2, avgCc: 7, maxCc: 12, overWarn: warn < 12 ? 1 : 0, overCritical: 0 },
        ]
      : [],
    topFunctions,
  };
}

function bridge({ stored = '10/20', fns = FUNCTIONS } = {}) {
  window.insight = {
    complexity: { summary: vi.fn(async (o) => summary(o, fns)) },
    settings: {
      thresholds: vi.fn(async () => stored),
      setThresholds: vi.fn(async (p) => p),
    },
  };
  return window.insight;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'complexity', ...state });
  const wrapper = mount(ComplexityView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store };
}

const rows = (w) => w.findAll('[data-cx-row]');
const rowNames = (w) => rows(w).map((r) => r.find('[data-col="fn"]').text());
const stat = (w, k) => w.find(`[data-stat="${k}"]`);

describe('ComplexityView', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('renders the stat strip, distribution, long tail, modules and table from the IPC query', async () => {
    const api = bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(api.complexity.summary).toHaveBeenCalledWith(expect.objectContaining({ warn: 10, critical: 20 }));

    expect(stat(wrapper, 'Functions').text()).toContain('5');
    expect(stat(wrapper, 'Median CC').text()).toContain('17');
    expect(stat(wrapper, 'P90 CC').text()).toContain('38');
    expect(stat(wrapper, 'Over 10').text()).toContain('4');
    expect(stat(wrapper, 'Over 20').text()).toContain('2');

    const bars = wrapper.findAll('[data-hist-bar]');
    expect(bars.map((b) => b.attributes('data-hist-bar'))).toEqual(['1–2', '3–5', '6–10', '11–15', '16–20', '21–30', '31+']);
    expect(bars[0].text()).toContain('1');

    const tail = wrapper.find('[data-long-tail]');
    expect(tail.text()).toContain('placeOrder');
    expect(tail.text()).toContain('100%');

    const mods = wrapper.findAll('[data-module]');
    expect(mods.map((m) => m.attributes('data-module'))).toEqual(['src/orders', 'src/billing', 'src/api']);
    expect(mods[0].text()).toContain('38.0');

    expect(rowNames(wrapper)).toEqual(['placeOrder()', 'resolveTax()', 'split()', 'validate()', 'tiny()']);
    expect(wrapper.text()).toContain('abc1234');
    wrapper.unmount();
  });

  it('has no Prototype banner and no sample data', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('.om-prototype-banner').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('resolveTaxRate'); // prototype sample function
    expect(wrapper.text()).not.toContain('a91f3c2'); // prototype sample sha
    wrapper.unmount();
  });

  it('table shows Function, File, Cyclomatic, Cog, Nest, Params and Severity per row', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const head = wrapper.find('[data-cx-head]').text();
    for (const h of ['Function', 'File', 'Cyclomatic', 'Cog', 'Nest', 'Params', 'Severity']) expect(head).toContain(h);
    const r = rows(wrapper)[2]; // split
    expect(r.find('[data-col="file"]').text()).toContain('proration.js');
    expect(r.find('[data-col="file"]').text()).toContain('30–118');
    expect(r.find('[data-col="cc"]').text()).toBe('17');
    expect(r.find('[data-col="cog"]').text()).toBe('22');
    expect(r.find('[data-col="nest"]').text()).toBe('3');
    expect(r.find('[data-col="params"]').text()).toBe('5');
    expect(r.find('[data-col="sev"]').text()).toBe('WARNING');
    expect(rows(wrapper)[0].find('[data-col="sev"]').text()).toBe('CRITICAL');
    expect(rows(wrapper)[4].find('[data-col="sev"]').text()).toBe('INFO');
    wrapper.unmount();
  });

  it('shows "—" with a "Not measured" tooltip for MI, Ret and Cov, and "—" for Δ without a previous snapshot', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    for (const col of ['ret', 'mi', 'cov']) {
      const cell = rows(wrapper)[0].find(`[data-col="${col}"]`);
      expect(cell.text(), col).toBe('—');
      expect(cell.attributes('title'), col).toBe('Not measured');
    }
    // Δ versus the previous snapshot (epic 14 FR-089): none here, so trends start later.
    const delta = rows(wrapper)[0].find('[data-col="delta"]');
    expect(delta.text()).toBe('—');
    expect(delta.attributes('title')).toMatch(/Trends start from the first analysed snapshot/);
    const head = wrapper.find('[data-cx-head]');
    for (const h of ['MI', 'Ret', 'Cov', 'Δ']) expect(head.text()).toContain(h);
    // Detail metrics the schema doesn't carry.
    const detail = wrapper.find('[data-cx-detail]');
    for (const k of ['Return points', 'Maintainability', 'Coverage', 'Halstead volume']) {
      const m = detail.find(`[data-metric="${k}"]`);
      expect(m.text(), k).toContain('—');
      expect(m.attributes('title'), k).toBe('Not measured');
    }
    wrapper.unmount();
  });

  it('filters the table by All, Critical and Warning; Rising is disabled without a previous snapshot', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const filter = (k) => wrapper.find(`[data-filter="${k}"]`);
    expect(filter('all').text()).toContain('5');
    expect(filter('critical').text()).toContain('2');
    expect(filter('warning').text()).toContain('2');

    await filter('critical').trigger('click');
    expect(store.state.cxF).toBe('critical');
    expect(rowNames(wrapper)).toEqual(['placeOrder()', 'resolveTax()']);

    await filter('warning').trigger('click');
    expect(rowNames(wrapper)).toEqual(['split()', 'validate()']);

    await filter('all').trigger('click');
    expect(rows(wrapper)).toHaveLength(5);

    const rising = filter('rising');
    expect(rising.exists()).toBe(true);
    expect(rising.attributes('disabled')).toBeDefined();
    expect(rising.attributes('title')).toMatch(/Trends start from the first analysed snapshot/);
    await rising.trigger('click');
    expect(store.state.cxF).toBe('all');
    expect(rows(wrapper)).toHaveLength(5);
    wrapper.unmount();
  });

  it('switching thresholds re-queries, re-colours and persists the choice', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-th="10/20"]').attributes('data-active')).toBe('true');
    expect(rows(wrapper)[2].find('[data-col="sev"]').text()).toBe('WARNING'); // split, cc 17

    await wrapper.find('[data-th="15/30"]').trigger('click');
    await flushPromises();
    expect(store.state.cxTh).toBe('15/30');
    expect(api.settings.setThresholds).toHaveBeenCalledWith('15/30');
    expect(api.complexity.summary).toHaveBeenLastCalledWith(expect.objectContaining({ warn: 15, critical: 30 }));
    expect(wrapper.find('[data-th="15/30"]').attributes('data-active')).toBe('true');
    expect(stat(wrapper, 'Over 15').exists()).toBe(true);
    expect(stat(wrapper, 'Over 30').text()).toContain('1');
    expect(stat(wrapper, 'Over 10').exists()).toBe(false);
    // placeOrder 38 stays critical; resolveTax 25 drops to warning; validate 12 to info.
    const sevs = rows(wrapper).map((r) => r.find('[data-col="sev"]').text());
    expect(sevs).toEqual(['CRITICAL', 'WARNING', 'WARNING', 'INFO', 'INFO']);

    await wrapper.find('[data-filter="critical"]').trigger('click');
    expect(rowNames(wrapper)).toEqual(['placeOrder()']);
    wrapper.unmount();
  });

  it('starts on the thresholds persisted in main (survives restart)', async () => {
    const api = bridge({ stored: '15/30' });
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(api.settings.thresholds).toHaveBeenCalled();
    expect(store.state.cxTh).toBe('15/30');
    expect(api.complexity.summary).toHaveBeenCalledTimes(1);
    expect(api.complexity.summary).toHaveBeenCalledWith(expect.objectContaining({ warn: 15, critical: 30 }));
    expect(wrapper.find('[data-th="15/30"]').attributes('data-active')).toBe('true');
    expect(api.settings.setThresholds).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('clicking a row shows that function in the detail; Open File opens Files at its lines', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const detail = () => wrapper.find('[data-cx-detail]');
    // First row is selected by default.
    expect(detail().text()).toContain('placeOrder()');
    expect(rows(wrapper)[0].attributes('data-selected')).toBe('true');

    await rows(wrapper)[2].trigger('click');
    expect(store.state.cxSel).toBe(3);
    expect(rows(wrapper)[2].attributes('data-selected')).toBe('true');
    expect(rows(wrapper)[0].attributes('data-selected')).toBe('false');
    expect(detail().text()).toContain('split()');
    expect(detail().text()).toContain('src/billing/proration.js');
    expect(detail().text()).toContain('30–118');
    expect(detail().find('[data-metric="Cyclomatic"]').text()).toContain('17');
    expect(detail().find('[data-metric="Cognitive"]').text()).toContain('22');
    expect(detail().find('[data-metric="Lines"]').text()).toContain('89');

    await detail().find('[data-open-file]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/billing/proration.js');
    expect(store.state.fhl).toMatchObject({ path: 'src/billing/proration.js', startLine: 30, endLine: 118 });
    wrapper.unmount();
  });

  it('keeps AI refactoring candidates empty', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const ai = wrapper.find('[data-ai-candidates]');
    expect(ai.exists()).toBe(true);
    expect(ai.findAll('[data-ai-candidate]')).toHaveLength(0);
    expect(ai.text()).not.toContain('placeOrder');
    wrapper.unmount();
  });

  it('renders an empty state when no functions were analysed', async () => {
    bridge({ fns: [] });
    const { wrapper } = mountView();
    await flushPromises();
    const empty = wrapper.find('[data-cx-empty]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toMatch(/No functions/i);
    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.find('[data-cx-detail]').exists()).toBe(false);
    // The thresholds toggle stays usable.
    expect(wrapper.find('[data-th="15/30"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('renders the empty state without a bridge or repository', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-cx-empty]').exists()).toBe(true);
    expect(rows(wrapper)).toHaveLength(0);
    wrapper.unmount();
  });
});

describe('insightData complexity seam', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('routes complexity and threshold settings through window.insight', async () => {
    const api = bridge({ stored: '15/30' });
    await expect(data.fetchComplexity({ warn: 15, critical: 30 })).resolves.toMatchObject({ commitSha: SHA });
    expect(api.complexity.summary).toHaveBeenCalledWith({ warn: 15, critical: 30 });
    await expect(data.loadThresholds()).resolves.toBe('15/30');
    await data.saveThresholds('10/20');
    expect(api.settings.setThresholds).toHaveBeenCalledWith('10/20');
  });

  it('degrades safely without the bridge', async () => {
    await expect(data.fetchComplexity()).resolves.toBeNull();
    await expect(data.loadThresholds()).resolves.toBeNull();
    await expect(data.saveThresholds('15/30')).resolves.toBeNull();
  });

  it('no longer ships the Complexity mock file or its exports', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/complexity.js'))).toBe(false);
    for (const k of ['COMPLEXITY_BUCKETS', 'COMPLEXITY_OVER', 'COMPLEXITY_EXCESS_TOTAL', 'COMPLEXITY_TAIL_OTHERS', 'COMPLEXITY_STATS', 'COMPLEXITY_TREND']) {
      expect(data[k], k).toBeUndefined();
    }
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
    for (const f of walk(path.join(ROOT, 'src'))) {
      expect(fs.readFileSync(f, 'utf8'), f).not.toMatch(/mock\/screens\/complexity/);
    }
  });
});

// HELP-004 (FR-148): every metric label, column header and detail metric on
// Complexity carries a MetricTip with its glossary id. Metrics the schema
// doesn't carry (Avg MI, Ret, MI, Cov, Halstead …) have no glossary entry and
// keep their "Not measured" title: they are the nulls below. A new metric
// without a MetricTip shows up as an unexpected null and fails.
describe('ComplexityView metric tooltips (HELP-004)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('labels the stat strip, distribution and module averages', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-stat]'))
      .toEqual(['function_count', 'median_cc', 'p90_cc', 'functions_over_threshold', 'functions_over_threshold', null]);
    expect(stat(wrapper, 'Avg MI').attributes('title')).toBe('Not measured');
    expect(labelIds(wrapper, '[data-module]')).toEqual(['module_avg_cc', 'module_avg_cc', 'module_avg_cc']);
    // The module average carries its value, so the tooltip names its band.
    const orders = tipFor(wrapper, wrapper.find('[data-module="src/orders"]'));
    expect(Number(orders.props('value'))).toBe(38);
    expect(orders.find('.om-metric-tip__band').text()).toContain('Critical');
    expect(labelIds(wrapper, '[data-cx-panel-title]')).toEqual(['cyclomatic_complexity', 'module_avg_cc', 'functions_over_threshold']);
    wrapper.unmount();
  });

  it('labels every measured column header of Most Complex Functions', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-cx-head] > *')).toEqual([
      null, null, 'cyclomatic_complexity', 'cognitive_complexity', 'max_nesting', 'param_count',
      null, null, 'trend_delta', null, 'cyclomatic_complexity', null,
    ]);
    for (const s of wrapper.findAll('[data-cx-head] > *')) {
      if (tipFor(wrapper, s)) expect(s.attributes('title'), s.text()).toBeUndefined();
    }
    wrapper.unmount();
  });

  it('labels the selected function\'s measured metrics with their current values', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-cx-detail] [data-metric]')).toEqual([
      'cyclomatic_complexity', 'cognitive_complexity', 'max_nesting', 'param_count', null, 'function_length',
      null, null, null, null, null, null,
    ]);
    const cc = tipFor(wrapper, wrapper.find('[data-cx-detail] [data-metric="Cyclomatic"]'));
    expect(Number(cc.props('value'))).toBe(38);
    expect(cc.find('.om-metric-tip__band').text()).toContain('Critical');
    const nest = tipFor(wrapper, wrapper.find('[data-cx-detail] [data-metric="Max nesting"]'));
    expect(nest.find('.om-metric-tip__band').text()).toContain('Deep');
    wrapper.unmount();
  });

  it('shows exactly the Complexity glossary metrics, each listed for the complexity screen', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expectScreenTips(wrapper, 'complexity', [
      'function_count', 'median_cc', 'p90_cc', 'functions_over_threshold', 'cyclomatic_complexity', 'cognitive_complexity',
      'max_nesting', 'param_count', 'trend_delta', 'module_avg_cc', 'function_length',
    ]);
    wrapper.unmount();
  });
});
