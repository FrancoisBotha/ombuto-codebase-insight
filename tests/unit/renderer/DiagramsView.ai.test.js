// @vitest-environment happy-dom
// AIDIAG-006 (epic 18 FR-121, FR-122, FR-124..FR-127, NFR-036): the Diagrams
// gallery's AI-assisted cards, the indigo notice strip, the "+ Generate
// diagram" AI options, generation progress with Cancel, the Annotate side
// panel and question-diagram citations. The bridge is stubbed; layout runs
// in-process with elkjs.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND } from '../../../src/shared/diagrams/diagramModel.js';
import { moduleGraphModel } from '../../fixtures/diagrams/models.js';

const elk = new ELK();
const HOSTILE = '<img src=x onerror="alert(1)">';

const group = (type, diagrams = []) => ({ type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: ['repo'], available: true, reason: null, diagrams });
const aiGroups = (over = {}) => [
  { kind: 'sequence', label: 'Sequence diagram', ai: true, available: false, code: 'no_call_paths', reason: 'Sequence diagrams need call paths (Epic 19).' },
  { kind: 'c4', label: 'C4 · Containers', ai: true, available: true, code: null, reason: null },
  { kind: 'domain', label: 'Domain map', ai: true, available: true, code: null, reason: null },
  { kind: 'annotation', label: 'Annotation', ai: true, available: true, code: null, reason: null },
  { kind: 'question', label: 'Diagram from a question', ai: true, available: true, code: null, reason: null },
].map((g) => ({ ...g, ...(over[g.kind] ?? {}) }));

function listOf(models, over) {
  return {
    commitSha: 'c0ffee12',
    groups: DIAGRAM_TYPES.map((t) => group(t, models.filter((m) => m.type === t).map((m) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts: { modules: m.nodes.length, edges: m.edges.length } })))),
    aiGroups: aiGroups(over),
  };
}

const domainSkeleton = {
  kind: 'domain', scopeRef: '',
  elements: [
    { id: 'module:src/a', kind: 'module', label: 'src/a', path: 'src/a/index.js', startLine: 1, endLine: 9 },
    { id: 'module:src/b', kind: 'module', label: 'src/b', path: 'src/b/index.js', startLine: 1, endLine: 9 },
  ],
  edges: [{ id: 'imports:module:src/a->module:src/b', from: 'module:src/a', to: 'module:src/b', kind: 'import', path: 'src/a/index.js', startLine: 2, endLine: 2 }],
};
const domainResult = (over = {}) => ({
  id: 3, kind: 'domain', scopeRef: '', question: null, commitSha: 'c0ffee1234567890', provider: 'ollama', model: 'llama3.2-3b', createdAt: 1763600000,
  diagram: { title: 'Domain map', domains: [{ id: 'core', name: 'Core', description: 'The core', members: ['module:src/a'] }, { id: 'edge', name: 'Edge', members: ['module:src/b'] }] },
  dropped: 0, citations: [], skeleton: domainSkeleton, skeletonSha256: 'abc', guard: { guarded: false, guardLogId: null, action: null, findingCount: 0 }, outOfDate: false,
  ...over,
});

/**
 * The stub bridge. stored: { '<kind>|<scopeRef>|<question>': result }.
 */
function bridge({ models = [moduleGraphModel()], stored = {}, over, privacy = { mode: 'local_embedded', label: 'Local · Embedded', remote: false } } = {}) {
  const calls = { generate: [], cancel: [], getAi: [] };
  let listener = null;
  let seq = 0;
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(listOf(models, over)),
      get: (type, scope) => Promise.resolve(models.find((m) => m.type === type && JSON.stringify(m.scope) === JSON.stringify(scope)) ?? null),
      getAi: (kind, scope, options) => {
        calls.getAi.push([kind, scope, options]);
        const result = stored[`${kind}|${scope ?? ''}|${options?.question ?? ''}`] ?? null;
        return Promise.resolve({ ok: true, kind, scopeRef: scope ?? '', available: true, code: null, reason: null, result });
      },
      generateAi: (kind, scope, options) => {
        calls.generate.push([kind, scope, options]);
        seq += 1;
        return Promise.resolve({ ok: true, requestId: `r${seq}`, kind, scopeRef: scope ?? '' });
      },
      cancelAi: (id) => { calls.cancel.push(id); return Promise.resolve(true); },
      onAiEvent: (cb) => { listener = cb; return () => { listener = null; }; },
    },
    providers: { privacyMode: () => Promise.resolve(privacy), onPrivacyMode: () => () => {} },
  };
  return { calls, emit: (ev) => listener?.(ev) };
}

let pinia;
async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
  await flushPromises();
}
async function mountView() {
  const w = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return w;
}
const aiCards = (w) => w.findAll('[data-test="dg-card"][data-ai="true"]');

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

describe('AI-assisted cards (criterion 1)', () => {
  it('shows AI cards in the --ai colour with the sparkle icon', async () => {
    bridge();
    const w = await mountView();
    const cards = aiCards(w);
    expect(cards.length).toBeGreaterThan(0);
    const c = cards[0];
    expect(c.get('[data-test="dg-card-type"]').text()).toBe('Domain map');
    const marker = c.get('[data-test="dg-card-computed"]');
    expect(marker.text()).toBe('AI-assisted');
    expect(marker.attributes('style')).toContain('var(--ai)');
    expect(marker.find('.mdi-creation').exists()).toBe(true);
    // computed cards keep the computed marker
    const computed = w.findAll('[data-test="dg-card"]').filter((x) => x.attributes('data-ai') !== 'true');
    expect(computed[0].get('[data-test="dg-card-computed"]').text()).toBe('Computed');
    w.unmount();
  });
});

describe('notice strip (criterion 2)', () => {
  it('opens a stored AI diagram with the strip and draws it with the Epic 17 graph renderer', async () => {
    bridge({ stored: { 'domain||': domainResult() } });
    const w = await mountView();
    await aiCards(w)[0].trigger('click');
    await settle();
    const strip = w.get('[data-test="dg-ai-notice"]');
    expect(strip.text()).toContain('Structure traced from code; labels and grouping written by llama3.2-3b. Check against source before sharing.');
    expect(strip.attributes('style')).toContain('var(--ai');
    expect(w.find('[data-test="dg-ai-dropped"]').exists()).toBe(false);
    expect(w.find('[data-test="dg-ai-outdated"]').exists()).toBe(false);
    expect(w.findAll('[data-test="dg-node"]').map((n) => n.get('[data-test="dg-node-label"]').text())).toEqual(['Core', 'Edge']);
    w.unmount();
  });

  it('reopens the AI card that was selected when the screen was left', async () => {
    bridge({ stored: { 'domain||': domainResult() } });
    useInsightStore().setState({ diagram: 'ai:domain||' });
    const w = await mountView();
    expect(w.get('[data-test="dg-ai-notice"]').text()).toContain('written by llama3.2-3b');
    expect(w.get('[data-test="dg-type-pill"]').text()).toBe('AI-assisted · Domain map');
    w.unmount();
  });

  it('adds the dropped count and "out of date" with Regenerate', async () => {
    const { calls } = bridge({ stored: { 'domain||': domainResult({ dropped: 2, outOfDate: true }) } });
    const w = await mountView();
    await aiCards(w)[0].trigger('click');
    await settle();
    expect(w.get('[data-test="dg-ai-dropped"]').text()).toBe('2 items dropped by validation');
    expect(w.get('[data-test="dg-ai-outdated"]').text()).toContain('out of date');
    await w.get('[data-test="dg-ai-regenerate"]').trigger('click');
    await settle();
    expect(calls.generate).toEqual([['domain', '', null]]);
    w.unmount();
  });
});

describe('+ Generate diagram AI options (criterion 3)', () => {
  it('offers sequence, domain map and question, unavailable ones disabled with the reason', async () => {
    bridge();
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    const opts = w.findAll('[data-test="dg-gen-ai-option"]');
    expect(opts.map((o) => o.attributes('value'))).toEqual(['ai:sequence', 'ai:domain', 'ai:question']);
    expect(opts[0].attributes('disabled')).toBeDefined();
    expect(opts[0].text()).toContain('Sequence diagrams need call paths (Epic 19).');
    expect(opts[1].attributes('disabled')).toBeUndefined();
    expect(opts[2].attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('generates a diagram from a question and opens its AI card', async () => {
    const { calls } = bridge();
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('ai:question');
    await w.get('[data-test="dg-gen-question"]').setValue('How does an order become an invoice?');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(calls.generate).toEqual([['question', '', { question: 'How does an order become an invoice?' }]]);
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(false);
    const titles = aiCards(w).map((c) => c.text());
    expect(titles.some((t) => t.includes('How does an order become an invoice?'))).toBe(true);
    w.unmount();
  });
});

describe('progress and Cancel (criterion 4)', () => {
  it('shows the graph steps as they arrive and Cancel stops the run', async () => {
    const { calls, emit } = bridge();
    const w = await mountView();
    await aiCards(w)[0].trigger('click');
    await settle();
    await w.get('[data-test="dg-ai-generate"]').trigger('click');
    await settle();
    emit({ requestId: 'r1', type: 'node', node: 'skeleton', step: 'building_skeleton', attempt: 1 });
    emit({ requestId: 'r1', type: 'node', node: 'generate', step: 'generating', attempt: 1 });
    await settle();
    const steps = w.findAll('[data-test="dg-ai-step"]');
    expect(steps.map((s) => s.attributes('data-state'))).toEqual(['done', 'active']);
    expect(steps[0].text()).toContain('Building the skeleton');
    await w.get('[data-test="dg-ai-cancel"]').trigger('click');
    await settle();
    expect(calls.cancel).toEqual(['r1']);
    emit({ requestId: 'r1', type: 'cancelled' });
    await settle();
    expect(w.find('[data-test="dg-ai-progress"]').exists()).toBe(false);
    expect(w.get('[data-test="dg-ai-cancelled"]').text()).toContain('nothing was saved');
    w.unmount();
  });

  it('shows the finished diagram when the run is done', async () => {
    const { emit } = bridge();
    const w = await mountView();
    await aiCards(w)[0].trigger('click');
    await settle();
    await w.get('[data-test="dg-ai-generate"]').trigger('click');
    await settle();
    emit({ requestId: 'r1', type: 'done', result: domainResult({ dropped: 1 }) });
    await settle();
    expect(w.get('[data-test="dg-ai-dropped"]').text()).toBe('1 item dropped by validation');
    expect(w.findAll('[data-test="dg-node"]')).toHaveLength(2);
    w.unmount();
  });
});

describe('Annotate (criterion 5)', () => {
  it('shows the caption and element notes in a side panel and leaves the computed diagram unchanged', async () => {
    const m = moduleGraphModel();
    const key = 'module_graph|repo|||';
    const annotation = {
      ...domainResult(), kind: 'annotation', scopeRef: key,
      diagram: { caption: 'Two modules import each other.', notes: [{ target: 'module:src/a', note: 'Largest module' }] },
    };
    bridge({ models: [m], stored: { [`annotation|${key}|`]: annotation } });
    const w = await mountView();
    const labelsBefore = w.findAll('[data-test="dg-node-label"]').map((n) => n.text());
    expect(labelsBefore).toEqual(['src/a', 'src/b', 'src/c']);
    await w.get('[data-test="dg-annotate"]').trigger('click');
    await settle();
    const panel = w.get('[data-test="dg-annotate-panel"]');
    expect(panel.get('[data-test="dg-annotate-caption"]').text()).toBe('Two modules import each other.');
    const notes = panel.findAll('[data-test="dg-annotate-note"]');
    expect(notes).toHaveLength(1);
    expect(notes[0].text()).toContain('src/a');
    expect(notes[0].text()).toContain('Largest module');
    expect(panel.get('[data-test="dg-ai-notice"]').text()).toContain('written by llama3.2-3b');
    // the computed diagram is unchanged
    expect(w.findAll('[data-test="dg-node-label"]').map((n) => n.text())).toEqual(labelsBefore);
    expect(w.get('[data-test="dg-card-computed"]').text()).toBe('Computed');
    w.unmount();
  });

  it('generates an annotation when none is stored', async () => {
    const { calls } = bridge();
    const w = await mountView();
    await w.get('[data-test="dg-annotate"]').trigger('click');
    await settle();
    expect(calls.generate).toEqual([['annotation', 'module_graph|repo|||', null]]);
    expect(w.find('[data-test="dg-annotate-panel"] [data-test="dg-ai-progress"]').exists()).toBe(true);
    w.unmount();
  });
});

describe('question diagrams, privacy and guard (criterion 6)', () => {
  const question = 'How is an order invoiced?';
  const qResult = (over = {}) => ({
    ...domainResult(), kind: 'question', question,
    skeleton: {
      kind: 'question', scopeRef: '',
      elements: [
        { id: 'symbol:src/o.js#Order', kind: 'class', label: 'Order', path: 'src/o.js', startLine: 1, endLine: 20 },
        { id: 'symbol:src/i.js#invoice', kind: 'function', label: 'invoice', path: 'src/i.js', startLine: 3, endLine: 9 },
      ],
      edges: [{ id: 'call:a->b', from: 'symbol:src/o.js#Order', to: 'symbol:src/i.js#invoice', kind: 'call', path: 'src/o.js', startLine: 5, endLine: 5 }],
    },
    diagram: { elements: [{ id: 'symbol:src/o.js#Order' }, { id: 'symbol:src/i.js#invoice', label: 'Invoice it' }], edges: [{ id: 'call:a->b', label: 'bills' }] },
    citations: [{ ordinal: 1, targetId: 'symbol:src/i.js#invoice', path: 'src/i.js', blobSha: 'b', startLine: 3, endLine: 9 }],
    ...over,
  });

  async function openQuestion(w) {
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('ai:question');
    await w.get('[data-test="dg-gen-question"]').setValue(question);
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
  }

  it('shows citations as Ask chips that open the cited lines', async () => {
    const { emit } = bridge();
    const w = await mountView();
    await openQuestion(w);
    emit({ requestId: 'r1', type: 'done', result: qResult() });
    await settle();
    const chips = w.findAll('[data-test="dg-ai-cite"]');
    expect(chips.map((c) => c.text())).toEqual(['i.js:3–9']);
    await chips[0].trigger('click');
    const S = useInsightStore().state;
    expect(S.fhl).toMatchObject({ path: 'src/i.js', startLine: 3, endLine: 9 });
    w.unmount();
  });

  it('shows the privacy badge and "What was sent" for a guarded result, and Guard bypassed as in Ask', async () => {
    const { emit } = bridge({ privacy: { mode: 'local_cli', label: 'Local CLI · Codex', remote: true, bypass: true } });
    const w = await mountView();
    await openQuestion(w);
    emit({ requestId: 'r1', type: 'done', result: qResult({ guard: { guarded: true, guardLogId: 42, action: 'allowed', findingCount: 0 } }) });
    await settle();
    expect(w.get('[data-test="dg-ai-privacy"]').text()).toContain('Local CLI · Codex');
    expect(w.get('[data-test="dg-ai-bypassed"]').text()).toBe('Guard bypassed');
    await w.get('[data-test="dg-ai-sent"]').trigger('click');
    expect(useInsightStore().state.guardLogSel).toBe(42);
    w.unmount();
  });

  it('a guard block reads as in Ask', async () => {
    const { emit } = bridge();
    const w = await mountView();
    await openQuestion(w);
    emit({ requestId: 'r1', type: 'error', error: { code: 'guard_blocked', message: 'An API key was found in a snippet.' } });
    await settle();
    const err = w.get('[data-test="dg-ai-error"]');
    expect(err.text()).toContain('Blocked by the outbound guard.');
    expect(err.text()).toContain('An API key was found in a snippet.');
    w.unmount();
  });
});

describe('model-written text is plain text (criterion 7)', () => {
  it('renders hostile labels, descriptions, captions and notes as text, never HTML', async () => {
    const m = moduleGraphModel();
    const key = 'module_graph|repo|||';
    const hostileDomain = domainResult({ model: HOSTILE, diagram: { title: HOSTILE, domains: [{ id: 'x', name: HOSTILE, description: HOSTILE, members: ['module:src/a', 'module:src/b'] }] } });
    const annotation = { ...domainResult(), kind: 'annotation', scopeRef: key, diagram: { caption: HOSTILE, notes: [{ target: 'module:src/a', note: HOSTILE }] } };
    bridge({ models: [m], stored: { 'domain||': hostileDomain, [`annotation|${key}|`]: annotation } });
    const w = await mountView();
    await w.get('[data-test="dg-annotate"]').trigger('click');
    await settle();
    expect(w.get('[data-test="dg-annotate-caption"]').text()).toBe(HOSTILE);
    expect(document.querySelector('img')).toBeNull();
    await aiCards(w)[0].trigger('click');
    await settle();
    expect(w.get('[data-test="dg-node-label"]').text()).toContain('<img');
    expect(w.get('[data-test="dg-ai-notice"]').text()).toContain(HOSTILE);
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('[onerror]')).toBeNull();
    w.unmount();
  });
});
