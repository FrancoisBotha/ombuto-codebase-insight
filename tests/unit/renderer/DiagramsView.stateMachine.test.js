// @vitest-environment happy-dom
// STAPI-004 (epic 20 FR-138): state machines on the Diagrams screen. The
// gallery's State machines group lists one card per machine; inferred ones
// say "Computed · inferred" and have a dashed border. The graph renderer
// draws rounded state boxes, a filled start dot and labelled arrows; flagged
// states carry a badge; the footer says "inferred from N assignments" for an
// inferred machine. Clicking a transition opens its line in Files. Exports go
// through the Epic 17 path.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { setPngRasteriser, diagramSvg } from '../../../src/renderer/lib/diagramSvg.js';
import { stateMachineGroup } from '../../../src/renderer/lib/stateDiagramViewModel.js';
import { buildGraphView } from '../../../src/renderer/lib/graphDiagramModel.js';
import { layoutDiagramWith, diagramLayoutInput } from '../../../src/renderer/lib/diagramLayoutCore.js';
import { toMermaid, toPlantUml } from '../../../src/shared/diagrams/diagramSource.js';
import { declaredStateModel, inferredStateModel, stateMachineList, ORDER_FILE, SERVICE_FILE } from '../../fixtures/diagrams/stateMachineModels.js';

const elk = new ELK();
const PNG = new Uint8Array([137, 80, 78, 71]);

function bridge(list = stateMachineList()) {
  const calls = [];
  const exports = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(structuredClone(list)),
      get: (type, scope, options) => {
        calls.push({ type, scope, options });
        if (type !== 'state_machine') return Promise.resolve(null);
        return Promise.resolve(scope?.name === 'OrderStatus.status' ? inferredStateModel() : declaredStateModel());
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
async function openInferred(w) {
  const card = w.findAll('[data-test="dg-card"]').find((c) => c.text().includes('OrderStatus.status'));
  await card.trigger('click');
  await settle();
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = { name: 'harbor', path: '/r/harbor', repoId: 'r1', headSha: 'c0ffee1234567890' };
  setModuleLayoutRunner((g) => elk.layout(g));
  setPngRasteriser(() => Promise.resolve(PNG));
});
afterEach(() => {
  setModuleLayoutRunner(null);
  setPngRasteriser(null);
  delete window.insight;
  document.body.innerHTML = '';
});

describe('gallery: State machines group', () => {
  it('turns diagrams:list stateGroups into one card per machine', () => {
    const g = stateMachineGroup(stateMachineList(), null);
    expect(g).toMatchObject({ type: 'state_machine', label: 'State machines', available: true, note: null });
    expect(g.cards.map((c) => [c.title, c.counts, c.computed, c.inferred])).toEqual([
      ['order state machine', '5 states · 4 transitions', 'Computed', false],
      ['OrderStatus.status state machine', '4 states · 4 transitions', 'Computed · inferred', true],
    ]);
  });

  it('says why the group is unavailable, and is absent when main sends no stateGroups', () => {
    const list = stateMachineList();
    list.stateGroups[0] = { ...list.stateGroups[0], available: false, reason: 'Waiting for Transform structure & history', diagrams: [] };
    expect(stateMachineGroup(list, null)).toMatchObject({ available: false, note: 'Waiting for Transform structure & history', cards: [] });
    expect(stateMachineGroup({ groups: [] }, null)).toBeNull();
  });

  it('shows "Computed · inferred" and a dashed border on an inferred machine card only', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    expect(w.findAll('[data-test="dg-group-label"]').map((x) => x.text())).toContain('State machines');
    const cards = w.findAll('[data-test="dg-card"]');
    const declared = cards.find((c) => c.text().includes('order state machine'));
    const inferred = cards.find((c) => c.text().includes('OrderStatus.status'));
    expect(inferred.get('[data-test="dg-card-computed"]').text()).toBe('Computed · inferred');
    expect(inferred.attributes('data-inferred')).toBe('true');
    expect(inferred.attributes('style')).toContain('dashed');
    expect(declared.get('[data-test="dg-card-computed"]').text()).toBe('Computed');
    expect(declared.attributes('style')).not.toContain('dashed');
    w.unmount();
  });
});

describe('state machine canvas', () => {
  it('requests the machine and draws a filled start dot, rounded state boxes and labelled arrows', async () => {
    const { calls } = bridge();
    const { wrapper: w } = await mountView();
    expect(calls).toContainEqual({ type: 'state_machine', scope: { kind: 'machine', path: ORDER_FILE, name: 'order', line: 3 }, options: {} });
    const start = w.findAll('[data-test="dg-state-start"]');
    expect(start).toHaveLength(1);
    expect(start[0].element.tagName.toLowerCase()).toBe('circle');
    expect(start[0].attributes('style')).toMatch(/fill:/);
    const states = w.findAll('[data-test="dg-node"][data-kind="state"]');
    expect(states).toHaveLength(5);
    for (const s of states) expect(Number(s.get('rect').attributes('rx'))).toBeGreaterThanOrEqual(12);
    const labels = w.findAll('[data-test="dg-edge"][data-kind="transition"]').map((e) => e.text());
    expect(labels.join(' ')).toContain('PAY');
    expect(labels.join(' ')).toContain('SHIP');
    w.unmount();
  });

  it('flags states with no incoming or outgoing transitions', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    const node = (label) => w.findAll('[data-test="dg-node"][data-kind="state"]').find((n) => n.get('[data-test="dg-node-label"]').text() === label);
    expect(node('archived').attributes('data-flag')).toBe('isolated');
    expect(node('archived').text()).toContain('NO TRANSITIONS');
    expect(node('shipped').attributes('data-flag')).toBe('no_outgoing');
    expect(node('shipped').text()).toContain('NO OUT');
    expect(node('paid').attributes('data-flag')).toBeUndefined();
    expect(w.get('[data-test="dg-footer"]').text()).toContain('1 state with no incoming or outgoing transitions');
    w.unmount();
  });

  it('marks an inferred machine: dashed states and transitions, the header and the footer', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    await openInferred(w);
    expect(w.findAll('[data-test="dg-state-start"]')).toHaveLength(0);
    const states = w.findAll('[data-test="dg-node"][data-kind="state"]');
    expect(states).toHaveLength(4);
    for (const s of states) expect(s.get('rect').attributes('stroke-dasharray')).toBeTruthy();
    for (const e of w.findAll('[data-test="dg-edge"][data-kind="transition"]')) {
      expect(e.attributes('data-inferred')).toBe('true');
      expect(e.get('path').attributes('stroke-dasharray')).toBeTruthy();
    }
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe('State machine · inferred');
    expect(w.get('[data-test="dg-footer"]').text()).toContain('inferred from 4 assignments');
    w.unmount();
  });

  it('does not mark a declared machine inferred', async () => {
    bridge();
    const { wrapper: w } = await mountView();
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe('State machine');
    expect(w.get('[data-test="dg-footer"]').text()).not.toContain('inferred');
    w.unmount();
  });

  it('opens the transition line in Files when a transition is clicked', async () => {
    bridge();
    const { wrapper: w, store } = await mountView();
    await openInferred(w);
    const edge = w.findAll('[data-test="dg-edge"][data-kind="transition"]').find((e) => e.text().includes('ship'));
    await edge.trigger('click');
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe(SERVICE_FILE);
    expect(store.state.fhl).toMatchObject({ path: SERVICE_FILE, startLine: 18, endLine: 18 });
    w.unmount();
  });

  it('shows the Mermaid stateDiagram-v2 source', async () => {
    bridge();
    const { wrapper: w } = await mountView({ dtab: 'source' });
    expect(w.get('[data-test="dg-mermaid"]').text()).toContain('stateDiagram-v2');
    w.unmount();
  });
});

describe('exports (Epic 17 path)', () => {
  it('writes .mmd, .puml, .svg and .png', async () => {
    const { exports } = bridge();
    const { wrapper: w } = await mountView();
    for (const id of ['mmd', 'puml', 'svg', 'png']) {
      await w.get('[data-test="dg-export"]').trigger('click');
      await flushPromises();
      await w.get(`[data-test="dg-export-item"][data-id="${id}"]`).trigger('click');
      await settle();
    }
    expect(exports.map((e) => [e.format, e.fileName])).toEqual([
      ['mmd', 'harbor-order-state-machine-aaaaaaa.mmd'],
      ['puml', 'harbor-order-state-machine-aaaaaaa.puml'],
      ['svg', 'harbor-order-state-machine-aaaaaaa.svg'],
      ['png', 'harbor-order-state-machine-aaaaaaa.png'],
    ]);
    expect(exports[0].data).toBe(toMermaid(declaredStateModel()).text);
    expect(exports[1].data).toBe(toPlantUml(declaredStateModel()).text);
    expect(exports[2].data).toMatch(/<svg[\s\S]*<circle[\s\S]*PAY[\s\S]*<\/svg>/);
    expect(exports[3].data).toBe(PNG);
    w.unmount();
  });

  it('draws the start dot, rounded states and dashed inferred transitions in the SVG', async () => {
    const model = inferredStateModel();
    const layout = await layoutDiagramWith(elk, diagramLayoutInput(model));
    const view = buildGraphView(model, layout);
    expect(view.edges.filter((e) => e.kind === 'transition').every((e) => e.dash)).toBe(true);
    const svg = diagramSvg(model, { layout, readVar: () => '' }).svg;
    expect(svg).toContain('stroke-dasharray');
    expect(svg).toContain('ship');
    const declared = declaredStateModel();
    const dl = await layoutDiagramWith(elk, diagramLayoutInput(declared));
    expect(diagramSvg(declared, { layout: dl, readVar: () => '' }).svg).toMatch(/<circle[^>]*cx=/);
  });
});
