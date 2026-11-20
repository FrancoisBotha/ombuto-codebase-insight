// @vitest-environment happy-dom
// CDIAG-009 (epic 17 FR-112, FR-113, FR-116, NFR-031, NFR-032): the Diagrams
// screen on real data. The gallery comes from diagrams:list, the selected
// diagram from diagrams:get; box diagrams are laid out by elkjs (the web
// worker is swapped for an in-process elkjs runner; the worker itself is
// covered by diagramLayout.test.js) and drawn as SVG by the box renderer.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { toMermaid } from '../../../src/shared/diagrams/diagramSource.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND } from '../../../src/shared/diagrams/diagramModel.js';
import { erdModel, classModel, infraModel, moduleGraphModel, hostileErdModel, hostileClassModel } from '../../fixtures/diagrams/models.js';
import { labelIds, expectScreenTips } from './screenMetricTips.js';

const elk = new ELK();

const group = (type, diagrams = [], over = {}) => ({
  type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: ['repo'], available: true, reason: null, diagrams, ...over,
});
const card = (m, counts) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts });

function listOf(models, over = {}) {
  return {
    commitSha: 'c0ffee12',
    groups: DIAGRAM_TYPES.map((t) => over[t] ?? group(t, models.filter((m) => m.type === t).map((m) => card(m, { tables: m.boxes.length, relations: m.edges.length, types: m.boxes.length, edges: m.edges.length, nodes: m.boxes.length, modules: m.nodes.length })))),
  };
}

function bridge(models, list = listOf(models)) {
  const calls = [];
  window.insight = {
    diagrams: {
      list: () => { calls.push(['list']); return Promise.resolve(list); },
      get: (type, scope) => {
        calls.push(['get', type, scope]);
        return Promise.resolve(models.find((m) => m.type === type && JSON.stringify(m.scope) === JSON.stringify(scope)) ?? null);
      },
    },
  };
  return calls;
}

let pinia;
async function mountView() {
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  for (let i = 0; i < 6; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
  await flushPromises();
  return wrapper;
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

describe('gallery (criterion 1)', () => {
  it('is 260px wide and groups the cards by type', async () => {
    bridge([erdModel(), classModel(), infraModel()]);
    const w = await mountView();
    const gallery = w.get('[data-test="dg-gallery"]');
    expect(gallery.attributes('style')).toMatch(/width:\s*260px/);
    const labels = w.findAll('[data-test="dg-group-label"]').map((x) => x.text());
    expect(labels.slice(0, 3)).toEqual([DIAGRAM_LABELS.erd, DIAGRAM_LABELS.class, DIAGRAM_LABELS.infra]);
    w.unmount();
  });

  it('each card shows type, source, counts and "Computed" with the function icon', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const c = w.get('[data-test="dg-card"]');
    expect(c.text()).toContain('Database schema');
    expect(c.get('[data-test="dg-card-type"]').text()).toBe(DIAGRAM_LABELS.erd);
    expect(c.get('[data-test="dg-card-source"]').text()).toBe('2 .sql files');
    expect(c.get('[data-test="dg-card-counts"]').text()).toBe('3 tables · 2 relations');
    const computed = c.get('[data-test="dg-card-computed"]');
    expect(computed.text()).toBe('Computed');
    expect(computed.find('.mdi-function-variant').exists()).toBe(true);
    w.unmount();
  });

  it('picking a card loads that diagram', async () => {
    const calls = bridge([erdModel(), classModel()]);
    const w = await mountView();
    await w.findAll('[data-test="dg-card"]')[1].trigger('click');
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
    await flushPromises();
    expect(calls.at(-1)).toEqual(['get', 'class', { kind: 'module', path: 'src/models' }]);
    expect(w.get('[data-test="dg-title"]').text()).toBe('Classes in src/models');
    w.unmount();
  });
});

describe('empty state (criterion 2)', () => {
  it('explains what each diagram type needs when there are no diagrams', async () => {
    bridge([], listOf([], { git_graph: group('git_graph', [], { available: false, reason: 'Waiting for "Extract history" to finish' }) }));
    const w = await mountView();
    const empty = w.get('[data-test="dg-empty"]');
    const items = empty.findAll('[data-test="dg-empty-item"]');
    expect(items).toHaveLength(DIAGRAM_TYPES.length);
    expect(empty.text()).toMatch(/\.sql/);
    expect(items.at(-1).text()).toContain('Waiting for "Extract history" to finish');
    w.unmount();
  });

  it('shows why an unavailable type is unavailable in the gallery', async () => {
    bridge([erdModel()], listOf([erdModel()], { infra: group('infra', [], { available: false, reason: 'Waiting for "Transform" to finish' }) }));
    const w = await mountView();
    const notes = w.findAll('[data-test="dg-group-note"]').map((x) => x.text());
    expect(notes).toContain('Waiting for "Transform" to finish');
    w.unmount();
  });

  it('without a bridge shows the empty state, not sample data', async () => {
    const w = await mountView();
    expect(w.find('[data-test="dg-empty"]').exists()).toBe(true);
    expect(w.text()).not.toMatch(/Billing domain|Checkout → payment|POST \/orders/);
    w.unmount();
  });
});

describe('header and Mermaid Source (criterion 3)', () => {
  it('shows title, type pill and source', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    expect(w.get('[data-test="dg-title"]').text()).toBe('Database schema');
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe(DIAGRAM_LABELS.erd);
    expect(w.get('[data-test="dg-source"]').text()).toContain('2 .sql files');
    w.unmount();
  });

  it('Canvas | Mermaid Source toggle shows the generated Mermaid text', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const tabs = w.findAll('[data-test="dg-tab"]');
    expect(tabs.map((t) => t.text())).toEqual(['Canvas', 'Mermaid Source']);
    await tabs[1].trigger('click');
    const pre = w.get('[data-test="dg-mermaid"]');
    expect(pre.element.textContent).toBe(toMermaid(erdModel()).text);
    expect(w.find('[data-test="dg-canvas"]').exists()).toBe(false);
    await w.findAll('[data-test="dg-tab"]')[0].trigger('click');
    expect(w.find('[data-test="dg-canvas"]').exists()).toBe(true);
    w.unmount();
  });
});

describe('box renderer (criterion 4)', () => {
  it('draws 230px boxes with a 30px header and 24px rows', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const boxes = w.findAll('[data-test="dg-box"]');
    expect(boxes).toHaveLength(3);
    const orders = boxes[0];
    expect(orders.get('[data-test="dg-box-frame"]').attributes('width')).toBe('230');
    expect(orders.get('[data-test="dg-box-header"]').attributes('height')).toBe('30');
    const rows = orders.findAll('[data-test="dg-row"]');
    expect(rows).toHaveLength(4);
    expect(rows[0].get('rect').attributes('height')).toBe('24');
    w.unmount();
  });

  it('PK rows are amber and FK rows blue', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const rows = w.findAll('[data-test="dg-box"]')[0].findAll('[data-test="dg-row"]');
    expect(rows[0].get('[data-test="dg-row-key"]').text()).toBe('PK');
    expect(rows[0].get('[data-test="dg-row-key"]').attributes('style')).toMatch(/--om-warning/);
    expect(rows[1].get('[data-test="dg-row-key"]').text()).toBe('FK');
    expect(rows[1].get('[data-test="dg-row-key"]').attributes('style')).toMatch(/--om-blue/);
    w.unmount();
  });

  it('class diagrams show visibility markers', async () => {
    bridge([classModel()]);
    const w = await mountView();
    const keys = w.findAll('[data-test="dg-box"]')[0].findAll('[data-test="dg-row-key"]').map((k) => k.text());
    expect(keys).toEqual(['+', '#', '+']);
    w.unmount();
  });

  it('draws orthogonal connectors with relation markers', async () => {
    bridge([classModel()]);
    const w = await mountView();
    const paths = w.findAll('[data-test="dg-connector"]');
    expect(paths).toHaveLength(3);
    for (const p of paths) expect(p.attributes('d')).toMatch(/^M[\d.-]+ [\d.-]+([HV][\d.-]+)+$/);
    const ends = paths.map((p) => p.attributes('marker-end'));
    expect(ends).toContain('url(#dg-m-triangle)');
    expect(ends).toContain('url(#dg-m-arrow)');
    expect(w.find('marker#dg-m-triangle').exists()).toBe(true);
    w.unmount();
  });

  it('draws infrastructure diagrams', async () => {
    bridge([infraModel()]);
    const w = await mountView();
    expect(w.findAll('[data-test="dg-box"]').map((b) => b.get('[data-test="dg-box-label"]').text())).toEqual(['web', 'db', 'pgdata']);
    w.unmount();
  });

  it('zooms, pans and fits', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const vp = () => w.get('[data-test="dg-viewport"]').attributes('transform');
    const fitted = vp();
    await w.get('[data-test="dg-zoom-in"]').trigger('click');
    expect(vp()).not.toBe(fitted);
    const zoomed = vp();
    const canvas = w.get('[data-test="dg-canvas-wrap"]');
    await canvas.trigger('mousedown', { clientX: 10, clientY: 10, button: 0 });
    await canvas.trigger('mousemove', { clientX: 60, clientY: 40 });
    await canvas.trigger('mouseup');
    expect(vp()).not.toBe(zoomed);
    await w.get('[data-test="dg-fit"]').trigger('click');
    expect(vp()).toBe(fitted);
    await w.get('[data-test="dg-zoom-out"]').trigger('click');
    expect(vp()).not.toBe(fitted);
    w.unmount();
  });
});

describe('click-through (criterion 6)', () => {
  it('clicking a box header opens Files at the declaration line', async () => {
    bridge([classModel()]);
    const w = await mountView();
    const store = useInsightStore();
    await w.findAll('[data-test="dg-box"]')[1].get('[data-test="dg-box-header"]').trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/models/dog.ts');
    expect(store.state.fhl).toMatchObject({ path: 'src/models/dog.ts', startLine: 5 });
    w.unmount();
  });

  it('clicking a row opens Files at the row line', async () => {
    const m = erdModel();
    m.boxes[1].rows[1].source = { path: 'db/004_email.sql', line: 7 };
    bridge([m]);
    const w = await mountView();
    const store = useInsightStore();
    await w.findAll('[data-test="dg-box"]')[1].findAll('[data-test="dg-row"]')[1].trigger('click');
    expect(store.state.fsel).toBe('db/004_email.sql');
    expect(store.state.fhl).toMatchObject({ startLine: 7 });
    w.unmount();
  });
});

describe('canvas footer (criterion 7)', () => {
  it('shows the completeness notes', async () => {
    const m = classModel();
    m.completeness.notes.push({ key: 'truncated', count: 40, label: 'showing 40 of 112' });
    const e = erdModel();
    bridge([e, m]);
    const w = await mountView();
    expect(w.get('[data-test="dg-footer"]').text()).toContain('2 statements not parsed');
    await w.findAll('[data-test="dg-card"]')[1].trigger('click');
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
    await flushPromises();
    const text = w.get('[data-test="dg-footer"]').text();
    expect(text).toContain('4 type references unresolved');
    expect(text).toContain('showing 40 of 112');
    w.unmount();
  });
});

describe('prototype remnants removed (criterion 8)', () => {
  it('has no Prototype banner, no AI-assisted card and no request-flow card', async () => {
    bridge([erdModel(), classModel()]);
    const w = await mountView();
    expect(w.find('.om-prototype-banner').exists()).toBe(false);
    expect(w.text()).not.toMatch(/AI-assisted|Request flow|Checkout → payment|POST \/orders|llama3/);
    expect(w.find('.mdi-creation').exists()).toBe(false);
    w.unmount();
  });
});

describe('escaping (criterion 9)', () => {
  it('escapes hostile names in the SVG', async () => {
    bridge([hostileErdModel()]);
    const w = await mountView();
    const svg = w.get('[data-test="dg-canvas"]');
    expect(svg.findAll('script')).toHaveLength(0);
    expect(svg.findAll('img')).toHaveLength(0);
    expect(svg.findAll('foreignObject')).toHaveLength(0);
    const html = svg.html();
    expect(html).toMatch(/&lt;/);
    expect(html).not.toMatch(/<script|<img/i);
    expect(svg.findAll('[onerror]')).toHaveLength(0);
    w.unmount();
  });

  it('escapes hostile class names and the Mermaid source', async () => {
    bridge([hostileClassModel()]);
    const w = await mountView();
    expect(w.get('[data-test="dg-canvas"]').findAll('script')).toHaveLength(0);
    await w.findAll('[data-test="dg-tab"]')[1].trigger('click');
    const pre = w.get('[data-test="dg-mermaid"]');
    expect(pre.element.children).toHaveLength(0);
    w.unmount();
  });
});

describe('graph diagrams', () => {
  it('lay out off the UI thread and are drawn as nodes (renderer arrives with the graph renderer)', async () => {
    bridge([moduleGraphModel()]);
    const w = await mountView();
    expect(w.get('[data-test="dg-title"]').text()).toBe('Module graph');
    expect(w.find('[data-test="dg-footer"]').text()).toContain('1 import unresolved');
    w.unmount();
  });
});

// HELP-005 (FR-148): each gallery card's counts and each canvas completeness
// note carry a MetricTip with their glossary id.
describe('metric tooltips (HELP-005)', () => {
  it('labels every card count and every completeness note', async () => {
    const m = classModel();
    m.completeness.notes.push({ key: 'truncated', count: 40, label: 'showing 40 of 112' });
    const e = erdModel();
    bridge([e, m]);
    const w = await mountView();
    const cards = w.findAll('[data-test="dg-card-counts"]');
    expect(cards.length).toBeGreaterThan(1);
    expect(labelIds(w, '[data-test="dg-card-counts"]')).toEqual(cards.map(() => 'diagram_counts'));
    const notes = w.findAll('[data-test="dg-footer-note"]');
    expect(notes.length).toBeGreaterThan(0);
    expect(labelIds(w, '[data-test="dg-footer-note"]')).toEqual(notes.map(() => 'diagram_completeness'));
    expectScreenTips(w, 'diagrams', ['diagram_counts', 'diagram_completeness']);
    // The footer still reads as the notes (the tooltip text is hidden).
    expect(w.get('[data-test="dg-footer-note"]').text()).toContain('2 statements not parsed');
    w.unmount();
  });
});
