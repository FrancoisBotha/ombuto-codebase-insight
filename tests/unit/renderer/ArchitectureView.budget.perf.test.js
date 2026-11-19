// @vitest-environment happy-dom
// Module Graph scale budget (epic 6 NFR-011): a graph of 300 modules lays out
// and renders within 2 seconds.
//
// This is a wall-clock check, so it lives in the `perf` project of
// vitest.config.js (the *.perf.test.js files). That project has a higher
// sequence.groupOrder than `unit`, so under `npx vitest run` it starts only after
// every other test file has finished and runs with no other file beside it.
// CPU contention from parallel test files cannot stretch the measurement, and
// the 2-second budget stays strict enough to catch a real layout or render
// regression.
//
// As in ArchitectureView.test.js, the layout web worker is swapped for an
// in-process elkjs runner (happy-dom has no module worker). The runner is timed
// on its own, so a failure says whether layout or mount + render went over.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import { setModuleLayoutRunner, runElkLayout } from '../../../src/renderer/lib/moduleLayout.js';

const BUDGET_MS = 2000;
const N = 300;
const CLUSTERS = 20;

const elk = new ELK();
const mod = (path) => ({
  path, fileCount: 2, loc: 120, fanIn: 1, fanOut: 1, instability: 0.5, busFactor: 2, cycleId: null,
});

/** Deterministic 300-module graph with 600 distinct import edges across 20 folders. */
function syntheticGraph() {
  const paths = Array.from({ length: N }, (_, i) => `pkg${i % CLUSTERS}/m${i}`);
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const seen = new Set();
  const edges = [];
  while (edges.length < N * 2) {
    const a = paths[Math.floor(rnd() * N)], b = paths[Math.floor(rnd() * N)];
    if (a === b || seen.has(a + '>' + b)) continue;
    seen.add(a + '>' + b);
    edges.push({ from: a, to: b, importCount: 1, inCycle: false });
  }
  edges.sort((x, y) => (x.from + x.to).localeCompare(y.from + y.to));
  return { commitSha: 'syn', modules: paths.map(mod), edges, cycles: [], unresolvedImports: null };
}

async function until(fn, timeout) {
  const start = Date.now();
  for (;;) {
    await flushPromises();
    if (fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

let pinia;
let layoutMs;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  layoutMs = 0;
  setModuleLayoutRunner(async (g) => {
    const t = performance.now();
    const out = await runElkLayout(elk, g);
    layoutMs += performance.now() - t;
    return out;
  });
});

afterEach(() => {
  delete window.insight;
  setModuleLayoutRunner(null);
  document.body.innerHTML = '';
});

describe('ArchitectureView · 300-module budget (NFR-011)', () => {
  it('lays out and renders a 300-module synthetic graph within 2 seconds', async () => {
    const graph = syntheticGraph();
    window.insight = {
      architecture: { moduleGraph: () => Promise.resolve(graph), module: () => Promise.resolve(null) },
    };
    // warm elkjs (first-use JIT) so the budget measures a steady-state layout
    await runElkLayout(elk, { id: 'w', children: [{ id: 'a', width: 1, height: 1 }], edges: [] });
    layoutMs = 0;

    const t0 = performance.now();
    const w = mount(ArchitectureView, {
      global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
      attachTo: document.body,
    });
    await until(() => w.findAll('[data-module]').length === N, 10_000);
    const totalMs = performance.now() - t0;

    expect(w.findAll('[data-edge]')).toHaveLength(graph.edges.length);
    const why = `layout ${Math.round(layoutMs)} ms, mount + render ${Math.round(totalMs - layoutMs)} ms, total ${Math.round(totalMs)} ms`;
    expect(layoutMs, why).toBeGreaterThan(0);
    expect(totalMs, why).toBeLessThan(BUDGET_MS);
    w.unmount();
  }, 15_000);
});
