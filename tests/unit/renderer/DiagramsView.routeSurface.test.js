// @vitest-environment happy-dom
// STAPI-008 (epic 20 FR-140, FR-142): the route surface on the Diagrams
// screen. Drawn by the Epic 17 graph renderer as a route tree: path prefixes
// linked to their routes, each route with a method pill in the Epic 19
// method colours, its path, handler and module; undocumented routes carry an
// amber tag and declared-but-not-found operations a grey one; the footer
// states the counts ("2 OpenAPI paths not matched"). Clicking a route opens
// its handler in Files; the secondary "flow" action opens its request flow.
// It exports through the Epic 17 path.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { methodPill } from '../../../src/renderer/lib/callDiagramViewModel.js';
import { routeSurfaceGroup, routeNodeStyle, ROUTE_TAG_STYLES } from '../../../src/renderer/lib/routeSurfaceViewModel.js';
import { toMermaid, toPlantUml } from '../../../src/shared/diagrams/diagramSource.js';
import { routeSurfaceModel, routeSurfaceList, ROUTES_FILE, USERS_FILE, SPEC_FILE } from '../../fixtures/diagrams/routeSurfaceModels.js';

const elk = new ELK();

function bridge(list = routeSurfaceList()) {
  const calls = [];
  const exports = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        return Promise.resolve(type === 'route_surface' ? routeSurfaceModel() : null);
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

const nodeOf = (w, id) => w.findAll('[data-test="dg-node"]').find((n) => n.attributes('data-id') === id);
const ROUTE_GET = `route:GET /orders@${ROUTES_FILE}:5`;
const ROUTE_INLINE = `route:GET /orders/:id@${ROUTES_FILE}:7`;
const ROUTE_DELETE = `route:DELETE /users/:id@${USERS_FILE}:14`;
const DECLARED_PUT = `declared:PUT /orders/{id}@${SPEC_FILE}:30`;

describe('gallery: Route surface group', () => {
  it('turns diagrams:list surfaceGroups into a gallery group with the repo card', () => {
    const g = routeSurfaceGroup(routeSurfaceList(), null);
    expect(g).toMatchObject({ type: 'route_surface', label: 'Route surface', available: true, note: null });
    expect(g.cards).toHaveLength(1);
    expect(g.cards[0]).toMatchObject({ type: 'route_surface', scope: { kind: 'repo', path: null }, title: 'Route surface', counts: '4 routes · 2 undocumented · 2 not found', typeLabel: 'Route surface' });
  });

  it('says why the group is unavailable, what it needs when empty, and is absent without surfaceGroups', () => {
    const list = routeSurfaceList();
    list.surfaceGroups[0] = { ...list.surfaceGroups[0], available: false, reason: 'Waiting for Transform structure & history', diagrams: [] };
    expect(routeSurfaceGroup(list, null)).toMatchObject({ available: false, note: 'Waiting for Transform structure & history', cards: [] });
    const empty = routeSurfaceList();
    empty.surfaceGroups[0].diagrams = [];
    expect(routeSurfaceGroup(empty, null).note).toMatch(/No HTTP routes/);
    expect(routeSurfaceGroup({ groups: [] }, null)).toBeNull();
  });

  it('shows the group and its card in the gallery', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    expect(w.findAll('[data-test="dg-group-label"]').map((x) => x.text())).toContain('Route surface');
    const card = w.findAll('[data-test="dg-card"]').find((c) => c.text().includes('Route surface'));
    expect(card.text()).toContain('4 routes · 2 undocumented · 2 not found');
    w.unmount();
  });
});

describe('route node style', () => {
  it('gives a route its Epic 19 method pill, path label, handler and module, and a tag when undocumented', () => {
    const m = routeSurfaceModel();
    const post = routeNodeStyle(m.nodes.find((n) => n.id.startsWith('route:POST')));
    expect(post.pill).toEqual(methodPill('POST'));
    expect(post.label).toBe('/orders');
    expect(post.sub).toBe('createOrder · src/orders');
    expect(post.tag).toEqual({ doc: 'undocumented', ...ROUTE_TAG_STYLES.undocumented });
    expect(routeNodeStyle(m.nodes.find((n) => n.id === ROUTE_GET)).tag).toBeNull();
    const put = routeNodeStyle(m.nodes.find((n) => n.id === DECLARED_PUT));
    expect(put.pill).toEqual(methodPill('PUT'));
    expect(put.tag).toEqual({ doc: 'declared_not_found', ...ROUTE_TAG_STYLES.declared_not_found });
    expect(put.dash).not.toBe('');
  });

  it('tags undocumented routes amber and declared-but-not-found grey', () => {
    expect(ROUTE_TAG_STYLES.undocumented.fg).toBe('var(--om-warning)');
    expect(ROUTE_TAG_STYLES.declared_not_found.fg).toBe('var(--om-text-muted)');
  });
});

describe('route surface canvas (Epic 17 graph renderer)', () => {
  it('requests the route surface for the repo and draws the route tree', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await mountView();
    expect(calls).toContainEqual({ type: 'route_surface', scope: { kind: 'repo', path: null }, options: {} });
    expect(w.findAll('[data-test="dg-node"]')).toHaveLength(9);
    expect(w.findAll('[data-test="dg-edge"]')).toHaveLength(6);
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe('Route surface');
    w.unmount();
  });

  it('draws a method pill per route and operation in the Epic 19 method colours', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const pills = w.findAll('[data-test="dg-route-pill"]');
    expect(pills.map((p) => p.attributes('data-method'))).toEqual(['GET', 'POST', 'GET', 'PUT', 'GET', 'DELETE']);
    for (const p of pills) {
      const pill = methodPill(p.attributes('data-method'));
      expect(p.attributes('data-tone')).toBe(pill.tone);
      expect(p.find('rect').attributes('style')).toContain(pill.bg);
      expect(p.find('text').attributes('style')).toContain(pill.fg);
      expect(p.text()).toBe(pill.text);
    }
    expect(nodeOf(w, ROUTE_GET).text()).toContain('/orders');
    expect(nodeOf(w, ROUTE_GET).text()).toContain('listOrders · src/orders');
    w.unmount();
  });

  it('tags undocumented routes amber and declared-but-not-found operations grey', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const tags = w.findAll('[data-test="dg-route-tag"]');
    const of = (doc) => tags.filter((t) => t.attributes('data-doc') === doc);
    expect(of('undocumented')).toHaveLength(2);
    expect(of('declared_not_found')).toHaveLength(2);
    expect(of('undocumented')[0].attributes('style')).toContain('var(--om-warning)');
    expect(of('declared_not_found')[0].attributes('style')).toContain('var(--om-text-muted)');
    expect(nodeOf(w, ROUTE_GET).find('[data-test="dg-route-tag"]').exists()).toBe(false);
    expect(nodeOf(w, ROUTE_INLINE).get('[data-test="dg-route-tag"]').text()).toBe(ROUTE_TAG_STYLES.undocumented.text);
    expect(nodeOf(w, DECLARED_PUT).get('[data-test="dg-route-tag"]').text()).toBe(ROUTE_TAG_STYLES.declared_not_found.text);
    w.unmount();
  });

  it('states the counts in the footer', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const footer = w.get('[data-test="dg-footer"]').text();
    expect(footer).toContain('2 OpenAPI paths not matched');
    expect(footer).toContain('2 undocumented routes');
    w.unmount();
  });

  it('opens the handler in Files when a route is clicked', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    await nodeOf(w, ROUTE_DELETE).trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe(USERS_FILE);
    expect(store.state.fhl).toMatchObject({ path: USERS_FILE, startLine: 15, endLine: 15 });
    w.unmount();
  });

  it('opens an inline handler at its registration line, and a declared operation in the spec file', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    await nodeOf(w, ROUTE_INLINE).trigger('click');
    expect(store.state.fhl).toMatchObject({ path: ROUTES_FILE, startLine: 7 });
    store.go('diagrams');
    await settle();
    await nodeOf(w, DECLARED_PUT).trigger('click');
    expect(store.state.fhl).toMatchObject({ path: SPEC_FILE, startLine: 30 });
    w.unmount();
  });

  it('opens the request flow of a route from its secondary action', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    const flows = w.findAll('[data-test="dg-route-flow"]');
    // Routes only: a declared-but-not-found operation has no handler to follow.
    expect(flows).toHaveLength(4);
    expect(nodeOf(w, DECLARED_PUT).find('[data-test="dg-route-flow"]').exists()).toBe(false);
    await nodeOf(w, ROUTE_GET).get('[data-test="dg-route-flow"]').trigger('click');
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'request_flow', scope: { kind: 'route', path: ROUTES_FILE, method: 'GET', route: '/orders', line: 5 } });
    expect(store.state.fsel ?? null).not.toBe(ROUTES_FILE);
    w.unmount();
  });

  it('shows the Mermaid flowchart source', async () => {
    bridge();
    const { wrapper: w } = await mountView({ dtab: 'source' });
    expect(w.get('[data-test="dg-mermaid"]').text()).toContain('flowchart LR');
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
      ['mmd', 'harbor-route-surface-aaaaaaa.mmd'],
      ['puml', 'harbor-route-surface-aaaaaaa.puml'],
      ['svg', 'harbor-route-surface-aaaaaaa.svg'],
    ]);
    expect(exports[0].data).toBe(toMermaid(routeSurfaceModel()).text);
    expect(exports[1].data).toBe(toPlantUml(routeSurfaceModel()).text);
    expect(exports[2].data).toMatch(/<svg[\s\S]*DELETE[\s\S]*\/users\/:id[\s\S]*<\/svg>/);
    w.unmount();
  });
});
