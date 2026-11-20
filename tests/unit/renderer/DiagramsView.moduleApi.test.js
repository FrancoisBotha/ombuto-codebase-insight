// @vitest-environment happy-dom
// STAPI-006 (epic 20 FR-141): the module API diagram on the Diagrams screen.
// It is drawn by the Epic 17 box renderer as one box listing the module's
// public API (kind key, name, signature) with the consuming modules as boxes
// linked to it; clicking a symbol opens its definition line in Files; it
// exports through the Epic 17 path (diagrams:export with the Mermaid /
// PlantUML / SVG text); the gallery lists a Module API group.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { moduleApiGroup } from '../../../src/renderer/lib/moduleApiViewModel.js';
import { buildBoxView } from '../../../src/renderer/lib/boxDiagramModel.js';
import { toMermaid, toPlantUml } from '../../../src/shared/diagrams/diagramSource.js';
import { moduleApiModel, moduleApiList, API_FILE } from '../../fixtures/diagrams/moduleApiModels.js';

const elk = new ELK();

function bridge(list = moduleApiList()) {
  const calls = [];
  const exports = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        return Promise.resolve(type === 'module_api' ? moduleApiModel() : null);
      },
      export: (req) => {
        exports.push(req);
        return Promise.resolve({ ok: true, path: `/tmp/${req.fileName}` });
      },
    },
  };
  return { calls, exports };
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
  useRepoStore().repo = { name: 'harbor', path: '/r/harbor', repoId: 'r1', headSha: 'c0ffee1234567890' };
  setModuleLayoutRunner((g) => elk.layout(g));
});
afterEach(() => {
  setModuleLayoutRunner(null);
  delete window.insight;
  document.body.innerHTML = '';
});

const boxes = (w) => w.findAll('[data-test="dg-box"]');

describe('gallery: Module API group', () => {
  it('turns diagrams:list apiGroups into a gallery group with one card per module', () => {
    const g = moduleApiGroup(moduleApiList(), null);
    expect(g).toMatchObject({ type: 'module_api', label: 'Module API', available: true, note: null });
    expect(g.cards).toHaveLength(1);
    expect(g.cards[0]).toMatchObject({ type: 'module_api', scope: { kind: 'module', path: 'src/orders' }, title: 'Public API of src/orders', counts: '5 symbols · 2 consumers', typeLabel: 'Module API' });
  });

  it('says why the group is unavailable, and is absent when main sends no apiGroups', () => {
    const list = moduleApiList();
    list.apiGroups[0] = { ...list.apiGroups[0], available: false, reason: 'Waiting for Transform structure & history', diagrams: [] };
    expect(moduleApiGroup(list, null)).toMatchObject({ available: false, note: 'Waiting for Transform structure & history', cards: [] });
    expect(moduleApiGroup({ groups: [] }, null)).toBeNull();
  });

  it('shows the group and its card in the gallery', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const labels = w.findAll('[data-test="dg-group-label"]').map((x) => x.text());
    expect(labels).toContain('Module API');
    const card = w.findAll('[data-test="dg-card"]').find((c) => c.text().includes('Public API of src/orders'));
    expect(card).toBeTruthy();
    expect(card.text()).toContain('5 symbols · 2 consumers');
    w.unmount();
  });
});

describe('module API canvas (Epic 17 box renderer)', () => {
  it('requests the module API and draws one API box and one box per consuming module', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await mountView();
    expect(calls).toContainEqual({ type: 'module_api', scope: { kind: 'module', path: 'src/orders' }, options: {} });
    expect(boxes(w)).toHaveLength(3);
    expect(w.findAll('[data-test="dg-connector"]')).toHaveLength(2);
    expect(w.text()).toContain('src/orders');
    expect(w.text()).toContain('«module API»');
    expect(w.text()).toContain('«consumer»');
    w.unmount();
  });

  it('lists each symbol with a kind key and its signature, the full signature on hover', () => {
    const view = buildBoxView(moduleApiModel(), {
      boxes: { 'api:src/orders': { x: 0, y: 0 }, 'consumer:src/jobs': { x: 300, y: 0 }, 'consumer:src/web': { x: 300, y: 200 } },
      edges: {},
    });
    const api = view.boxes.find((b) => b.id === 'api:src/orders');
    expect(api.rows.map((r) => [r.key, r.label])).toEqual([
      ['val', 'MAX_ITEMS'],
      ['fn', 'createOrder'],
      ['fn', 'cancelOrder'],
      ['cls', 'OrderService'],
      ['ifc', 'Order'],
    ]);
    const cancel = api.rows.find((r) => r.label === 'cancelOrder');
    expect(cancel.title).toContain('refundShipping');
    expect(cancel.title).toContain('Used by: nothing outside the module');
    expect(api.rows.find((r) => r.label === 'createOrder').title).toContain('Used by: src/jobs, src/web');
    const web = view.boxes.find((b) => b.id === 'consumer:src/web');
    expect(web.rows.map((r) => r.key)).toEqual(['use', 'use']);
  });

  it('opens the definition line in Files when a symbol is clicked', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    const row = w.findAll('[data-test="dg-row"]').find((r) => r.text().includes('createOrder'));
    await row.trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe(API_FILE);
    expect(store.state.fhl).toMatchObject({ path: API_FILE, startLine: 6, endLine: 6 });
    w.unmount();
  });

  it('shows the Mermaid classDiagram source', async () => {
    bridge();
    const { wrapper: w } = await mountView({ dtab: 'source' });
    expect(w.text()).toContain('classDiagram');
    w.unmount();
  });

  it('exports through the Epic 17 path: .mmd, .puml and .svg', async () => {
    const { exports } = bridge();
    const { wrapper: w } = await mountView();
    for (const id of ['mmd', 'puml', 'svg']) {
      await w.get('[data-test="dg-export"]').trigger('click');
      await flushPromises();
      await w.get(`[data-test="dg-export-item"][data-id="${id}"]`).trigger('click');
      await settle();
    }
    expect(exports.map((e) => [e.format, e.fileName])).toEqual([
      ['mmd', 'harbor-public-api-of-src-orders-aaaaaaa.mmd'],
      ['puml', 'harbor-public-api-of-src-orders-aaaaaaa.puml'],
      ['svg', 'harbor-public-api-of-src-orders-aaaaaaa.svg'],
    ]);
    expect(exports[0].data).toBe(toMermaid(moduleApiModel()).text);
    expect(exports[1].data).toBe(toPlantUml(moduleApiModel()).text);
    expect(exports[2].data).toMatch(/<svg[\s\S]*createOrder[\s\S]*<\/svg>/);
    w.unmount();
  });
});
