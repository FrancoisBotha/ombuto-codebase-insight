// @vitest-environment happy-dom
// CALLG-009 (epic 19 FR-135): the ways into a function's call graph.
//   Complexity → Most Complex Functions row → "Call graph"
//   Files → header "Call graph" for the function at the cursor (disabled
//           when the cursor is not inside a function)
// Both go to Diagrams through store.openDiagram('call_graph', { kind:
// 'function', path, name, line }), which opens the canvas on that diagram.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ComplexityView from '../../../src/renderer/views/ComplexityView.vue';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { cardKey } from '../../../src/renderer/lib/diagramGalleryModel.js';
import { functionAtLine, callGraphScope } from '../../../src/renderer/lib/callGraphEntryModel.js';

const SHA = 'a'.repeat(40);

afterEach(() => {
  delete window.insight;
  document.body.innerHTML = '';
});

function mountWith(component, state = {}, stubs = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(component, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, ...stubs } } });
  return { wrapper, store };
}

describe('callGraphEntryModel', () => {
  const fns = [
    { name: 'outer', qualifiedName: 'Svc.outer', startLine: 2, endLine: 20 },
    { name: 'inner', qualifiedName: null, startLine: 5, endLine: 8 },
    { name: 'later', qualifiedName: null, startLine: 25, endLine: 30 },
  ];

  it('picks the innermost function containing the line, or null outside every function', () => {
    expect(functionAtLine(fns, 6)?.name).toBe('inner');
    expect(functionAtLine(fns, 2)?.name).toBe('outer');
    expect(functionAtLine(fns, 20)?.name).toBe('outer');
    expect(functionAtLine(fns, 22)).toBeNull();
    expect(functionAtLine(fns, 0)).toBeNull();
    expect(functionAtLine(fns, null)).toBeNull();
    expect(functionAtLine([], 3)).toBeNull();
  });

  it('builds a function scope from the qualified name, else the plain name, with its first line', () => {
    expect(callGraphScope('src/a.js', fns[0])).toEqual({ kind: 'function', path: 'src/a.js', name: 'Svc.outer', line: 2 });
    expect(callGraphScope('src/a.js', fns[1])).toEqual({ kind: 'function', path: 'src/a.js', name: 'inner', line: 5 });
    expect(callGraphScope('', fns[1])).toBeNull();
    expect(callGraphScope('src/a.js', null)).toBeNull();
  });
});

describe('Complexity → Most Complex Functions → Call graph', () => {
  const top = [
    { symbolId: 1, name: 'placeOrder', qualifiedName: 'Checkout.placeOrder', kind: 'method', path: 'src/orders/checkout.js', startLine: 44, endLine: 212, lines: 169, cyclomatic: 38, cognitive: 61, maxNesting: 6, params: 3 },
    { symbolId: 2, name: 'resolveTax', qualifiedName: null, kind: 'function', path: 'src/billing/tax.js', startLine: 18, endLine: 131, lines: 114, cyclomatic: 25, cognitive: 40, maxNesting: 4, params: 2 },
  ];
  function bridge() {
    window.insight = {
      complexity: {
        summary: vi.fn(async () => ({
          commitSha: SHA, thresholds: { warn: 10, critical: 20 },
          stats: { functions: 2, files: 2, medianCc: 30, p90Cc: 38, overWarn: 2, overCritical: 2 },
          histogram: [{ label: '31+', min: 31, max: null, functions: 1 }],
          longTail: { threshold: 10, functionsOver: 0, excessTotal: 0, topShare: 0, top: [], others: { functions: 0, excess: 0 } },
          modules: [],
          topFunctions: top,
        })),
      },
      settings: { thresholds: vi.fn(async () => '10/20'), setThresholds: vi.fn(async (p) => p) },
    };
  }

  it('offers Call graph on every row', async () => {
    bridge();
    const { wrapper } = mountWith(ComplexityView, { screen: 'complexity' });
    await flushPromises();
    const rows = wrapper.findAll('[data-cx-row]');
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      const btn = r.get('[data-test="cx-call-graph"]');
      expect(btn.attributes('title')).toMatch(/Call graph/);
    }
    wrapper.unmount();
  });

  it('opens the Diagrams view on the call graph scoped to that function, without selecting the row', async () => {
    bridge();
    const { wrapper, store } = mountWith(ComplexityView, { screen: 'complexity' });
    await flushPromises();
    const row = wrapper.findAll('[data-cx-row]')[1];
    await row.get('[data-test="cx-call-graph"]').trigger('click');
    const scope = { kind: 'function', path: 'src/billing/tax.js', name: 'resolveTax', line: 18 };
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dtab).toBe('canvas');
    expect(store.state.dgOpen).toMatchObject({ type: 'call_graph', scope });
    expect(store.state.diagram).toBe(cardKey('call_graph', scope));
    expect(store.state.cxSel).toBeUndefined();
    wrapper.unmount();
  });

  it('uses the qualified name when the function has one', async () => {
    bridge();
    const { wrapper, store } = mountWith(ComplexityView, { screen: 'complexity' });
    await flushPromises();
    await wrapper.findAll('[data-cx-row]')[0].get('[data-test="cx-call-graph"]').trigger('click');
    expect(store.state.dgOpen.scope).toEqual({ kind: 'function', path: 'src/orders/checkout.js', name: 'Checkout.placeOrder', line: 44 });
    wrapper.unmount();
  });
});

describe('Files → Call graph for the function at the cursor', () => {
  const PATH = 'src/app.js';
  const CODE = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
  const file = { type: 'file', name: 'app.js', path: PATH, language: 'javascript', lines: 30, bytes: 300, isBinary: false, isGenerated: false };
  const fn = (symbolId, name, startLine, endLine, extra = {}) => ({
    symbolId, name, qualifiedName: null, kind: 'function', startLine, endLine, lines: endLine - startLine + 1,
    cyclomatic: 3, cognitive: 2, maxNesting: 1, params: 1, band: 'low', severity: 'info', ...extra,
  });
  function bridge() {
    window.insight = {
      files: {
        tree: async () => ({ commitSha: SHA, fileCount: 1, children: [file] }),
        content: async () => ({ ...file, content: CODE }),
        search: async () => [],
        metrics: async () => ({
          commitSha: SHA, path: PATH,
          file: { language: 'javascript', modulePath: 'src', lines: 30, loc: 24, functionCount: 2, complexitySum: 6, complexityMax: 3, complexityAvg: 3, isTest: false },
          functions: [fn(1, 'build', 3, 9, { qualifiedName: 'Thing.build', kind: 'method' }), fn(2, 'helper', 12, 14)],
        }),
      },
    };
  }
  // The code pane, without CodeMirror: emits cursor-line like CodeView does when the caret moves.
  const CodeViewStub = {
    props: ['code', 'hlA', 'hlB', 'hlKey'],
    emits: ['cursor-line'],
    template: '<pre class="code-stub">{{ code }}</pre>',
  };
  const mountFiles = (state = {}) => mountWith(FileView, { fsel: PATH, ftab: 'metrics', ...state }, { CodeView: CodeViewStub });

  it('is disabled while the cursor is not inside a function', async () => {
    bridge();
    const { wrapper } = mountFiles();
    await flushPromises();
    const btn = wrapper.get('[data-test="fl-call-graph"]');
    expect(btn.text()).toContain('Call graph');
    expect(btn.attributes('disabled')).toBeDefined();
    wrapper.findComponent(CodeViewStub).vm.$emit('cursor-line', 11);
    await flushPromises();
    expect(wrapper.get('[data-test="fl-call-graph"]').attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('enables for the function at the cursor and opens its call graph in Diagrams', async () => {
    bridge();
    const { wrapper, store } = mountFiles();
    await flushPromises();
    wrapper.findComponent(CodeViewStub).vm.$emit('cursor-line', 13);
    await flushPromises();
    const btn = wrapper.get('[data-test="fl-call-graph"]');
    expect(btn.attributes('disabled')).toBeUndefined();
    expect(btn.attributes('title')).toContain('helper');
    await btn.trigger('click');
    const scope = { kind: 'function', path: PATH, name: 'helper', line: 12 };
    expect(store.state.screen).toBe('diagrams');
    expect(store.state.dtab).toBe('canvas');
    expect(store.state.dgOpen).toMatchObject({ type: 'call_graph', scope });
    expect(store.state.diagram).toBe(cardKey('call_graph', scope));
    wrapper.unmount();
  });

  it('puts the cursor on a function opened at its lines (Complexity Open File, the Metrics table)', async () => {
    bridge();
    const { wrapper, store } = mountFiles();
    await flushPromises();
    store.openFileAt(PATH, 3, 9);
    await flushPromises();
    const btn = wrapper.get('[data-test="fl-call-graph"]');
    expect(btn.attributes('disabled')).toBeUndefined();
    await btn.trigger('click');
    expect(store.state.dgOpen).toMatchObject({ type: 'call_graph', scope: { kind: 'function', path: PATH, name: 'Thing.build', line: 3 } });
    wrapper.unmount();
  });
});
