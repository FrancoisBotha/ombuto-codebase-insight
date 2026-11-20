// @vitest-environment happy-dom
// STAPI-005 (epic 20 FR-139): the Diagrams screen's test map. Files are
// coloured with the Code Quality missing-tests tones (tested, untested, not
// analysed), the view says "has a test" is not line coverage, clicking a file
// opens it in Files, clicking a module in the repo view opens its test map,
// the gallery lists the test maps, and the diagram exports through the Epic 17
// path.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { MISSING_TESTS_TONES } from '../../../src/renderer/lib/qualityModel.js';
import { testMapModuleModel, testMapRepoModel, testMapList } from '../../fixtures/diagrams/testMapModels.js';

const elk = new ELK();

function bridge(list = testMapList()) {
  const calls = [];
  const exports = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        if (type !== 'test_map') return Promise.resolve(null);
        return Promise.resolve(scope?.kind === 'module' || scope?.kind === 'folder' ? testMapModuleModel() : testMapRepoModel());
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
async function mountView() {
  const store = useInsightStore();
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return { wrapper, store };
}
async function openTestMap(scope) {
  const { wrapper, store } = await mountView();
  store.openDiagram('test_map', scope);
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

const nodeOf = (w, id) => w.findAll('[data-test="dg-node"]').find((n) => n.attributes('data-id') === id);
const rectStyle = (n) => n.get('rect').attributes('style') ?? '';

describe('test map colours', () => {
  it('uses the Code Quality missing-tests tones for tested, untested and not analysed files', async () => {
    bridge();
    const { wrapper: w } = await openTestMap({ kind: 'module', path: 'src/orders' });
    expect(MISSING_TESTS_TONES).toMatchObject({ tested: 'green', untested: 'red', not_analysed: 'neutral' });
    const cases = [
      ['file:src/orders/service.js', 'tested'],
      ['file:src/orders/legacy.js', 'untested'],
      ['file:src/orders/bundle.min.js', 'not_analysed'],
    ];
    for (const [id, status] of cases) {
      const n = nodeOf(w, id);
      expect(n, id).toBeTruthy();
      expect(n.attributes('data-tone')).toBe(status);
      expect(rectStyle(n)).toContain(`var(--om-tone-${MISSING_TESTS_TONES[status]}-bg)`);
      expect(rectStyle(n)).toContain(`var(--om-tone-${MISSING_TESTS_TONES[status]}-fg)`);
    }
    expect(nodeOf(w, 'file:tests/orders/service.test.js').attributes('data-tone')).toBe('test');
    expect(w.findAll('[data-test="dg-edge"]')).toHaveLength(2);
    w.unmount();
  });

  it('shows a legend in the same tones and states that "has a test" is not line coverage', async () => {
    bridge();
    const { wrapper: w } = await openTestMap({ kind: 'module', path: 'src/orders' });
    const legend = w.get('[data-test="dg-test-legend"]');
    const items = legend.findAll('[data-test="dg-test-legend-item"]');
    const byStatus = Object.fromEntries(items.map((i) => [i.attributes('data-status'), i]));
    for (const status of ['tested', 'untested', 'not_analysed']) {
      expect(byStatus[status], status).toBeTruthy();
      expect(byStatus[status].get('[data-test="dg-test-swatch"]').attributes('style')).toContain(`var(--om-tone-${MISSING_TESTS_TONES[status]}-bg)`);
    }
    expect(byStatus.tested.text()).toContain('Tested');
    expect(byStatus.untested.text()).toContain('Untested');
    expect(byStatus.not_analysed.text()).toContain('Not analysed');
    expect(w.get('[data-test="dg-test-note"]').text()).toMatch(/not line coverage/i);
    expect(w.get('[data-test="dg-footer"]').text()).toContain('2 of 3 source files have a test (67%)');
    w.unmount();
  });

  it('colours repo-view modules by their tested share, partly tested in the amber tone', async () => {
    bridge();
    const { wrapper: w } = await openTestMap({ kind: 'repo', path: null });
    expect(nodeOf(w, 'module:src/auth').attributes('data-tone')).toBe('tested');
    expect(nodeOf(w, 'module:src/util').attributes('data-tone')).toBe('untested');
    expect(nodeOf(w, 'module:lib/vendor').attributes('data-tone')).toBe('not_analysed');
    const orders = nodeOf(w, 'module:src/orders');
    expect(orders.attributes('data-tone')).toBe('partial');
    expect(rectStyle(orders)).toContain(`var(--om-tone-${MISSING_TESTS_TONES.partial}-bg)`);
    expect(orders.text()).toContain('2/3 tested · 67%');
    expect(w.get('[data-test="dg-test-note"]').text()).toMatch(/not line coverage/i);
    w.unmount();
  });
});

describe('test map click-through', () => {
  it('opens a clicked file in Files', async () => {
    bridge();
    const { wrapper: w, store } = await openTestMap({ kind: 'module', path: 'src/orders' });
    await nodeOf(w, 'file:src/orders/legacy.js').trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/orders/legacy.js');
    w.unmount();
  });

  it('opens a test file in Files too', async () => {
    bridge();
    const { wrapper: w, store } = await openTestMap({ kind: 'module', path: 'src/orders' });
    await nodeOf(w, 'file:tests/orders/service.test.js').trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('tests/orders/service.test.js');
    w.unmount();
  });

  it('opens a module of the repo view as its own test map', async () => {
    const { calls } = bridge();
    const { wrapper: w, store } = await openTestMap({ kind: 'repo', path: null });
    await nodeOf(w, 'module:src/orders').trigger('click');
    await settle();
    expect(store.state.screen).toBe('diagrams');
    expect(calls.at(-1)).toMatchObject({ type: 'test_map', scope: { kind: 'module', path: 'src/orders' } });
    w.unmount();
  });
});

describe('test map gallery and export', () => {
  it('lists the test maps in a Test map gallery group and opens a card', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await mountView();
    expect(w.findAll('[data-test="dg-group-label"]').some((l) => l.text() === 'Test map')).toBe(true);
    const card = w.findAll('[data-test="dg-card"]').find((c) => c.text().includes('Test map of src/orders'));
    expect(card).toBeTruthy();
    expect(card.get('[data-test="dg-card-counts"]').text()).toBe('2 of 3 tested');
    await card.trigger('click');
    await settle();
    expect(calls.at(-1)).toMatchObject({ type: 'test_map', scope: { kind: 'module', path: 'src/orders' } });
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe('Test map');
    w.unmount();
  });

  it('hides the group without data and gives the reason on the "+ Generate diagram" option (STAPI-009)', async () => {
    bridge(testMapList({ available: false }));
    const { wrapper: w } = await mountView();
    expect(w.findAll('[data-test="dg-group-label"]').some((l) => l.text() === 'Test map')).toBe(false);
    await w.get('[data-test="dg-generate"]').trigger('click');
    const opt = w.findAll('[data-test="dg-gen-stapi-option"]').find((o) => o.attributes('value') === 'test_map');
    expect(opt.attributes('disabled')).toBeDefined();
    expect(opt.text()).toContain('Waiting for Transform');
    w.unmount();
  });

  it('exports through the Epic 17 menu (Mermaid, PlantUML and SVG)', async () => {
    const { exports } = bridge();
    const { wrapper: w } = await openTestMap({ kind: 'module', path: 'src/orders' });
    await w.get('[data-test="dg-export"]').trigger('click');
    const items = w.findAll('[data-test="dg-export-item"]');
    expect(items.every((i) => i.attributes('aria-disabled') === 'false')).toBe(true);
    await items.find((i) => i.attributes('data-id') === 'mmd').trigger('click');
    await settle();
    expect(exports.at(-1)).toMatchObject({ format: 'mmd' });
    expect(exports.at(-1).fileName).toMatch(/test-map-of-src-orders/);
    expect(exports.at(-1).data).toContain('flowchart LR');
    expect(exports.at(-1).data).toContain('classDef untested');
    await w.get('[data-test="dg-export"]').trigger('click');
    await w.findAll('[data-test="dg-export-item"]').find((i) => i.attributes('data-id') === 'puml').trigger('click');
    await settle();
    expect(exports.at(-1).data).toContain('<<untested>>');
    await w.get('[data-test="dg-export"]').trigger('click');
    await w.findAll('[data-test="dg-export-item"]').find((i) => i.attributes('data-id') === 'svg').trigger('click');
    await settle();
    expect(exports.at(-1)).toMatchObject({ format: 'svg' });
    expect(exports.at(-1).data).toContain('<svg');
    w.unmount();
  });
});
