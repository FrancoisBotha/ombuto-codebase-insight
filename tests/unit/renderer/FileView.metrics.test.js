// @vitest-environment happy-dom
// Files on function metrics (FR-016, FR-017): the Metrics tab's tiles and
// function table from files:metrics, "—" / "Not measured" for metrics the
// schema doesn't carry, the heat gutter fed from the file's functions, and the
// shared openFileAt(path, startLine, endLine) navigation that scrolls to and
// highlights a function's lines.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { fetchFileMetrics } from '../../../src/renderer/data/insightData.js';
import { cyclomaticHeat } from '../../../src/renderer/lib/complexityHeat.js';
import { labelIds, tipOf, expectScreenTips } from './screenMetricTips.js';

const CODE = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

const file = (path, extra = {}) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 30, bytes: 300, isBinary: false, isGenerated: false, ...extra,
});

const TREE = { commitSha: 'a'.repeat(40), fileCount: 2, children: [file('src/app.js'), file('src/other.js')] };

const CONTENT = {
  'src/app.js': { ...file('src/app.js'), content: CODE },
  'src/other.js': { ...file('src/other.js'), content: CODE },
};

const fn = (symbolId, name, startLine, endLine, cyclomatic, cognitive, extra = {}) => ({
  symbolId, name, qualifiedName: null, kind: 'function', startLine, endLine, lines: endLine - startLine + 1,
  cyclomatic, cognitive, maxNesting: 1, params: 1, band: 'low', severity: 'info', ...extra,
});

const METRICS = {
  'src/app.js': {
    commitSha: 'a'.repeat(40), path: 'src/app.js',
    file: { language: 'javascript', modulePath: 'src', lines: 30, loc: 24, functionCount: 3, complexitySum: 29, complexityMax: 22, complexityAvg: 29 / 3, isTest: false },
    functions: [
      fn(1, 'buildThing', 3, 9, 22, 31, { severity: 'critical', band: 'very_high' }),
      fn(2, 'helper', 12, 14, 4, 2),
      fn(3, 'tail', 20, 27, 3, 1),
    ],
  },
  // Tracked, but the Transform stage has not run for it yet.
  'src/other.js': { commitSha: 'a'.repeat(40), path: 'src/other.js', file: null, functions: [] },
};

// Records what FileView hands to the code pane, so the gutter and the
// highlight can be asserted without CodeMirror.
const CodeViewStub = {
  props: ['code', 'language', 'start', 'variant', 'heat', 'hlA', 'hlB', 'hlKey'],
  template: '<pre class="code-stub" :data-hl-a="hlA" :data-hl-b="hlB" :data-hl-key="hlKey" :data-has-heat="typeof heat === \'function\'">{{ code }}</pre>',
};

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } },
  });
  return { wrapper, store };
}

function bridge(metrics = METRICS) {
  const calls = [];
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => CONTENT[p] ?? null,
      search: async () => [],
      metrics: async (p) => { calls.push('metrics:' + p); return metrics[p] ?? null; },
    },
  };
  return calls;
}

const rowFor = (wrapper, name) => wrapper.findAll('[data-fn-row]').find((r) => r.text().includes(name));

describe('insightData.fetchFileMetrics', () => {
  afterEach(() => { delete window.insight; });

  it('routes through window.insight.files.metrics and degrades to null without the bridge', async () => {
    await expect(fetchFileMetrics('src/app.js')).resolves.toBeNull();
    const calls = bridge();
    await expect(fetchFileMetrics('src/app.js')).resolves.toEqual(METRICS['src/app.js']);
    expect(calls).toEqual(['metrics:src/app.js']);
    await expect(fetchFileMetrics('nope.js')).resolves.toBeNull();
  });
});

describe('insightStore.openFileAt', () => {
  it('opens Files on the path with the function lines to highlight', () => {
    const store = useInsightStore(createPinia());
    store.openFileAt('src/app.js', 3, 9);
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/app.js');
    expect(store.state.ftab).toBe('metrics');
    expect(store.state.pal).toBe(false);
    expect(store.state.fhl).toMatchObject({ path: 'src/app.js', startLine: 3, endLine: 9 });
  });

  it('defaults the end line to the start line and normalises bad input', () => {
    const store = useInsightStore(createPinia());
    store.openFileAt('src/app.js', 12);
    expect(store.state.fhl).toMatchObject({ path: 'src/app.js', startLine: 12, endLine: 12 });
    store.openFileAt('src/app.js', 9, 3);
    expect(store.state.fhl).toMatchObject({ startLine: 9, endLine: 9 });
    store.openFileAt('src/app.js');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/app.js');
    expect(store.state.fhl).toBeNull();
  });

  it('gives each call a new key so re-opening the same lines scrolls again', () => {
    const store = useInsightStore(createPinia());
    store.openFileAt('src/app.js', 3, 9);
    const first = store.state.fhl.key;
    store.openFileAt('src/app.js', 3, 9);
    expect(store.state.fhl.key).not.toBe(first);
  });
});

describe('FileView.vue Metrics tab', () => {
  afterEach(() => { delete window.insight; });

  it('shows the tiles and the function table from files:metrics', async () => {
    const calls = bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'metrics' });
    await flushPromises();
    expect(calls).toContain('metrics:src/app.js');
    const text = wrapper.text();
    expect(text).not.toContain('Not analysed yet');
    const html = wrapper.html();
    expect(html).toMatch(/LOC[\s\S]*?>24</);
    expect(html).toMatch(/Functions[\s\S]*?>3</);
    expect(html).toMatch(/Complexity[\s\S]*?>29</);
    expect(html).toMatch(/Max[\s\S]*?>22</);
    const rows = wrapper.findAll('[data-fn-row]');
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain('buildThing');
    expect(rows[0].text()).toContain('3–9');
    expect(rows[0].text()).toContain('22');
    expect(rows[0].text()).toContain('31');
    expect(rows[1].text()).toContain('helper');
    expect(rows[2].text()).toContain('tail');
    wrapper.unmount();
  });

  it('counts every listed function in the Functions tile, nested ones included (SCORE-001)', async () => {
    // helper nested in buildThing: metric_file.function_count (non-nested only) is 2, the table lists 3.
    const base = METRICS['src/app.js'];
    bridge({ ...METRICS, 'src/app.js': { ...base, file: { ...base.file, functionCount: 2, complexityAvg: 29 / 2 } } });
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'metrics' });
    await flushPromises();
    const tile = wrapper.findAll('[data-fl-tile]').find((el) => el.text().includes('Functions'));
    expect(tile.text()).toContain('3');
    expect(tile.text()).not.toMatch(/\b2\b/);
    wrapper.unmount();
  });

  it('shows "—" with a "Not measured" tooltip for MI, Halstead, Ret and Cov', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'metrics' });
    await flushPromises();
    const dashes = wrapper.findAll('[title="Not measured"]').filter((el) => el.text().trim() === '—');
    expect(dashes.length).toBeGreaterThanOrEqual(4);
    const text = wrapper.text();
    for (const label of ['MI', 'Halstead', 'Ret', 'Cov']) expect(text).toContain(label);
    // Each unmeasured header has a dash under the same tooltip.
    const labels = wrapper.findAll('[title="Not measured"]').map((el) => el.text().trim());
    expect(labels).toEqual(expect.arrayContaining(['—']));
    wrapper.unmount();
  });

  it('keeps "Not analysed yet" for a tracked file with no metrics', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/other.js', ftab: 'metrics' });
    await flushPromises();
    expect(wrapper.text()).toContain('Not analysed yet');
    expect(wrapper.findAll('[data-fn-row]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('feeds the heat gutter from the functions of the open file', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    const pane = wrapper.findComponent(CodeViewStub);
    expect(pane.exists()).toBe(true);
    const heat = pane.props('heat');
    expect(typeof heat).toBe('function');
    expect(heat(1)).toBe(0);
    expect(heat(3)).toBeCloseTo(cyclomaticHeat(22), 10);
    expect(heat(9)).toBeCloseTo(cyclomaticHeat(22), 10);
    expect(heat(10)).toBe(0);
    expect(heat(13)).toBeCloseTo(cyclomaticHeat(4), 10);
    expect(heat(25)).toBeCloseTo(cyclomaticHeat(3), 10);
    wrapper.unmount();
  });

  it('clicking a function row highlights and scrolls to its lines', async () => {
    bridge();
    const { wrapper, store } = mountView({ fsel: 'src/app.js', ftab: 'metrics' });
    await flushPromises();
    let pane = wrapper.find('.code-stub');
    expect(pane.attributes('data-hl-a')).toBe('0');
    await rowFor(wrapper, 'helper').trigger('click');
    await flushPromises();
    pane = wrapper.find('.code-stub');
    expect(pane.attributes('data-hl-a')).toBe('12');
    expect(pane.attributes('data-hl-b')).toBe('14');
    expect(store.state.fhl).toMatchObject({ path: 'src/app.js', startLine: 12, endLine: 14 });
    const key1 = pane.attributes('data-hl-key');
    // The selected row is marked, the others are not.
    expect(rowFor(wrapper, 'helper').attributes('data-selected')).toBe('true');
    expect(rowFor(wrapper, 'buildThing').attributes('data-selected')).toBe('false');
    // Clicking the same row again re-issues the scroll (new key).
    await rowFor(wrapper, 'helper').trigger('click');
    await flushPromises();
    expect(wrapper.find('.code-stub').attributes('data-hl-key')).not.toBe(key1);
    wrapper.unmount();
  });

  it('opens Files scrolled to and highlighting a function via openFileAt (FR-017)', async () => {
    bridge();
    const { wrapper, store } = mountView({ screen: 'complexity' });
    await flushPromises();
    store.openFileAt('src/app.js', 20, 27);
    await flushPromises();
    expect(store.scr).toBe('file');
    const pane = wrapper.find('.code-stub');
    expect(pane.exists()).toBe(true);
    expect(pane.text()).toContain('line 20');
    expect(pane.attributes('data-hl-a')).toBe('20');
    expect(pane.attributes('data-hl-b')).toBe('27');
    expect(rowFor(wrapper, 'tail').attributes('data-selected')).toBe('true');
    wrapper.unmount();
  });

  it('drops the highlight when another file is picked', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    store.openFileAt('src/app.js', 3, 9);
    await flushPromises();
    expect(wrapper.find('.code-stub').attributes('data-hl-a')).toBe('3');
    store.setState({ fsel: 'src/other.js' });
    await flushPromises();
    expect(wrapper.find('.code-stub').attributes('data-hl-a')).toBe('0');
    wrapper.unmount();
  });
});

// HELP-005 (FR-148): the Metrics tab's tiles and function-table headers carry
// a MetricTip with their glossary id. MI, Halstead, Ret and Cov are not
// measured (no glossary entry) and keep their "Not measured" title; Function
// and Lines name and locate the function and are not metrics.
describe('FileView Metrics tab tooltips (HELP-005)', () => {
  afterEach(() => { delete window.insight; });

  it('labels every measured tile and metric column with its glossary metric', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'metrics' });
    await flushPromises();
    expect(labelIds(wrapper, '[data-fl-tile]')).toEqual(['lines_of_code', 'function_count', 'complexity', 'complexity_max', null, null]);
    expect(labelIds(wrapper, '[data-fn-col]')).toEqual([null, null, 'cyclomatic_complexity', 'cognitive_complexity', null, null]);
    const max = tipOf(wrapper, 'complexity_max');
    expect(max.props('value')).toBe(22);
    expect(max.find('.om-metric-tip__band').exists()).toBe(true);
    expectScreenTips(wrapper, 'file', ['lines_of_code', 'function_count', 'complexity', 'complexity_max', 'cyclomatic_complexity', 'cognitive_complexity']);
    wrapper.unmount();
  });
});
