// @vitest-environment happy-dom
// CDIAG-010 (epic 17 FR-114, FR-115, NFR-032): the Diagrams screen's graph and
// git renderers. Graph diagrams are laid out by elkjs (the web worker swapped
// for an in-process runner, as in DiagramsView.test.js) and drawn as SVG
// nodes and edges; clicking a node opens that module, file or package. The
// git graph draws lanes, branches and merges for a chosen commit count up to
// the documented cap; clicking a commit opens it in Commit History. A
// diagram opened from another screen (store.openDiagram) loads even when the
// gallery has no card for it.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, GIT_GRAPH_MAX_COMMITS } from '../../../src/shared/diagrams/diagramModel.js';
import {
  moduleGraphModel, importNeighbourhoodModel, cochangeModel, packageTreeModel, gitGraphModel, hostileModuleGraphModel, hostileGitGraphModel,
} from '../../fixtures/diagrams/models.js';

const elk = new ELK();

const group = (type, diagrams = []) => ({
  type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: [], available: true, reason: null, diagrams,
});
const card = (m) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts: {} });

/** Gallery cards for `cards`; `get` answers any model in `models` (matched on type and scope path). */
function bridge(cards, models = cards) {
  const calls = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve({ commitSha: 'c0ffee12', groups: DIAGRAM_TYPES.map((t) => group(t, cards.filter((m) => m.type === t).map(card))) }),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        const m = models.find((x) => x.type === type && (x.scope?.path ?? null) === (scope?.path ?? null));
        return Promise.resolve(m ? structuredClone(m) : null);
      },
    },
  };
  return calls;
}

let pinia;
async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}
async function mountView(state = {}) {
  const store = useInsightStore();
  store.setState(state);
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return { wrapper, store };
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  setModuleLayoutRunner((g) => elk.layout(g));
});
afterEach(() => {
  setModuleLayoutRunner(null);
  delete window.insight;
  document.body.innerHTML = '';
});

const nodes = (w) => w.findAll('[data-test="dg-node"]');
const nodeById = (w, id) => w.findAll('[data-test="dg-node"]').find((n) => n.attributes('data-id') === id);
const edgeById = (w, id) => w.findAll('[data-test="dg-edge"]').find((n) => n.attributes('data-id') === id);

describe('graph renderer: module graph', () => {
  it('draws the modules and import edges with cycles highlighted', async () => {
    bridge([moduleGraphModel()]);
    const { wrapper: w } = await mountView();
    expect(w.find('[data-test="dg-canvas"]').exists()).toBe(true);
    expect(nodes(w)).toHaveLength(3);
    expect(nodeById(w, 'module:src/a').attributes('data-tone')).toBe('cycle');
    expect(nodeById(w, 'module:src/a').text()).toContain('CYCLE');
    expect(nodeById(w, 'module:src/c').attributes('data-tone')).not.toBe('cycle');
    expect(edgeById(w, 'imports:module:src/a->module:src/b').attributes('data-cycle')).toBe('true');
    expect(edgeById(w, 'imports:module:src/b->module:src/c').attributes('data-cycle')).toBe('false');
    expect(w.find('[data-test="dg-canvas-pending"]').exists()).toBe(false);
    w.unmount();
  });

  it('clicking a module opens it in Architecture', async () => {
    const m = moduleGraphModel();
    m.nodes = m.nodes.map((n) => ({ ...n, ref: { kind: 'module', path: n.label } }));
    bridge([m]);
    const { wrapper: w, store } = await mountView();
    await nodeById(w, 'module:src/b').trigger('click');
    expect(store.state.screen).toBe('architecture');
    expect(store.state.arch).toBe('module');
    expect(store.state.node).toBe('src/b');
    w.unmount();
  });

  it('zooms and fits the graph canvas', async () => {
    bridge([moduleGraphModel()]);
    const { wrapper: w } = await mountView();
    const vp = () => w.get('[data-test="dg-viewport"]').attributes('transform');
    const fitted = vp();
    await w.get('[data-test="dg-zoom-in"]').trigger('click');
    expect(vp()).not.toBe(fitted);
    await w.get('[data-test="dg-fit"]').trigger('click');
    expect(vp()).toBe(fitted);
    w.unmount();
  });

  it('escapes hostile module names', async () => {
    bridge([hostileModuleGraphModel()]);
    const { wrapper: w } = await mountView();
    const svg = w.get('[data-test="dg-canvas"]');
    expect(svg.findAll('script')).toHaveLength(0);
    expect(svg.findAll('img')).toHaveLength(0);
    expect(svg.findAll('foreignObject')).toHaveLength(0);
    // hostile text may sit in attribute values (data-id, title), never as markup
    expect(svg.html().replace(/="[^"]*"/g, '=""')).not.toMatch(/<script|<img/i);
    w.unmount();
  });
});

describe('graph renderer: import neighbourhood', () => {
  it('opened from another screen, it loads with the hops option and switches between 1 and 2 hops', async () => {
    const calls = bridge([], [importNeighbourhoodModel()]);
    const store = useInsightStore();
    store.openDiagram('import_neighbourhood', { kind: 'file', path: 'src/app.js' }, { hops: 1 });
    const { wrapper: w } = await mountView();
    expect(calls.at(-1)).toMatchObject({ type: 'import_neighbourhood', scope: { kind: 'file', path: 'src/app.js' }, options: { hops: 1 } });
    expect(w.get('[data-test="dg-title"]').text()).toBe('Imports of src/app.js');
    expect(nodeById(w, 'file:src/app.js').attributes('data-tone')).toBe('focus');
    expect(nodeById(w, 'file:src/util.js').attributes('data-tone')).toBe('hop1');
    expect(edgeById(w, 'imports:file:src/main.js->file:src/app.js').attributes('data-direction')).toBe('importer');
    expect(edgeById(w, 'imports:file:src/app.js->file:src/util.js').attributes('data-direction')).toBe('imports');
    const hops = w.findAll('[data-test="dg-hops"]');
    expect(hops.map((h) => h.text())).toEqual(['1 hop', '2 hops']);
    await hops[1].trigger('click');
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'import_neighbourhood', options: { hops: 2 } });
    w.unmount();
  });

  it('clicking a file opens it in Files', async () => {
    const m = importNeighbourhoodModel();
    m.nodes = m.nodes.map((n) => ({ ...n, ref: { kind: 'file', path: n.label } }));
    bridge([], [m]);
    useInsightStore().openDiagram('import_neighbourhood', { kind: 'file', path: 'src/app.js' });
    const { wrapper: w, store } = await mountView();
    await nodeById(w, 'file:src/util.js').trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/util.js');
    w.unmount();
  });
});

describe('graph renderer: co-change', () => {
  it('weights edges by confidence and marks NO IMPORT', async () => {
    bridge([], [cochangeModel()]);
    useInsightStore().openDiagram('cochange', { kind: 'file', path: 'src/app.js' });
    const { wrapper: w } = await mountView();
    const strong = edgeById(w, 'cochange:file:src/app.js->file:src/style.css');
    const weak = edgeById(w, 'cochange:file:src/app.js->file:src/util.js');
    const width = (e) => Number(e.get('path').attributes('stroke-width'));
    expect(width(strong)).toBeGreaterThan(width(weak));
    expect(strong.attributes('data-no-import')).toBe('true');
    expect(strong.text()).toContain('NO IMPORT');
    expect(weak.attributes('data-no-import')).toBe('false');
    expect(weak.text()).not.toContain('NO IMPORT');
    expect(strong.text()).toContain('0.80');
    w.unmount();
  });
});

describe('graph renderer: package tree', () => {
  it('marks direct, transitive and dev packages; clicking a package opens it in Dependencies', async () => {
    const m = packageTreeModel();
    m.nodes = m.nodes.map((n) => (n.kind === 'package' ? { ...n, ref: { kind: 'package', path: n.label, ecosystem: 'npm', version: n.attrs.version } } : n));
    bridge([m]);
    const { wrapper: w, store } = await mountView();
    expect(nodeById(w, 'package:vitest@4.1.0').text()).toContain('DEV');
    expect(nodeById(w, 'package:@scope/left-pad@1.3.0').text()).not.toContain('DEV');
    expect(nodeById(w, 'package:tinyspy@3.0.0').attributes('data-direct')).toBe('false');
    expect(nodeById(w, 'package:vitest@4.1.0').attributes('data-direct')).toBe('true');
    await nodeById(w, 'package:vitest@4.1.0').trigger('click');
    expect(store.state.screen).toBe('deps');
    expect(store.state.depTab).toBe('packages');
    expect(store.state.depQ).toBe('vitest');
    w.unmount();
  });
});

describe('git graph renderer', () => {
  it('draws a row and node per commit with branches and merges', async () => {
    bridge([gitGraphModel()]);
    const { wrapper: w } = await mountView();
    const g = w.get('[data-test="dg-git"]');
    expect(g.findAll('[data-test="dg-commit"]')).toHaveLength(7);
    expect(g.findAll('[data-test="dg-git-node"]')).toHaveLength(7);
    expect(g.findAll('[data-test="dg-git-node"][data-merge="true"]')).toHaveLength(1);
    expect(g.findAll('[data-test="dg-git-curve"]').length).toBeGreaterThan(0);
    expect(g.get('[data-test="dg-git-stats"]').text()).toMatch(/7 commits.*2 branches.*1 merge/);
    expect(g.findAll('[data-test="dg-commit"]')[0].text()).toContain('main');
    w.unmount();
  });

  it('picks the commit count, up to the documented cap', async () => {
    const calls = bridge([gitGraphModel()]);
    const { wrapper: w } = await mountView();
    const sel = w.get('[data-test="dg-git-count"]');
    const values = sel.findAll('option').map((o) => Number(o.attributes('value')));
    expect(Math.max(...values)).toBe(GIT_GRAPH_MAX_COMMITS);
    expect(sel.attributes('title')).toContain(String(GIT_GRAPH_MAX_COMMITS));
    await sel.setValue(String(GIT_GRAPH_MAX_COMMITS));
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'git_graph', options: { commits: GIT_GRAPH_MAX_COMMITS } });
    w.unmount();
  });

  it('clicking a commit opens it in Commit History', async () => {
    const m = gitGraphModel();
    bridge([m]);
    const { wrapper: w, store } = await mountView();
    await w.findAll('[data-test="dg-commit"]')[2].trigger('click');
    expect(store.state.screen).toBe('history');
    expect(store.state.gsel).toBe(m.commits[2].sha);
    w.unmount();
  });

  it('escapes hostile commit text', async () => {
    bridge([hostileGitGraphModel()]);
    const { wrapper: w } = await mountView();
    const g = w.get('[data-test="dg-git"]');
    expect(g.findAll('script')).toHaveLength(0);
    expect(g.findAll('img')).toHaveLength(0);
    expect(g.html().replace(/="[^"]*"/g, '=""')).not.toMatch(/<script|<img/i);
    expect(g.text()).toContain('<script>');
    w.unmount();
  });
});
