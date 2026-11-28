// @vitest-environment happy-dom
// STRAC-005 (epic 48 FR-237): the Architecture view's "Show test-only
// dependencies" toggle. Off by default (the module graph IPC is asked without
// test-only edges); on, it asks with includeTestOnly, draws test-only edges
// dashed and never as cycle edges, and the legend explains the dashed line.
// Selecting a test-only edge shows the test files behind it in the inspector,
// each opening the file. The toggle is kept while the repository stays open
// and cleared when another repository opens.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { REPO_KEYED_STATE } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';
import { testOnlyEdgeFiles } from '../../../src/renderer/lib/moduleGraphModel.js';

const elk = new ELK();
const mod = (path, over = {}) => ({
  path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null, ...over,
});

const PROD = {
  commitSha: 'abc',
  modules: [mod('packages/converter'), mod('packages/generator'), mod('packages/common', { fanOut: 0 })],
  edges: [
    { from: 'packages/converter', to: 'packages/common', importCount: 2, inCycle: false, testOnly: false },
    { from: 'packages/generator', to: 'packages/common', importCount: 1, inCycle: false, testOnly: false },
  ],
  cycles: [],
  unresolvedImports: null,
};
// A test-only edge pair that would be a cycle if it were production. The
// backend never marks a test-only edge in_cycle; inCycle: true here checks
// the view never styles it as one regardless.
const WITH_TESTS = {
  ...PROD,
  edges: [
    ...PROD.edges,
    { from: 'packages/converter', to: 'packages/generator', importCount: 1, inCycle: true, testOnly: true },
    { from: 'packages/generator', to: 'packages/converter', importCount: 2, inCycle: false, testOnly: true },
  ],
};
const DETAIL = {
  commitSha: 'abc',
  path: 'packages/converter',
  module: PROD.modules[0],
  imports: [
    { path: 'packages/common', importCount: 2, inCycle: false, cycleId: null, testOnly: false, importPairs: [] },
    {
      path: 'packages/generator', importCount: 1, inCycle: false, cycleId: null, testOnly: true,
      importPairs: [{ from: 'packages/converter/__tests__/index.test.ts', to: 'packages/generator/src/index.ts', importCount: 1 }],
    },
  ],
  importedBy: [
    {
      path: 'packages/generator', importCount: 2, inCycle: false, cycleId: null, testOnly: true,
      importPairs: [
        { from: 'packages/generator/__tests__/utils.ts', to: 'packages/converter/src/index.ts', importCount: 1 },
        { from: 'packages/generator/__tests__/utils.ts', to: 'packages/converter/src/pdf.ts', importCount: 1 },
      ],
    },
  ],
};

function bridge() {
  const calls = [];
  window.insight = {
    architecture: {
      moduleGraph: (options) => {
        calls.push(options ?? null);
        return Promise.resolve(options?.includeTestOnly ? WITH_TESTS : PROD);
      },
      // The edge inspector reads the from module's Imports entry for the edge.
      module: (p) => Promise.resolve(p === 'packages/converter' ? DETAIL : p === 'packages/generator'
        ? { ...DETAIL, path: p, imports: [{ ...DETAIL.importedBy[0], path: 'packages/converter' }], importedBy: [] }
        : { ...DETAIL, path: p, imports: [], importedBy: [] }),
    },
  };
  return calls;
}

let pinia;
const mountView = () => mount(ArchitectureView, {
  global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  attachTo: document.body,
});

async function until(fn, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    await flushPromises();
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const toggle = (w) => w.findAll('button').find((b) => b.text().includes('Show test-only dependencies'));
const edges = (w) => w.findAll('[data-edge]');
const testEdges = (w) => w.findAll('[data-edge][data-test-only="true"]');
const ready = (w) => () => w.findAll('[data-module]').length > 0;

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

describe('testOnlyEdgeFiles', () => {
  it('lists the distinct test files behind an edge, most imports first', () => {
    expect(testOnlyEdgeFiles(DETAIL.importedBy[0].importPairs)).toEqual([
      { path: 'packages/generator/__tests__/utils.ts', importCount: 2 },
    ]);
    expect(testOnlyEdgeFiles([
      { from: 'src/a.js', to: 'tests/a.test.js', importCount: 1 },
      { from: 'tests/b.test.js', to: 'src/b.js', importCount: 3 },
    ])).toEqual([
      { path: 'tests/b.test.js', importCount: 3 },
      { path: 'tests/a.test.js', importCount: 1 },
    ]);
    expect(testOnlyEdgeFiles(null)).toEqual([]);
  });
});

describe('ArchitectureView · Show test-only dependencies (STRAC-005)', () => {
  it('has the toggle, off by default: the graph is fetched without test-only edges', async () => {
    const calls = bridge();
    const w = mountView();
    await until(ready(w));
    const t = toggle(w);
    expect(t).toBeTruthy();
    expect(t.attributes('aria-pressed')).toBe('false');
    expect(useInsightStore().state.testOnly).toBeFalsy();
    expect(calls.every((o) => !o?.includeTestOnly)).toBe(true);
    expect(edges(w)).toHaveLength(2);
    expect(testEdges(w)).toHaveLength(0);
    expect(w.find('[data-legend-test-only]').exists()).toBe(false);
    w.unmount();
  });

  it('on, draws test-only edges dashed, never as cycle edges, and the legend explains the dashed line', async () => {
    const calls = bridge();
    const w = mountView();
    await until(ready(w));
    await toggle(w).trigger('click');
    await until(() => testEdges(w).length === 2);
    expect(calls.at(-1)).toEqual({ includeTestOnly: true });
    expect(toggle(w).attributes('aria-pressed')).toBe('true');
    for (const e of testEdges(w)) {
      expect(e.attributes('data-cycle')).toBe('false');
      const style = e.attributes('style');
      expect(style).toMatch(/stroke-dasharray/);
      expect(style).not.toContain('var(--om-danger)');
      expect(e.attributes('marker-end')).not.toContain('#arc');
    }
    expect(w.findAll('[data-edge][data-cycle="true"]')).toHaveLength(0);
    const legend = w.find('[data-legend-test-only]');
    expect(legend.exists()).toBe(true);
    expect(legend.text()).toMatch(/test/i);
    expect(legend.html()).toMatch(/dashed/);
    // off again: back to production edges only
    await toggle(w).trigger('click');
    await until(() => testEdges(w).length === 0 && edges(w).length === 2);
    w.unmount();
  });

  it('selecting a test-only edge shows the test files behind it, each linking to the file', async () => {
    bridge();
    const store = useInsightStore();
    store.setState({ testOnly: true });
    const w = mountView();
    await until(() => testEdges(w).length === 2);
    const hit = w.find('[data-edge-hit="packages/generator>packages/converter"]');
    expect(hit.exists()).toBe(true);
    await hit.trigger('click');
    await until(() => w.findAll('[data-edge-test-file]').length > 0);
    const insp = w.find('[data-inspector]');
    expect(insp.find('[data-edge-inspector]').text()).toContain('packages/generator');
    expect(insp.find('[data-edge-inspector]').text()).toContain('packages/converter');
    const files = insp.findAll('[data-edge-test-file]');
    expect(files.map((f) => f.attributes('data-edge-test-file'))).toEqual(['packages/generator/__tests__/utils.ts']);
    await files[0].trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('packages/generator/__tests__/utils.ts');
    w.unmount();
  });

  it('keeps the toggle while the repository stays open and clears it when another opens', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountView();
    await until(ready(w));
    await toggle(w).trigger('click');
    await until(() => testEdges(w).length === 2);
    w.unmount();
    // Leaving the screen and coming back (a remount) keeps the toggle.
    const calls = bridge();
    const w2 = mountView();
    await until(() => testEdges(w2).length === 2);
    expect(calls[0]).toEqual({ includeTestOnly: true });
    expect(toggle(w2).attributes('aria-pressed')).toBe('true');
    w2.unmount();
    expect(store.state.testOnly).toBe(true);
    // Repo-keyed: cleared when another repository opens.
    expect(REPO_KEYED_STATE).toContain('testOnly');
  });
});
