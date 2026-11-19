// @vitest-environment happy-dom
// Architecture → C4 · Containers on real AI data (epic 18 AIDIAG-007, FR-123,
// FR-127, NFR-036): the latest stored C4 result for the commit comes from
// diagrams:getAi, Generate / Regenerate run diagrams:generateAi with graph
// steps and Cancel, the handoff shapes, the inspector's relationships, the
// no-provider empty state, the notice strip with model, dropped and out-of-date,
// plain-text (escaped) model labels, and no Prototype banner or mock data.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import * as harbor from '../../../src/renderer/mock/harborApi.js';
import { c4Result, getAiAnswer } from '../../fixtures/c4/c4Result.js';

const EMPTY_GRAPH = { commitSha: 'abc', modules: [], edges: [], cycles: [], unresolvedImports: null };

function bridge({ answers = [getAiAnswer()], generate = { ok: true, requestId: 'r1', kind: 'c4', scopeRef: '' } } = {}) {
  const calls = { getAi: [], generateAi: [], cancelAi: [] };
  const listeners = new Set();
  let i = 0;
  window.insight = {
    architecture: { moduleGraph: () => Promise.resolve(EMPTY_GRAPH), module: () => Promise.resolve(null) },
    diagrams: {
      getAi: (...a) => { calls.getAi.push(a); const r = answers[Math.min(i, answers.length - 1)]; i += 1; return Promise.resolve(r); },
      generateAi: (...a) => { calls.generateAi.push(a); return Promise.resolve(generate); },
      cancelAi: (id) => { calls.cancelAi.push(id); return Promise.resolve(true); },
      onAiEvent: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    },
  };
  const emit = async (event) => {
    for (const cb of [...listeners]) cb(event);
    await flushPromises();
  };
  return { calls, emit, listeners };
}

let pinia;
function mountC4() {
  useInsightStore().setState({ arch: 'c4' });
  return mount(ArchitectureView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
    attachTo: document.body,
  });
}

const c4Node = (w, id) => w.find(`[data-c4-node="${id}"]`);

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});

afterEach(() => {
  delete window.insight;
  document.body.innerHTML = '';
});

describe('ArchitectureView · C4 · Containers on real AI data', () => {
  it('loaded: reads the latest C4 result for the commit through diagrams:getAi and renders it', async () => {
    const { calls } = bridge();
    const w = mountC4();
    await flushPromises();
    expect(calls.getAi.length).toBeGreaterThan(0);
    expect(calls.getAi[0][0]).toBe('c4');
    expect(w.find('[data-c4-state="loaded"]').exists()).toBe(true);
    expect(w.findAll('[data-c4-node]').map((n) => n.attributes('data-c4-node')).sort()).toEqual(['api', 'db', 'external:stripe', 'worker']);
    expect(c4Node(w, 'api').text()).toContain('API');
    expect(c4Node(w, 'api').text()).toContain('REST API for orders');
    // labelled relationships
    const labels = w.findAll('[data-c4-edge] text').map((t) => t.text());
    expect(labels).toEqual(expect.arrayContaining(['Reads / writes', 'Charges', 'Writes']));
    // dashed system boundary
    expect(w.find('[data-c4-boundary]').attributes('style')).toContain('dashed');
    w.unmount();
  });

  it('has no Prototype banner and no C4 mock data', async () => {
    bridge();
    const w = mountC4();
    await flushPromises();
    expect(w.findAll('.om-prototype-banner')).toHaveLength(0);
    expect(w.text()).not.toContain('Harbor API');
    expect(w.text()).not.toContain('Sample containers');
    expect(w.text()).not.toContain('harbor-api');
    for (const name of ['C4', 'C4E']) {
      expect(harbor[name]).toBeUndefined();
      expect(data[name]).toBeUndefined();
    }
    w.unmount();
  });

  it('renders the handoff shapes: systems blue-bordered, externals dashed grey, databases raised cards', async () => {
    bridge();
    const w = mountC4();
    await flushPromises();
    const api = c4Node(w, 'api');
    const ext = c4Node(w, 'external:stripe');
    const db = c4Node(w, 'db');
    expect(api.attributes('data-kind')).toBe('container');
    expect(ext.attributes('data-kind')).toBe('external');
    expect(db.attributes('data-kind')).toBe('database');
    // api is selected by default (mint); worker shows the plain container style
    expect(c4Node(w, 'worker').attributes('style')).toContain('var(--om-blue)');
    expect(ext.attributes('style')).toContain('dashed');
    expect(ext.attributes('style')).toContain('var(--om-gray-400)');
    expect(db.attributes('style')).toContain('var(--om-card-raised)');
    w.unmount();
  });

  it('the inspector lists the selected container relationships from real data', async () => {
    bridge();
    const store = useInsightStore();
    const w = mountC4();
    await flushPromises();
    const rels = () => w.findAll('[data-c4-rel]').map((r) => r.findAll('span').map((x) => x.text()).join(' '));
    expect(w.find('[data-c4-inspector]').text()).toContain('API');
    expect(rels()).toEqual(['→ Orders DB Reads / writes', '→ Stripe Charges']);
    await c4Node(w, 'db').trigger('click');
    expect(store.state.c4sel).toBe('db');
    expect(w.find('[data-c4-inspector]').text()).toContain('Orders DB');
    expect(rels()).toEqual(['← API Reads / writes', '← Job Worker Writes']);
    w.unmount();
  });

  it('shows the notice strip with the model, provider and commit', async () => {
    bridge();
    const w = mountC4();
    await flushPromises();
    const notice = w.find('[data-c4-notice]');
    expect(notice.text()).toContain('Structure traced from code; labels and grouping written by qwen2.5-coder-3b. Check against source before sharing.');
    expect(w.find('[data-c4-meta]').text()).toContain('On-device');
    expect(w.find('[data-c4-meta]').text()).toContain('abcdef1');
    expect(notice.text()).not.toContain('dropped by validation');
    expect(w.find('[data-c4-out-of-date]').exists()).toBe(false);
    w.unmount();
  });

  it('out of date: marks the result, shows dropped items, and offers Regenerate', async () => {
    const { calls } = bridge({ answers: [getAiAnswer(c4Result({ outOfDate: true, dropped: 2 }))] });
    const w = mountC4();
    await flushPromises();
    expect(w.find('[data-c4-state="loaded"]').exists()).toBe(true);
    expect(w.find('[data-c4-out-of-date]').exists()).toBe(true);
    expect(w.find('[data-c4-notice]').text()).toContain('out of date');
    expect(w.find('[data-c4-notice]').text()).toContain('2 items dropped by validation');
    await w.find('[data-c4-regenerate]').trigger('click');
    await flushPromises();
    expect(calls.generateAi).toHaveLength(1);
    expect(calls.generateAi[0][0]).toBe('c4');
    w.unmount();
  });

  it('escapes model-written labels: shown as plain text, never as HTML', async () => {
    const r = c4Result({ model: '<img src=x onerror=alert(1)>' });
    r.diagram.containers[0].name = '<b>API</b>';
    r.diagram.containers[0].description = '<script>alert(1)</script>';
    r.diagram.relationships[0].label = '<i>reads</i>';
    bridge({ answers: [getAiAnswer(r)] });
    const w = mountC4();
    await flushPromises();
    // no element was created from model text
    expect(w.find('[data-c4] b').exists()).toBe(false);
    expect(w.find('[data-c4] script').exists()).toBe(false);
    expect(w.find('[data-c4] i').exists()).toBe(false);
    expect(w.find('[data-c4] img').exists()).toBe(false);
    // text content is escaped in the markup
    expect(w.find('[data-c4-node="api"]').html()).toContain('&lt;b&gt;API&lt;/b&gt;');
    expect(w.find('[data-c4-node="api"]').text()).toContain('<b>API</b>');
    expect(w.find('[data-c4-notice]').text()).toContain('<img src=x onerror=alert(1)>');
    expect(w.findAll('[data-c4-edge] text').map((t) => t.text())).toContain('<i>reads</i>');
    w.unmount();
  });

  it('empty: points to Settings > LLM Provider when no AI provider is set up', async () => {
    bridge({ answers: [getAiAnswer(null, { available: false, code: 'no_provider', reason: 'No AI provider is set up. Choose one in Settings → LLM Provider.' })] });
    const store = useInsightStore();
    const w = mountC4();
    await flushPromises();
    const empty = w.find('[data-c4-state="no-provider"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('No AI provider is set up');
    expect(empty.text()).toContain('Settings');
    expect(empty.text()).toContain('LLM Provider');
    expect(w.find('[data-c4-generate]').exists()).toBe(false);
    await w.find('[data-c4-settings]').trigger('click');
    expect(store.state.screen).toBe('settings');
    w.unmount();
  });

  it('nothing stored yet: offers Generate', async () => {
    bridge({ answers: [getAiAnswer(null)] });
    const w = mountC4();
    await flushPromises();
    expect(w.find('[data-c4-state="none"]').exists()).toBe(true);
    expect(w.find('[data-c4-generate]').exists()).toBe(true);
    w.unmount();
  });

  it('generating: shows the graph steps, then loads the new result on done', async () => {
    const { calls, emit } = bridge({ answers: [getAiAnswer(null), getAiAnswer()] });
    const w = mountC4();
    await flushPromises();
    await w.find('[data-c4-generate]').trigger('click');
    await flushPromises();
    expect(calls.generateAi).toEqual([['c4', null, null]]);
    expect(w.find('[data-c4-state="generating"]').exists()).toBe(true);
    await emit({ requestId: 'r1', type: 'node', node: 'skeleton', step: 'building_skeleton' });
    await emit({ requestId: 'r1', type: 'node', node: 'generate', step: 'generating' });
    await emit({ requestId: 'other', type: 'node', node: 'x', step: 'storing' });
    const steps = w.findAll('[data-c4-step]');
    expect(steps.map((s) => s.attributes('data-step'))).toEqual(['building_skeleton', 'generating']);
    expect(steps[0].attributes('data-state')).toBe('done');
    expect(steps[1].attributes('data-state')).toBe('active');
    expect(steps[0].text()).toContain('Building skeleton');
    expect(w.find('[data-c4-cancel]').exists()).toBe(true);
    await emit({ requestId: 'r1', type: 'done', result: {} });
    expect(calls.getAi).toHaveLength(2);
    expect(w.find('[data-c4-state="loaded"]').exists()).toBe(true);
    expect(w.find('[data-c4-cancel]').exists()).toBe(false);
    w.unmount();
  });

  it('Cancel stops the run through diagrams:cancelAi and returns to the previous result', async () => {
    const { calls, emit } = bridge();
    const w = mountC4();
    await flushPromises();
    await w.find('[data-c4-regenerate]').trigger('click');
    await flushPromises();
    expect(w.find('[data-c4-state="generating"]').exists()).toBe(true);
    await w.find('[data-c4-cancel]').trigger('click');
    await flushPromises();
    expect(calls.cancelAi).toEqual(['r1']);
    await emit({ requestId: 'r1', type: 'cancelled' });
    expect(w.find('[data-c4-state="loaded"]').exists()).toBe(true);
    expect(w.text()).toContain('Generation cancelled');
    w.unmount();
  });

  it('shows the error when generation fails', async () => {
    const { emit } = bridge({ answers: [getAiAnswer(null)] });
    const w = mountC4();
    await flushPromises();
    await w.find('[data-c4-generate]').trigger('click');
    await flushPromises();
    await emit({ requestId: 'r1', type: 'error', error: { code: 'invalid_json', message: 'The model did not return valid JSON.' } });
    expect(w.find('[data-c4-error]').text()).toContain('The model did not return valid JSON.');
    expect(w.find('[data-c4-generate]').exists()).toBe(true);
    w.unmount();
  });

  it('a no_provider answer from Generate shows the empty state', async () => {
    bridge({ answers: [getAiAnswer(null)], generate: { ok: false, code: 'no_provider', message: 'No AI provider is set up.' } });
    const w = mountC4();
    await flushPromises();
    await w.find('[data-c4-generate]').trigger('click');
    await flushPromises();
    expect(w.find('[data-c4-state="no-provider"]').exists()).toBe(true);
    w.unmount();
  });
});
