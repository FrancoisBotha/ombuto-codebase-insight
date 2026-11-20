// @vitest-environment happy-dom
// Architecture Module Graph on real data (epic 6 FR-037, NFR-011): modules and
// edges from the architecture:module-graph IPC query, laid out by elkjs (the
// web-worker runner is swapped for an in-process elkjs runner here; the worker
// itself is covered by moduleLayout.test.js), cycle highlighting, filter chips,
// zoom and fit, the inspector with stats and Imports / Imported By chips, the
// unresolved-import footer, no Prototype banner, "Not measured" classes, the
// Layer stat and loading / empty states. The 300-module 2-second budget
// (NFR-011) is in ArchitectureView.budget.perf.test.js, which runs in its own
// lane after the other test files (see vitest.config.js).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';
import * as data from '../../../src/renderer/data/insightData.js';
import * as harbor from '../../../src/renderer/mock/harborApi.js';
import { labelIds, tipOf, expectScreenTips } from './screenMetricTips.js';

const elk = new ELK();
const mod = (path, over = {}) => ({
  path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null, ...over,
});

const GRAPH = {
  commitSha: 'abc',
  modules: [
    mod('src/billing', { cycleId: 1, fileCount: 5, loc: 2000, fanIn: 1, fanOut: 2, instability: 0.67, busFactor: 1 }),
    mod('src/orders', { cycleId: 1, fanIn: 1, fanOut: 2 }),
    mod('src/routes', { fanIn: 0, fanOut: 1, instability: 1 }),
    mod('src/shared', { fanIn: 2, fanOut: 0, instability: 0 }),
  ],
  edges: [
    { from: 'src/billing', to: 'src/orders', importCount: 3, inCycle: true },
    { from: 'src/billing', to: 'src/shared', importCount: 1, inCycle: false },
    { from: 'src/orders', to: 'src/billing', importCount: 1, inCycle: true },
    { from: 'src/orders', to: 'src/shared', importCount: 1, inCycle: false },
    { from: 'src/routes', to: 'src/orders', importCount: 1, inCycle: false },
  ],
  cycles: [{ cycleId: 1, moduleCount: 2, edgeCount: 2 }],
  unresolvedImports: { resolved: 75, unresolved: 25, total: 100, share: 0.25 },
};

function bridge(graph = GRAPH) {
  const calls = [];
  window.insight = {
    architecture: {
      moduleGraph: () => { calls.push('graph'); return Promise.resolve(graph); },
      module: () => Promise.resolve(null),
    },
  };
  return calls;
}

let pinia;
function mountView() {
  return mount(ArchitectureView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
    attachTo: document.body,
  });
}

async function until(fn, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    await flushPromises();
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const nodes = (w) => w.findAll('[data-module]');
const node = (w, p) => w.find(`[data-module="${p}"]`);
const ready = (w) => () => nodes(w).length > 0;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  setModuleLayoutRunner((g) => runElkLayout(elk, g));
});

afterEach(() => {
  delete window.insight;
  setModuleLayoutRunner(null);
  document.body.innerHTML = '';
});

describe('ArchitectureView · Module Graph on real data', () => {
  it('renders the real modules and edges from the module graph IPC query', async () => {
    const calls = bridge();
    const w = mountView();
    await until(ready(w));
    expect(calls).toContain('graph');
    expect(nodes(w).map((n) => n.attributes('data-module')).sort()).toEqual(GRAPH.modules.map((m) => m.path).sort());
    expect(w.findAll('[data-edge]')).toHaveLength(GRAPH.edges.length);
    expect(w.text()).toContain('4 modules · 5 import edges · 1 cycle');
    // prototype sample modules are gone
    expect(w.text()).not.toContain('middleware');
    w.unmount();
  });

  it('has removed the Module Graph sample data from the mock layer', () => {
    for (const name of ['MODS', 'EDGES', 'CLUSTERS', 'MODSUM', 'CLS']) {
      expect(harbor[name]).toBeUndefined();
      expect(data[name]).toBeUndefined();
    }
    expect(typeof data.fetchModuleGraph).toBe('function');
  });

  it('shows folder clusters as frames when Cluster by folder is on', async () => {
    bridge();
    const w = mountView();
    await until(ready(w));
    expect(w.find('[data-cluster="src"]').exists()).toBe(true);
    await w.findAll('button').find((b) => b.text().includes('Cluster by folder')).trigger('click');
    await until(() => !w.find('[data-cluster="src"]').exists() && nodes(w).length > 0);
    w.unmount();
  });

  it('highlights cycle edges and cycle member modules with design-system tokens', async () => {
    bridge();
    useInsightStore().setState({ node: 'src/routes' });
    const w = mountView();
    await until(ready(w));
    expect(node(w, 'src/billing').attributes('data-cycle')).toBe('true');
    expect(node(w, 'src/billing').attributes('style')).toContain('var(--om-tone-red-border)');
    expect(node(w, 'src/shared').attributes('data-cycle')).toBe('false');
    const cyc = w.findAll('[data-edge][data-cycle="true"]');
    expect(cyc).toHaveLength(2);
    expect(cyc[0].attributes('style')).toContain('var(--om-danger)');
    await w.findAll('button').find((b) => b.text().includes('Highlight cycles')).trigger('click');
    await flushPromises();
    expect(w.findAll('[data-edge][data-cycle="true"]')).toHaveLength(0);
    expect(node(w, 'src/billing').attributes('data-cycle')).toBe('false');
    w.unmount();
  });

  it('Hide shared hides shared-layer modules and their edges', async () => {
    bridge();
    const w = mountView();
    await until(ready(w));
    await w.findAll('button').find((b) => b.text().includes('Hide shared')).trigger('click');
    await until(() => !node(w, 'src/shared').exists() && nodes(w).length === 3);
    expect(w.findAll('[data-edge]')).toHaveLength(3);
    w.unmount();
  });

  it('zoom in / out and fit-to-view work on the laid-out graph', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountView();
    await until(ready(w));
    const before = store.state.zoom;
    await w.find('button[title^="Zoom in"]').trigger('click');
    expect(store.state.zoom).toBeGreaterThan(before);
    await w.find('button[title^="Zoom out"]').trigger('click');
    await w.find('button[title^="Zoom out"]').trigger('click');
    expect(store.state.zoom).toBeLessThan(before);
    await w.find('button[title^="Fit"]').trigger('click');
    expect(store.state.zoom).toBeGreaterThan(0);
    expect(store.state.zoom).toBeLessThanOrEqual(1);
    expect(w.text()).toContain(Math.round(store.state.zoom * 100) + '%');
    w.unmount();
  });

  it('selecting a module shows the inspector stats and Imports / Imported By chips; a chip selects that module', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountView();
    await until(ready(w));
    await node(w, 'src/billing').trigger('click');
    expect(store.state.node).toBe('src/billing');
    const insp = w.find('[data-inspector]');
    const stat = (k) => insp.find(`[data-stat="${k}"]`).text();
    expect(stat('Files')).toContain('5');
    expect(stat('LOC')).toContain('2,000');
    expect(stat('Fan-in')).toContain('1');
    expect(stat('Fan-out')).toContain('2');
    expect(stat('Instability')).toContain('0.67');
    expect(stat('Bus factor')).toContain('1');
    expect(stat('Layer')).toContain('—');
    expect(insp.text()).toContain('IN CYCLE');
    const imports = insp.findAll('[data-import]').map((c) => c.attributes('data-import'));
    expect(imports).toEqual(['src/orders', 'src/shared']);
    const importers = insp.findAll('[data-importer]').map((c) => c.attributes('data-importer'));
    expect(importers).toEqual(['src/orders']);
    await insp.find('[data-import="src/shared"]').trigger('click');
    expect(store.state.node).toBe('src/shared');
    expect(w.find('[data-inspector]').find('[data-stat="Layer"]').text()).toContain('shared');
    w.unmount();
  });

  it('the Classes table says "Not measured"', async () => {
    bridge();
    const w = mountView();
    await until(ready(w));
    expect(w.find('[data-inspector]').text()).toContain('Not measured');
    expect(w.text()).not.toContain('InvoiceBuilder');
    w.unmount();
  });

  it('the footer shows the unresolved-import share', async () => {
    bridge();
    const w = mountView();
    await until(ready(w));
    expect(w.find('[data-footer]').text()).toContain('25% of in-repo imports unresolved (25 of 100)');
    w.unmount();
  });

  it('shows no Prototype banner on the Module Graph or on C4 · Containers (AIDIAG-007)', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountView();
    await until(ready(w));
    expect(w.findAll('.om-prototype-banner')).toHaveLength(0);
    store.setState({ arch: 'c4' });
    await flushPromises();
    expect(w.findAll('.om-prototype-banner')).toHaveLength(0);
    w.unmount();
  });

  it('renders a loading state while the graph is fetched', async () => {
    let resolve;
    window.insight = { architecture: { moduleGraph: () => new Promise((r) => { resolve = r; }) } };
    const w = mountView();
    await flushPromises();
    expect(w.text()).toContain('Loading module graph');
    resolve(GRAPH);
    await until(ready(w));
    w.unmount();
  });

  it('renders an empty state with no modules, and without a bridge', async () => {
    bridge({ commitSha: 'abc', modules: [], edges: [], cycles: [], unresolvedImports: null });
    const w = mountView();
    await until(() => w.text().includes('No module graph yet'));
    expect(nodes(w)).toHaveLength(0);
    expect(w.find('[data-inspector]').text()).toContain('No module selected');
    w.unmount();
    delete window.insight;
    const w2 = mountView();
    await until(() => w2.text().includes('No module graph yet'));
    w2.unmount();
  });
});

// HELP-005 (FR-148): the module inspector's stats, cycle badge and import
// lists carry a MetricTip with their glossary id. The Layer cell is a name,
// not a metric; the class metrics (DIT, NOC, LCOM) are not measured and have
// no glossary entry.
describe('ArchitectureView metric tooltips (HELP-005)', () => {
  it('labels every inspector stat, the cycle badge and the import lists', async () => {
    bridge();
    const w = mountView();
    await until(ready(w));
    await node(w, 'src/billing').trigger('click');
    await flushPromises();
    const insp = w.find('[data-inspector]');
    expect(labelIds(insp, '[data-stat]')).toEqual(['file_count', 'lines_of_code', 'fan_in', 'fan_out', 'instability', 'module_bus_factor', null]);
    expect(tipOf(insp, 'instability').props('value')).toBe('0.67');
    expect(labelIds(insp, '[data-arch-cycle]')).toEqual(['import_cycles']);
    expect(labelIds(insp, '[data-arch-section]')).toEqual(['import_count', 'import_count']);
    expectScreenTips(insp, 'architecture', ['file_count', 'lines_of_code', 'fan_in', 'fan_out', 'instability', 'module_bus_factor', 'import_cycles', 'import_count']);
    // The graph legend names the cycle metric too.
    expect(labelIds(w, '[data-legend-cycle]')).toEqual(['import_cycles']);
    w.unmount();
  });
});
