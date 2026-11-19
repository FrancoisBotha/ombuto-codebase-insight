// @vitest-environment happy-dom
// SEMRET-008 (epic 16 FR-103, FR-104): the Ask screen's retrieval mode
// control (Lexical / Semantic / Hybrid) beside the model pill, its disabled
// states with the reason as a tooltip, the mode chip in each answer's AI
// eyebrow (history too; pre-epic answers read Lexical), "Ask again with…"
// side by side, the "Found by meaning" marker on semantic snippets and
// citations, and the "Searched by meaning" / lexical-fallback thinking steps.
// The preload bridge is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AskView from '../../../src/renderer/views/AskView.vue';
import {
  modeLabel, modeOptions, askAgainModes, isSemanticLeg, SEMANTIC_MARKER, stepLabel,
} from '../../../src/renderer/lib/askModel.js';

const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true };
const FILE = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

const NO_MODEL = 'The embedding model is not downloaded. Download it in Settings → Analysis → Semantic search.';
const NO_VECTORS = 'This repository has no vectors yet. Re-analyse it with semantic search on to embed the code.';

const modesInfo = ({ reason = null, defaultMode = reason ? 'lexical' : 'hybrid' } = {}) => ({
  repoOpen: true, semanticSearchEnabled: true, embeddingModel: { id: 'jina', name: 'jina', state: reason === NO_MODEL ? 'not_downloaded' : 'ready' },
  modelDownloaded: reason !== NO_MODEL, vectorsPresent: reason === null, savedDefaultMode: null, defaultMode,
  modes: {
    lexical: { available: true, reason: null },
    semantic: { available: reason === null, reason },
    hybrid: { available: reason === null, reason },
  },
});

function makeBridge({ history = [], modes = modesInfo(), start, again } = {}) {
  let askListeners = [];
  let n = 0;
  const b = {
    emit: (ev) => askListeners.forEach((l) => l(ev)),
    ask: {
      start: vi.fn(start ?? (async (req) => ({ ok: true, requestId: `r${++n}`, retrievalMode: req.retrievalMode ?? modes.defaultMode }))),
      again: vi.fn(again ?? (async (req) => ({ ok: true, requestId: `again${++n}`, retrievalMode: req.retrievalMode, sourceAnswerId: req.answerId }))),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => history),
      retrievalModes: vi.fn(async () => modes),
      onEvent: vi.fn((cb) => { askListeners.push(cb); return () => { askListeners = askListeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 16 * 1024 ** 3, activeModelId: M3B.id, models: [{ ...M3B }] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'embedded', badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false })),
    },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', lines: 60, isBinary: false, content: FILE })) },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = { name: 'CodeView', props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'], template: '<pre class="code-stub"></pre>' };

let pinia;
let wrapper;

async function mountAsk() {
  wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } } });
  await flushPromises();
  return wrapper;
}

const q = (sel, root = wrapper) => root.find(`[data-test="${sel}"]`);
const qa = (sel, root = wrapper) => root.findAll(`[data-test="${sel}"]`);
const seg = (mode) => wrapper.find(`[data-test="ask-mode-seg"][data-mode="${mode}"]`);

async function askQuestion(text) {
  await q('ask-input').setValue(text);
  await q('ask-send').trigger('click');
  await flushPromises();
}

const SEMANTIC_CITE = { ordinal: 1, path: 'src/billing/payments.js', blobSha: 'b2', startLine: 3, endLine: 6, isValid: true, leg: 'semantic' };
const LEXICAL_CITE = { ordinal: 2, path: 'src/auth/session.js', blobSha: 'b1', startLine: 3, endLine: 7, isValid: true, leg: 'lexical' };

const done = (over = {}) => ({
  status: 'done', answerId: 7, question: 'Where do we retry failed payments?', commitSha: 'a'.repeat(40),
  answer: 'Retries are scheduled in [src/billing/payments.js:3-6] and sessions in [src/auth/session.js:3-7].',
  citations: [SEMANTIC_CITE, LEXICAL_CITE],
  provider: 'embedded', model: M3B.id, attempts: 1, filesRead: 2, linesRead: 9, retrievalMode: 'hybrid',
  snippets: [
    { path: 'src/billing/payments.js', startLine: 3, endLine: 6, leg: 'semantic', legs: ['semantic'] },
    { path: 'src/auth/session.js', startLine: 3, endLine: 7, leg: 'lexical', legs: ['lexical'] },
  ],
  ...over,
});

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('renderer data module parses (SEMRET-008 regression)', () => {
  // The Vite transform used by these tests tolerates a duplicate `export const`
  // that the real ES module loader rejects, so parse the real file with Node.
  it('insightData.js and askStore.js pass `node --check` (no duplicate declarations)', () => {
    for (const rel of ['src/renderer/data/insightData.js', 'src/renderer/stores/askStore.js', 'src/renderer/lib/askModel.js']) {
      const file = resolve(process.cwd(), rel);
      const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      expect(res.stderr, rel).toBe('');
      expect(res.status, rel).toBe(0);
    }
  });

  it('exports fetchRetrievalModes and askAgain exactly once', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/renderer/data/insightData.js'), 'utf8');
    expect(src.match(/export const fetchRetrievalModes\b/g)).toHaveLength(1);
    expect(src.match(/export const askAgain\b/g)).toHaveLength(1);
  });
});

describe('askModel retrieval-mode helpers (SEMRET-008)', () => {
  it('labels modes, reading a missing or unknown mode as Lexical', () => {
    expect(modeLabel('lexical')).toBe('Lexical');
    expect(modeLabel('semantic')).toBe('Semantic');
    expect(modeLabel('hybrid')).toBe('Hybrid');
    expect(modeLabel(null)).toBe('Lexical');
    expect(modeLabel(undefined)).toBe('Lexical');
  });

  it('builds three segments, the selected one on, unavailable ones disabled with the reason', () => {
    const opts = modeOptions(modesInfo({ reason: NO_VECTORS }), 'lexical');
    expect(opts.map((o) => o.label)).toEqual(['Lexical', 'Semantic', 'Hybrid']);
    expect(opts.map((o) => o.on)).toEqual([true, false, false]);
    expect(opts[1]).toMatchObject({ disabled: true, tip: NO_VECTORS });
    expect(opts[2]).toMatchObject({ disabled: true, tip: NO_VECTORS });
    expect(opts[0].disabled).toBe(false);
    // Without availability info, only Lexical can be chosen.
    const none = modeOptions(null, 'lexical');
    expect(none.map((o) => o.disabled)).toEqual([false, true, true]);
    expect(none[1].tip).toMatch(/\S/);
  });

  it('offers the other available modes for "Ask again with…"', () => {
    expect(askAgainModes(modesInfo(), 'hybrid').map((o) => o.mode)).toEqual(['lexical', 'semantic']);
    expect(askAgainModes(modesInfo({ reason: NO_MODEL }), 'lexical')).toEqual([]);
    expect(askAgainModes(modesInfo({ reason: NO_MODEL }), 'hybrid').map((o) => o.mode)).toEqual(['lexical']);
  });

  it('knows a semantic-leg snippet or citation and the marker', () => {
    expect(isSemanticLeg({ leg: 'semantic' })).toBe(true);
    expect(isSemanticLeg({ leg: 'lexical+semantic' })).toBe(true);
    expect(isSemanticLeg({ legs: ['lexical', 'semantic'] })).toBe(true);
    expect(isSemanticLeg({ leg: 'lexical' })).toBe(false);
    expect(isSemanticLeg({ leg: null })).toBe(false);
    expect(isSemanticLeg({})).toBe(false);
    expect(SEMANTIC_MARKER).toEqual({ icon: 'mdi-vector-link', tip: 'Found by meaning' });
  });

  it('labels the semantic thinking steps from the event', () => {
    expect(stepLabel('searched_by_meaning', { matches: 4 })).toBe('Searched by meaning: 4 matches');
    expect(stepLabel('lexical_fallback', { label: 'Semantic search isn’t available. Searching by words (Lexical) instead.' }))
      .toBe('Semantic search isn’t available. Searching by words (Lexical) instead.');
    expect(stepLabel('lexical_fallback')).toMatch(/Lexical/);
  });
});

describe('Ask screen retrieval mode control (SEMRET-008, FR-104)', () => {
  it('shows a three-way segmented control beside the model pill, on the effective default mode', async () => {
    makeBridge();
    await mountAsk();
    const control = q('ask-mode-control');
    expect(control.exists()).toBe(true);
    // Beside the model pill: same header row.
    expect(control.element.parentElement).toBe(q('ask-model-pill').element.parentElement);
    expect(qa('ask-mode-seg').map((s) => s.text())).toEqual(['Lexical', 'Semantic', 'Hybrid']);
    expect(seg('hybrid').attributes('aria-pressed')).toBe('true');
    expect(seg('lexical').attributes('aria-pressed')).toBe('false');
  });

  it('defaults to Lexical when that is the effective default', async () => {
    makeBridge({ modes: modesInfo({ reason: NO_VECTORS }) });
    await mountAsk();
    expect(seg('lexical').attributes('aria-pressed')).toBe('true');
  });

  it('without a choice, asks with the default (no override); a chosen segment overrides the next question', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where is auth handled?');
    expect(b.ask.start).toHaveBeenLastCalledWith({ question: 'Where is auth handled?' });
    b.emit({ requestId: 'r1', type: 'done', result: done({ answerId: 1 }) });
    await flushPromises();

    await seg('semantic').trigger('click');
    expect(seg('semantic').attributes('aria-pressed')).toBe('true');
    await askQuestion('Where do we retry failed payments?');
    expect(b.ask.start).toHaveBeenLastCalledWith({ question: 'Where do we retry failed payments?', retrievalMode: 'semantic' });
  });

  it('disables Semantic and Hybrid with the reason as a tooltip when the model is not downloaded', async () => {
    makeBridge({ modes: modesInfo({ reason: NO_MODEL }) });
    await mountAsk();
    for (const mode of ['semantic', 'hybrid']) {
      expect(seg(mode).attributes('disabled')).toBeDefined();
      expect(seg(mode).attributes('title')).toBe(NO_MODEL);
    }
    expect(seg('lexical').attributes('disabled')).toBeUndefined();
    await seg('semantic').trigger('click');
    expect(seg('lexical').attributes('aria-pressed')).toBe('true');
  });

  it('disables Semantic and Hybrid with the reason when the repo has no vectors', async () => {
    makeBridge({ modes: modesInfo({ reason: NO_VECTORS }) });
    await mountAsk();
    for (const mode of ['semantic', 'hybrid']) {
      expect(seg(mode).attributes('disabled')).toBeDefined();
      expect(seg(mode).attributes('title')).toBe(NO_VECTORS);
    }
  });
});

describe('Ask screen mode chip (SEMRET-008, FR-104)', () => {
  it('shows the mode chip in the AI eyebrow next to provider and model', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done() });
    await flushPromises();
    const eyebrow = q('ask-eyebrow');
    expect(eyebrow.text()).toContain('On-device');
    expect(eyebrow.text()).toContain('Qwen2.5-Coder 3B');
    expect(q('ask-mode-chip', eyebrow).text()).toBe('Hybrid');
  });

  it('shows the mode the answer actually used (a fallback reads Lexical)', async () => {
    const b = makeBridge();
    await mountAsk();
    await seg('semantic').trigger('click');
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done({ retrievalMode: 'lexical' }) });
    await flushPromises();
    expect(q('ask-mode-chip').text()).toBe('Lexical');
  });

  it('shows the chip on answers loaded from history; pre-epic answers show Lexical', async () => {
    const history = [
      { id: 2, question: 'New one', answerMd: 'b [src/a.js:1-2]', provider: 'embedded', model: M3B.id, retrievalMode: 'semantic', citations: [] },
      { id: 1, question: 'Old one', answerMd: 'a [src/a.js:1-2]', provider: 'ollama', model: 'qwen2.5-coder:7b', citations: [] },
    ];
    makeBridge({ history });
    await mountAsk();
    const chips = qa('ask-mode-chip').map((c) => c.text());
    expect(chips).toEqual(['Lexical', 'Semantic']);
    expect(qa('ask-eyebrow')[0].text()).toContain('Ollama');
    expect(qa('ask-eyebrow')[0].text()).toContain('qwen2.5-coder:7b');
  });
});

describe('Ask again with… (SEMRET-008, FR-104)', () => {
  it('offers the other available modes and re-runs the same question beside the original', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done({ answerId: 7, retrievalMode: 'hybrid' }) });
    await flushPromises();

    const offers = qa('ask-again');
    expect(offers.map((o) => o.attributes('data-mode'))).toEqual(['lexical', 'semantic']);
    expect(offers.map((o) => o.text())).toEqual(['Lexical', 'Semantic']);
    expect(q('ask-again-row').text()).toContain('Ask again with');

    await offers[0].trigger('click');
    await flushPromises();
    expect(b.ask.again).toHaveBeenCalledWith({ answerId: 7, retrievalMode: 'lexical' });
    expect(b.ask.start).toHaveBeenCalledTimes(1);

    const compare = q('ask-compare');
    expect(compare.exists()).toBe(true);
    const sideBySide = qa('ask-answer', compare);
    expect(sideBySide).toHaveLength(2);
    expect(sideBySide[1].attributes('data-status')).toBe('streaming');
    expect(q('ask-mode-chip', sideBySide[1]).text()).toBe('Lexical');

    const reqId = b.ask.again.mock.results[0].value;
    const { requestId } = await reqId;
    b.emit({ requestId, type: 'done', result: done({ answerId: 8, retrievalMode: 'lexical', citations: [LEXICAL_CITE], snippets: [] }) });
    await flushPromises();
    const after = qa('ask-answer', q('ask-compare'));
    expect(after).toHaveLength(2);
    expect(after.map((a) => q('ask-mode-chip', a).text())).toEqual(['Hybrid', 'Lexical']);
    expect(after[1].attributes('data-status')).toBe('done');
  });

  it('offers no unavailable modes, and nothing while an answer is being written', async () => {
    const b = makeBridge({ modes: modesInfo({ reason: NO_MODEL }) });
    await mountAsk();
    await askQuestion('Where is auth handled?');
    b.emit({ requestId: 'r1', type: 'done', result: done({ retrievalMode: 'lexical' }) });
    await flushPromises();
    expect(qa('ask-again')).toHaveLength(0);
  });

  it('shows a failed re-run as an error', async () => {
    const b = makeBridge({ again: async () => ({ ok: false, code: 'not_found', message: 'That answer is no longer stored.' }) });
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done() });
    await flushPromises();
    await qa('ask-again')[0].trigger('click');
    await flushPromises();
    expect(q('ask-error').text()).toContain('That answer is no longer stored.');
  });
});

describe('Semantic markers and thinking steps (SEMRET-008, FR-103)', () => {
  it('marks citations from the semantic leg with mdi-vector-link "Found by meaning"', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done() });
    await flushPromises();
    const cites = qa('ask-cite');
    expect(cites).toHaveLength(2);
    const marker = q('ask-semantic-marker', cites[0]);
    expect(marker.exists()).toBe(true);
    expect(marker.classes()).toContain('mdi-vector-link');
    expect(marker.attributes('title')).toBe('Found by meaning');
    expect(q('ask-semantic-marker', cites[1]).exists()).toBe(false);
  });

  it('marks snippets from the semantic leg', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'done', result: done() });
    await flushPromises();
    const snippets = qa('ask-snippet');
    expect(snippets).toHaveLength(2);
    expect(snippets[0].text()).toContain('payments.js');
    const marker = q('ask-semantic-marker', snippets[0]);
    expect(marker.classes()).toContain('mdi-vector-link');
    expect(marker.attributes('title')).toBe('Found by meaning');
    expect(q('ask-semantic-marker', snippets[1]).exists()).toBe(false);
  });

  it('marks history citations stored with a semantic leg', async () => {
    const history = [{ id: 3, question: 'q', answerMd: 'x', provider: 'embedded', model: M3B.id, retrievalMode: 'hybrid', citations: [{ ...SEMANTIC_CITE, leg: 'lexical+semantic' }] }];
    makeBridge({ history });
    await mountAsk();
    expect(q('ask-semantic-marker', q('ask-cite')).exists()).toBe(true);
  });

  it('shows "Searched by meaning: N matches" as a thinking step', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where do we retry failed payments?');
    b.emit({ requestId: 'r1', type: 'node', node: 'semanticRetrieve', step: 'searched_by_meaning', matches: 5, label: 'Searched by meaning: 5 matches', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
    await flushPromises();
    const labels = qa('ask-step').map((s) => s.text());
    expect(labels).toEqual(['Searched by meaning: 5 matches', 'Searching the code index']);
  });

  it('shows the lexical-fallback notice when emitted, and keeps it on the answer', async () => {
    const b = makeBridge();
    await mountAsk();
    await seg('semantic').trigger('click');
    await askQuestion('Where do we retry failed payments?');
    const label = "Semantic search isn't available: this snapshot has not been embedded yet. Searching by words (Lexical) instead.";
    b.emit({ requestId: 'r1', type: 'node', node: 'routeRetrieval', step: 'lexical_fallback', requestedMode: 'semantic', reason: 'no_vectors', label, attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
    await flushPromises();
    expect(qa('ask-step')[0].text()).toBe(label);
    b.emit({ requestId: 'r1', type: 'done', result: done({ retrievalMode: 'lexical' }) });
    await flushPromises();
    expect(q('ask-fallback').text()).toBe(label);
  });
});
