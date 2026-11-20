// @vitest-environment happy-dom
// FNCPX-007 (FR-015, FR-017): Size & Inventory's parser-derived cards come
// from the inventory:symbols IPC query: comment and blank lines, symbol
// counts, Largest Functions (click opens Files at the function's lines) and
// per-language units derived from raw_symbol kinds. Units that need data the
// schema doesn't carry show an em dash with a "Not measured" tooltip.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { fetchInventorySymbols } from '../../../src/renderer/data/insightData.js';
import { labelIds, tips, expectScreenTips } from './metricTipAssertions.js';

const INVENTORY = {
  commitSha: 'a'.repeat(40),
  totals: { files: 12, sourceFiles: 10, binaryFiles: 0, generatedFiles: 0, lines: 2113, sourceLines: 2110, bytes: 60000 },
  languages: [
    { language: 'javascript', files: 6, lines: 1920, bytes: 50000, share: 0.91 },
    { language: 'sql', files: 1, lines: 150, bytes: 3000, share: 0.07 },
    { language: 'python', files: 3, lines: 43, bytes: 900, share: 0.02 },
  ],
  sizeDistribution: null,
  largestFiles: [],
  folders: [],
};

const SYMBOLS = {
  commitSha: 'a'.repeat(40),
  lines: { total: 2113, code: 1500, comment: 377, blank: 236 },
  linesByLanguage: [
    { language: 'javascript', files: 6, total: 1920, code: 1400, comment: 320, blank: 200 },
    { language: 'sql', files: 1, total: 150, code: 80, comment: 50, blank: 20 },
    { language: 'python', files: 3, total: 43, code: 20, comment: 7, blank: 16 },
  ],
  symbols: { functions: 41, classes: 7, methods: 23, types: 9, kinds: { function: 41, class: 7, method: 23, interface: 4, type: 3, enum: 2 } },
  largestFunctions: [
    { symbolId: 1, name: 'buildReport', qualifiedName: 'buildReport', kind: 'function', path: 'src/report/build.js', startLine: 12, endLine: 190, lines: 179, cyclomatic: 22 },
    { symbolId: 2, name: 'parseRow', qualifiedName: 'Parser.parseRow', kind: 'method', path: 'src/io/parser.js', startLine: 40, endLine: 120, lines: 81, cyclomatic: 9 },
  ],
  languageUnits: [
    { language: 'javascript', symbols: 60, exports: 17, kinds: { function: 30, class: 5, method: 20, interface: 4, type: 3, enum: 2 } },
    { language: 'sql', symbols: 6, exports: 6, kinds: { table: 3, view: 2, function: 1 } },
    { language: 'python', symbols: 8, exports: 2, kinds: { function: 4, class: 2, method: 2 } },
  ],
};

function install(summary = INVENTORY, symbols = SYMBOLS) {
  window.insight = { inventory: { summary: async () => summary, symbols: async () => symbols } };
}

function mountView() {
  const pinia = createPinia();
  const wrapper = mount(InventoryView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store: useInsightStore(pinia) };
}

/** The value cell under a stat-strip / unit label. */
function cellAfter(wrapper, label, root = wrapper) {
  const lbl = root.findAll('span').find((s) => s.text() === label);
  expect(lbl, `label ${label}`).toBeTruthy();
  // HELP-004: labels sit in a MetricTip; the value follows the tooltip root.
  return (lbl.element.closest('.om-tooltip-root') ?? lbl.element).nextElementSibling;
}

/** The value cell of a Language Units entry (labels repeat the stat strip's). */
const unitCell = (wrapper, label) => cellAfter(wrapper, label, wrapper.find('[data-test="units"]'));

async function pickTab(wrapper, label) {
  const tab = wrapper.findAll('button').find((b) => b.text() === label);
  expect(tab, `tab ${label}`).toBeTruthy();
  await tab.trigger('click');
}

describe('InventoryView.vue — symbol, line and language-unit cards (FNCPX-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('fetchInventorySymbols reads the inventory:symbols bridge and tolerates a missing bridge', async () => {
    expect(await fetchInventorySymbols()).toBeNull();
    let got;
    window.insight = { inventory: { symbols: async (o) => ((got = o), SYMBOLS) } };
    expect(await fetchInventorySymbols({ largestLimit: 6 })).toBe(SYMBOLS);
    expect(got).toEqual({ largestLimit: 6 });
  });

  it('shows real comment and blank lines, Functions, Classes, Methods and Types (FR-015)', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    expect(cellAfter(wrapper, 'Comment lines').textContent).toBe('377');
    expect(cellAfter(wrapper, 'Blank lines').textContent).toBe('236');
    expect(cellAfter(wrapper, 'Functions').textContent).toBe('41');
    expect(cellAfter(wrapper, 'Classes').textContent).toBe('7');
    expect(cellAfter(wrapper, 'Methods').textContent).toBe('23');
    expect(cellAfter(wrapper, 'Types').textContent).toBe('9');
    wrapper.unmount();
  });

  it('fills the per-language comment share from the line split', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    // javascript: 320 / 1920 = 16.7% → 17%; sql: 50 / 150 = 33%
    const html = wrapper.html();
    expect(html).toMatch(/JavaScript[\s\S]*?>17%</);
    expect(html).toMatch(/SQL[\s\S]*?>33%</);
    wrapper.unmount();
  });

  it('lists the real largest functions and opens Files at the function lines on click (FR-017)', async () => {
    install();
    const { wrapper, store } = mountView();
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain('buildReport');
    expect(text).toContain('Parser.parseRow');
    expect(text).toContain('179');
    const row = wrapper
      .findAll('div')
      .find((d) => /cursor:\s*pointer/.test(d.attributes('style') || '') && d.text().includes('Parser.parseRow'));
    expect(row).toBeTruthy();
    await row.trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/io/parser.js');
    expect(store.state.fhl).toMatchObject({ path: 'src/io/parser.js', startLine: 40, endLine: 120 });
    wrapper.unmount();
  });

  it('fills TypeScript / JavaScript units from symbol kinds and marks the rest Not measured', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    await pickTab(wrapper, 'TypeScript');
    expect(unitCell(wrapper, 'Exports').textContent).toBe('17');
    expect(unitCell(wrapper, 'Interfaces').textContent).toBe('4');
    expect(unitCell(wrapper, 'Type aliases').textContent).toBe('3');
    expect(unitCell(wrapper, 'Enums').textContent).toBe('2');
    expect(unitCell(wrapper, 'Classes').textContent).toBe('5');
    for (const u of ['Hooks / composables', 'React / Vue components', 'Async functions']) {
      const cell = unitCell(wrapper, u);
      expect(cell.textContent).toBe('—');
      expect(cell.getAttribute('title')).toBe('Not measured');
    }
    wrapper.unmount();
  });

  it('fills SQL tables, views and stored functions; migrations and indexes are Not measured', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    await pickTab(wrapper, 'SQL');
    expect(unitCell(wrapper, 'Tables').textContent).toBe('3');
    expect(unitCell(wrapper, 'Views').textContent).toBe('2');
    expect(unitCell(wrapper, 'Stored functions').textContent).toBe('1');
    for (const u of ['Migrations', 'Indexes']) {
      const cell = unitCell(wrapper, u);
      expect(cell.textContent).toBe('—');
      expect(cell.getAttribute('title')).toBe('Not measured');
    }
    wrapper.unmount();
  });

  it('marks decorators, goroutine launches and unsafe blocks Not measured', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    await pickTab(wrapper, 'Python');
    expect(unitCell(wrapper, 'Classes').textContent).toBe('2');
    expect(unitCell(wrapper, 'Functions').textContent).toBe('4');
    expect(unitCell(wrapper, 'Decorators').getAttribute('title')).toBe('Not measured');
    await pickTab(wrapper, 'Go');
    expect(unitCell(wrapper, 'Goroutine launches').textContent).toBe('—');
    expect(unitCell(wrapper, 'Goroutine launches').getAttribute('title')).toBe('Not measured');
    await pickTab(wrapper, 'Rust');
    expect(unitCell(wrapper, 'Unsafe blocks').getAttribute('title')).toBe('Not measured');
    wrapper.unmount();
  });

  it('says a language tab is not detected when the repo has none of it', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    await pickTab(wrapper, 'Rust');
    expect(wrapper.text()).toContain('Not detected in this repository');
    expect(unitCell(wrapper, 'Traits').textContent).toBe('—');
    wrapper.unmount();
  });

  it('leaves no "Not analysed yet" cells once the symbol data is there', async () => {
    install();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.text()).not.toContain('Not analysed yet');
    wrapper.unmount();
  });

  it('shows dashes, not sample data, before Transform has run', async () => {
    install(INVENTORY, { ...SYMBOLS, lines: { total: 2113, code: null, comment: null, blank: null }, linesByLanguage: [], largestFunctions: [], languageUnits: [], symbols: { functions: 0, classes: 0, methods: 0, types: 0, kinds: {} } });
    const { wrapper } = mountView();
    await flushPromises();
    expect(cellAfter(wrapper, 'Comment lines').textContent).toBe('—');
    expect(cellAfter(wrapper, 'Blank lines').textContent).toBe('—');
    expect(wrapper.text()).not.toContain('buildReport');
    expect(wrapper.text()).not.toContain('Not analysed yet');
    wrapper.unmount();
  });
});

// HELP-004 (FR-148): every metric label and column header on Size & Inventory
// carries a MetricTip with its glossary id. A new stat cell, column or unit
// without one shows up as null below and fails.
describe('InventoryView metric tooltips (HELP-004)', () => {
  const FULL = {
    ...INVENTORY,
    sizeDistribution: {
      files: 10, lines: 2110, median: 80, p90: 500, max: 900, mean: 211,
      histogram: [{ label: '<50', min: 0, max: 50, files: 4, lines: 100 }, { label: '800+', min: 800, max: null, files: 1, lines: 900 }],
      concentration: { topFiles: 1, topShare: 0.43, filesForHalf: 2 },
    },
    largestFiles: [{ path: 'tests/app.test.js', language: 'javascript', lines: 900, bytes: 9000 }],
    folders: [{ folder: 'tests', files: 1, lines: 900, bytes: 9000 }],
  };

  afterEach(() => {
    delete window.insight;
  });

  it('labels the count strip, language columns, legend, units and size stats', async () => {
    install(FULL);
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="inv-count"]')).toEqual([
      'file_count', 'total_lines', 'comment_lines', 'blank_lines', 'symbol_counts', 'symbol_counts', 'symbol_counts', 'symbol_counts',
    ]);
    expect(labelIds(wrapper, '[data-test="inv-lang-head"] > *')).toEqual([null, null, 'file_count', 'total_lines', 'comment_share']);
    expect(labelIds(wrapper, '[data-test="inv-legend"] > *')).toEqual(['lines_of_code', 'comment_lines', 'blank_lines']);
    expect(labelIds(wrapper, '[data-test="units"] > *').every((id) => id === 'symbol_counts')).toBe(true);
    expect(labelIds(wrapper, '[data-test="inv-dist-stat"]'))
      .toEqual(['file_size_distribution', 'file_size_distribution', 'file_size_distribution', 'function_length']);
    const files = tips(wrapper).find((c) => c.props('metric') === 'file_count');
    expect(files.props('value')).toBe(12);
    wrapper.unmount();
  });

  it('labels the panel headers that name a metric', async () => {
    install(FULL);
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="inv-panel-title"]')).toEqual([
      'total_lines', 'symbol_counts', 'file_size_distribution', 'size_concentration', 'total_lines', 'function_length', 'total_lines',
    ]);
    wrapper.unmount();
  });

  it('shows exactly the Size & Inventory glossary metrics, each listed for the inventory screen', async () => {
    install(FULL);
    const { wrapper } = mountView();
    await flushPromises();
    expectScreenTips(wrapper, 'inventory', [
      'file_count', 'total_lines', 'comment_lines', 'blank_lines', 'symbol_counts', 'comment_share', 'lines_of_code',
      'file_size_distribution', 'size_concentration', 'function_length',
    ]);
    wrapper.unmount();
  });
});
