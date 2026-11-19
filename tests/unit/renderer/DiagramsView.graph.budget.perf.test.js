// @vitest-environment happy-dom
// Graph diagram scale budget (epic 17 NFR-031, CDIAG-010): a graph diagram of
// 300 nodes lays out and renders within 2 seconds.
//
// A wall-clock check, so it lives in the `perf` project of vitest.config.js
// (the *.perf.test.js files), which runs after every unit file with no other
// file beside it. As in DiagramsView.test.js the layout web worker is swapped
// for an in-process elkjs runner (happy-dom has no module worker). Layout is
// timed on its own, then the whole screen (fetch, layout, mount, render).
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { setModuleLayoutRunner, layoutDiagram } from '../../../src/renderer/lib/moduleLayout.js';
import { buildGraphView } from '../../../src/renderer/lib/graphDiagramModel.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, emptyDiagram, makeEdge } from '../../../src/shared/diagrams/diagramModel.js';

const BUDGET_MS = 2000;
const N = 300;
const CLUSTERS = 20;
const elk = new ELK();

/** Deterministic 300-module graph with 600 distinct import edges across 20 folders, some in cycles. */
function syntheticModel() {
  const paths = Array.from({ length: N }, (_, i) => `pkg${i % CLUSTERS}/m${i}`);
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const seen = new Set();
  const edges = [];
  while (edges.length < N * 2) {
    const a = paths[Math.floor(rnd() * N)];
    const b = paths[Math.floor(rnd() * N)];
    if (a === b || seen.has(`${a}>${b}`)) continue;
    seen.add(`${a}>${b}`);
    edges.push(makeEdge({ id: `imports:module:${a}->module:${b}`, from: `module:${a}`, to: `module:${b}`, kind: 'imports', weight: 1, attrs: { inCycle: seen.has(`${b}>${a}`) } }));
  }
  return {
    ...emptyDiagram('module_graph', 'c0ffee12', { kind: 'repo', path: null }),
    title: 'Module graph',
    source: 'Module structure',
    nodes: paths.map((p, i) => ({ id: `module:${p}`, label: p, kind: 'module', source: null, ref: { kind: 'module', path: p }, size: 100, attrs: { inCycle: i % 7 === 0 } })),
    edges,
    completeness: { shown: N, total: N, limit: 300, truncated: false, edgesShown: edges.length, edgesTotal: edges.length, notes: [] },
  };
}

let pinia;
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

describe('NFR-031: 300 graph nodes within 2 seconds', () => {
  it('lays out and builds the view of 300 nodes within the budget', async () => {
    const m = syntheticModel();
    await layoutDiagram(m); // warm up elkjs
    const t0 = performance.now();
    const layout = await layoutDiagram(m);
    const view = buildGraphView(m, layout);
    const ms = performance.now() - t0;
    expect(view.nodes).toHaveLength(N);
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it('fetches, lays out and renders the 300-node diagram on the Diagrams screen within the budget', async () => {
    const m = syntheticModel();
    await layoutDiagram(m); // warm up elkjs
    window.insight = {
      diagrams: {
        list: async () => ({
          commitSha: 'c0ffee12',
          groups: DIAGRAM_TYPES.map((t) => ({
            type: t, label: DIAGRAM_LABELS[t], kind: DIAGRAM_KIND[t], available: true, reason: null,
            diagrams: t === 'module_graph' ? [{ type: t, scope: m.scope, title: m.title, source: m.source, counts: { modules: N } }] : [],
          })),
        }),
        get: async () => m,
      },
    };
    const t0 = performance.now();
    const w = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
    while (w.findAll('[data-test="dg-node"]').length < N && performance.now() - t0 < BUDGET_MS * 3) {
      await flushPromises();
      await new Promise((r) => setTimeout(r, 1));
    }
    const ms = performance.now() - t0;
    expect(w.findAll('[data-test="dg-node"]')).toHaveLength(N);
    expect(ms).toBeLessThan(BUDGET_MS);
    w.unmount();
  });
});
