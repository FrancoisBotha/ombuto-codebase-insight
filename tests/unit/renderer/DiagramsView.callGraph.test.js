// @vitest-environment happy-dom
// CALLG-008 (epic 19 FR-131, FR-132, FR-134): the Diagrams screen's call graph
// (Epic 17 graph renderer, edges styled by resolution with a legend, a depth
// control and an external-calls toggle that re-request it, the unresolved
// share in the footer, clicking an edge opens the call site), the request
// flow (sequence canvas, clicking a message opens the call site, the depth /
// cap footer), the gallery's Request flows group and the "+ Generate diagram"
// call graph / request flow options.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { CALL_EDGE_DASH } from '../../../src/renderer/lib/callDiagramViewModel.js';
import { callGraphModel, requestFlowModel, callList, ROUTES } from '../../fixtures/diagrams/callModels.js';

const elk = new ELK();

function bridge(list = callList()) {
  const calls = [];
  const exports = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        if (type === 'call_graph') return Promise.resolve(callGraphModel({ depth: options?.depth ?? 1, external: options?.external === true }));
        if (type === 'request_flow') return Promise.resolve(requestFlowModel({ capped: true }));
        return Promise.resolve(null);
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
async function openCallGraph(options = {}) {
  const { wrapper, store } = await mountView();
  store.openDiagram('call_graph', { kind: 'function', path: 'src/orders/service.ts', name: 'OrderService.create' }, options);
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

const edges = (w) => w.findAll('[data-test="dg-edge"]');
const edgeOf = (w, res) => edges(w).find((e) => e.attributes('data-resolution') === res);

describe('gallery: Request flows group', () => {
  it('lists the routes with method pills, path and framework', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const label = w.findAll('[data-test="dg-group-label"]').find((l) => l.text() === 'Request flows');
    expect(label).toBeTruthy();
    const cards = w.findAll('[data-test="dg-route-card"]');
    expect(cards).toHaveLength(ROUTES.length);
    const get = cards.find((c) => c.get('[data-test="dg-route-path"]').text() === '/orders' && c.get('[data-test="dg-route-method"]').text() === 'GET');
    expect(get).toBeTruthy();
    expect(get.get('[data-test="dg-route-method"]').attributes('style')).toContain('var(--om-tone-blue-bg)');
    expect(get.get('[data-test="dg-route-framework"]').text()).toBe('express');
    const del = cards.find((c) => c.get('[data-test="dg-route-method"]').text() === 'DELETE');
    expect(del.get('[data-test="dg-route-method"]').attributes('style')).toContain('var(--om-tone-red-fg)');
    w.unmount();
  });

  it('opens a route card as a request flow', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await mountView();
    const post = w.findAll('[data-test="dg-route-card"]').find((c) => c.get('[data-test="dg-route-method"]').text() === 'POST');
    await post.trigger('click');
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'request_flow', scope: ROUTES[2].scope });
    expect(w.findAll('[data-test="dg-seq-message"]').length).toBeGreaterThan(0);
    w.unmount();
  });

  it('shows why the group is unavailable', async () => {
    bridge(callList({ callAvailable: false }));
    const { wrapper: w } = await mountView();
    expect(w.findAll('[data-test="dg-route-card"]')).toHaveLength(0);
    expect(w.findAll('[data-test="dg-group-note"]').some((n) => n.text().includes('Waiting for "Transform" to finish'))).toBe(true);
    w.unmount();
  });
});

describe('call graph', () => {
  it('styles edges by resolution with a legend', async () => {
    bridge();
    const { wrapper: w } = await openCallGraph();
    expect(w.find('[data-test="dg-canvas"]').exists()).toBe(true);
    const dash = (e) => e.get('path').attributes('stroke-dasharray') ?? '';
    expect(dash(edgeOf(w, 'exact'))).toBe(CALL_EDGE_DASH.solid);
    expect(dash(edgeOf(w, 'import'))).toBe(CALL_EDGE_DASH.solid);
    expect(dash(edgeOf(w, 'typed_receiver'))).toBe(CALL_EDGE_DASH.dashed);
    expect(dash(edgeOf(w, 'name_only'))).toBe(CALL_EDGE_DASH.dotted);
    const legend = w.get('[data-test="dg-call-legend"]');
    expect(legend.text()).toContain('Exact or import');
    expect(legend.text()).toContain('Typed receiver');
    expect(legend.text()).toContain('Name only');
    w.unmount();
  });

  it('re-requests the diagram for a new depth and the external-calls toggle', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await openCallGraph();
    expect(calls.at(-1).options).toMatchObject({ depth: 1, external: false });
    const depths = w.findAll('[data-test="dg-call-depth"]');
    expect(depths.map((d) => d.text())).toEqual(['1', '2', '3']);
    await depths[2].trigger('click');
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'call_graph', options: { depth: 3, external: false } });
    await w.get('[data-test="dg-call-external"]').setValue(true);
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'call_graph', options: { depth: 3, external: true } });
    const ext = w.findAll('[data-test="dg-node"]').find((n) => n.attributes('data-id') === 'ext:express');
    expect(ext.attributes('data-tone')).toBe('external');
    w.unmount();
  });

  it('starts from the depth it was opened with', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await openCallGraph({ depth: 2 });
    expect(calls.at(-1).options).toMatchObject({ depth: 2 });
    w.unmount();
  });

  it('shows the unresolved share in the footer', async () => {
    bridge();
    const { wrapper: w } = await openCallGraph();
    expect(w.get('[data-test="dg-footer"]').text()).toContain('12 of 87 calls unresolved');
    w.unmount();
  });

  it('clicking an edge opens the call site in Files', async () => {
    bridge();
    const { wrapper: w, store } = await openCallGraph();
    await edgeOf(w, 'typed_receiver').trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/orders/service.ts');
    expect(store.state.fhl).toMatchObject({ path: 'src/orders/service.ts', startLine: 12 });
    w.unmount();
  });

  it('exports like any Epic 17 diagram', async () => {
    const { exports } = bridge();
    const { wrapper: w } = await openCallGraph();
    await w.get('[data-test="dg-export"]').trigger('click');
    const items = w.findAll('[data-test="dg-export-item"]');
    expect(items.every((i) => i.attributes('aria-disabled') === 'false')).toBe(true);
    await items.find((i) => i.attributes('data-id') === 'mmd').trigger('click');
    await settle();
    expect(exports.at(-1)).toMatchObject({ format: 'mmd' });
    expect(exports.at(-1).fileName).toMatch(/call-graph-of-orderservice-create/);
    w.unmount();
  });
});

describe('request flow', () => {
  async function openFlow() {
    const { wrapper, store } = await mountView();
    store.openDiagram('request_flow', { ...ROUTES[2].scope });
    await settle();
    return { wrapper, store };
  }

  it('draws the sequence and shows the depth / cap footer', async () => {
    bridge();
    const { wrapper: w } = await openFlow();
    expect(w.findAll('[data-test="dg-seq-participant"]')).toHaveLength(3);
    expect(w.findAll('[data-test="dg-seq-message"]')).toHaveLength(3);
    expect(w.get('[data-test="dg-footer"]').text()).toContain('depth 3 · 40 messages (cap)');
    w.unmount();
  });

  it('clicking a message opens the call site in Files', async () => {
    bridge();
    const { wrapper: w, store } = await openFlow();
    const msg = w.findAll('[data-test="dg-seq-message"]').find((m) => m.attributes('data-id') === 'm2');
    await msg.trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fhl).toMatchObject({ path: 'src/orders/routes.ts', startLine: 22 });
    w.unmount();
  });

  it('exports SVG like any Epic 17 diagram', async () => {
    const { exports } = bridge();
    const { wrapper: w } = await openFlow();
    await w.get('[data-test="dg-export"]').trigger('click');
    await w.findAll('[data-test="dg-export-item"]').find((i) => i.attributes('data-id') === 'svg').trigger('click');
    await settle();
    expect(exports.at(-1)).toMatchObject({ format: 'svg' });
    expect(exports.at(-1).data).toContain('<svg');
    w.unmount();
  });
});

describe('+ Generate diagram', () => {
  it('offers call graph (pick a function) and request flow (pick a route)', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    const opts = w.findAll('[data-test="dg-gen-call-option"]');
    expect(opts.map((o) => o.text())).toEqual(['Call graph', 'Request flow']);

    await w.get('[data-test="dg-gen-type"]').setValue('call_graph');
    expect(w.find('[data-test="dg-gen-scope"]').exists()).toBe(false);
    await w.get('[data-test="dg-gen-fn-path"]').setValue('src/orders/service.ts');
    await w.get('[data-test="dg-gen-fn-name"]').setValue('OrderService.create');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(store.state.dgOpen).toMatchObject({ type: 'call_graph', scope: { kind: 'function', path: 'src/orders/service.ts', name: 'OrderService.create' } });

    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('request_flow');
    const routes = w.findAll('[data-test="dg-gen-route"] option').filter((o) => o.attributes('value') !== '');
    expect(routes.map((o) => o.text())).toEqual(['DELETE /orders/:id · express', 'GET /orders · express', 'POST /orders · express', 'PUT /users/{id} · fastapi']);
    await w.get('[data-test="dg-gen-route"]').setValue(routes[1].attributes('value'));
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(store.state.dgOpen).toMatchObject({ type: 'request_flow', scope: ROUTES[1].scope });
    w.unmount();
  });

  it('asks for a function name and disables the options with the reason when unavailable', async () => {
    bridge(callList({ callAvailable: false }));
    const { wrapper: w } = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    const opts = w.findAll('[data-test="dg-gen-call-option"]');
    expect(opts.every((o) => o.attributes('disabled') !== undefined)).toBe(true);
    expect(opts[0].text()).toContain('Waiting for "Transform" to finish');
    w.unmount();
  });

  it('says what is missing for a call graph', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('call_graph');
    await w.get('[data-test="dg-gen-fn-path"]').setValue('src/orders/service.ts');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    expect(w.get('[data-test="dg-gen-error"]').text()).toContain('Enter the function name');
    w.unmount();
  });
});
