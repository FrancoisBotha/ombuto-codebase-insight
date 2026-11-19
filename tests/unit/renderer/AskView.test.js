// @vitest-environment happy-dom
// ASK-009 (epic 10 FR-064, FR-065, NFR-016): Ask the Codebase on real data.
// The model pill, starters, thinking steps from the graph's node events,
// streamed answer text, Stop, follow-ups, history on reopen, AI-block answers
// as sanitised Markdown, citation chips into the preview pane (invalid ones
// struck through), the grounding footer, the three error states, and no
// Prototype banner or sample data. The preload bridge is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true, minRamMb: 8192, recommended: true };
const M15 = { id: 'qwen2.5-coder-1.5b-instruct-q4_k_m', name: 'Qwen2.5-Coder 1.5B Instruct (Q4_K_M)', sizeBytes: 1117320768, default: false, state: 'not_downloaded', active: false, minRamMb: 4096, recommended: true };

const FILE = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

function makeBridge({ history = [], models = [M3B, M15], settings = {}, start } = {}) {
  let askListeners = [];
  let dlListeners = [];
  const b = {
    emit: (ev) => askListeners.forEach((l) => l(ev)),
    emitDownload: (ev) => dlListeners.forEach((l) => l(ev)),
    ask: {
      start: vi.fn(start ?? (async () => ({ ok: true, requestId: 'r1' }))),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => history),
      onEvent: vi.fn((cb) => { askListeners.push(cb); return () => { askListeners = askListeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 16 * 1024 ** 3, activeModelId: models.find((m) => m.active)?.id ?? M3B.id, models: models.map((m) => ({ ...m })) })),
      download: vi.fn(async (id) => ({ ok: true, modelId: id, started: true })),
      cancel: vi.fn(async () => true),
      select: vi.fn(async (id) => ({ ok: true, activeModelId: id })),
      onDownloadEvent: vi.fn((cb) => { dlListeners.push(cb); return () => { dlListeners = dlListeners.filter((l) => l !== cb); }; }),
    },
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'embedded', badge: 'Local · Embedded', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false, ...settings })),
    },
    files: {
      content: vi.fn(async (p) => ({ path: p, language: 'javascript', lines: 60, isBinary: false, content: FILE })),
    },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = {
  name: 'CodeView',
  props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'],
  template: '<pre class="code-stub" :data-hl-a="hlA" :data-hl-b="hlB">{{ code }}</pre>',
};

let pinia;
let wrapper;

async function mountAsk() {
  wrapper = mount(AskView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } },
  });
  await flushPromises();
  return wrapper;
}

const q = (sel) => wrapper.find(`[data-test="${sel}"]`);
const qa = (sel) => wrapper.findAll(`[data-test="${sel}"]`);

async function askQuestion(text) {
  await q('ask-input').setValue(text);
  await q('ask-send').trigger('click');
  await flushPromises();
}

const DONE = {
  status: 'done', answerId: 7, question: 'Where is auth handled?', commitSha: 'a'.repeat(40),
  answer: 'Auth is in **session.js** [src/auth/session.js:14-23].',
  citations: [
    { ordinal: 1, path: 'src/auth/session.js', blobSha: 'b1', startLine: 14, endLine: 23, isValid: true },
    { ordinal: 2, path: 'src/ghost.js', blobSha: null, startLine: 900, endLine: 950, isValid: false },
  ],
  provider: 'embedded', model: M3B.id, attempts: 1, snippets: [], filesRead: 4, linesRead: 41,
};

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('Ask the Codebase on real data (ASK-009)', () => {
  it('deletes mock/screens/ask.js, drops its exports and the Prototype banner', async () => {
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/ask.js'))).toBe(false);
    const seam = fs.readFileSync(path.join(ROOT, 'src/renderer/data/insightData.js'), 'utf8');
    expect(seam).not.toMatch(/mock\/screens\/ask/);
    for (const name of Object.keys(data)) expect(name.startsWith('ASK_'), name).toBe(false);
    const view = fs.readFileSync(path.join(ROOT, 'src/renderer/views/AskView.vue'), 'utf8');
    expect(view).not.toMatch(/OmPrototypeBanner|\bSNIPS\b|\bCITES\b|\bANSWER2?\b|\bSTARTERS\b|OR_DEF/);
    makeBridge();
    await mountAsk();
    expect(wrapper.findAll('.om-prototype-banner')).toHaveLength(0);
  });

  it('shows the model pill for the active provider and six starter questions', async () => {
    makeBridge();
    await mountAsk();
    expect(q('ask-model-pill').text()).toContain('Qwen2.5-Coder 3B · Local · Embedded');
    expect(qa('ask-starter')).toHaveLength(6);
  });

  it('shows the Ollama model in the pill when Ollama is active', async () => {
    makeBridge({ settings: { activeProvider: 'ollama', badge: 'Local · Ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:7b' } } });
    await mountAsk();
    expect(q('ask-model-pill').text()).toContain('qwen2.5-coder:7b · Local · Ollama');
  });

  it('a starter asks at once; node events show as thinking steps and tokens stream in', async () => {
    const b = makeBridge();
    await mountAsk();
    await qa('ask-starter')[0].trigger('click');
    await flushPromises();
    expect(b.ask.start).toHaveBeenCalledTimes(1);
    const question = b.ask.start.mock.calls[0][0].question;
    expect(qa('ask-user').at(-1).text()).toBe(question);

    b.emit({ requestId: 'r1', type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'buildPrompt', step: 'prompting', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'generate', step: 'generating', attempt: 1 });
    await flushPromises();
    const steps = qa('ask-step');
    expect(steps).toHaveLength(3);
    expect(steps[0].attributes('data-state')).toBe('done');
    expect(steps[2].attributes('data-state')).toBe('active');

    b.emit({ requestId: 'r1', type: 'token', token: 'Auth is ', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'token', token: 'in session.js', attempt: 1 });
    await flushPromises();
    expect(q('ask-answer').text()).toContain('Auth is in session.js');
    // Events for another request are ignored.
    b.emit({ requestId: 'other', type: 'token', token: 'XXXX', attempt: 1 });
    await flushPromises();
    expect(q('ask-answer').text()).not.toContain('XXXX');
  });

  it("shows 'Loading model' as its own step, done before 'Writing answer' starts (ASK-012)", async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where is auth handled?');
    b.emit({ requestId: 'r1', type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'buildPrompt', step: 'prompting', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'loadModel', step: 'loading', attempt: 1 });
    await flushPromises();
    let steps = qa('ask-step');
    expect(steps.map((s) => s.text())).toEqual(['Searching the code index', 'Building the prompt from the matching snippets', 'Loading model']);
    expect(steps[2].attributes('data-state')).toBe('active');

    b.emit({ requestId: 'r1', type: 'node', node: 'generate', step: 'generating', attempt: 1 });
    await flushPromises();
    steps = qa('ask-step');
    expect(steps.map((s) => s.text())).toEqual([
      'Searching the code index', 'Building the prompt from the matching snippets', 'Loading model', 'Writing answer',
    ]);
    expect(steps[2].attributes('data-state')).toBe('done');
    expect(steps[3].attributes('data-state')).toBe('active');
  });

  it('Stop cancels the running Ask, and the partial answer is marked stopped', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where is auth handled?');
    expect(q('ask-send').exists()).toBe(false);
    b.emit({ requestId: 'r1', type: 'token', token: 'Partial', attempt: 1 });
    await flushPromises();
    await q('ask-stop').trigger('click');
    await flushPromises();
    expect(b.ask.cancel).toHaveBeenCalledWith('r1');
    b.emit({ requestId: 'r1', type: 'cancelled' });
    await flushPromises();
    expect(q('ask-answer').text()).toContain('Partial');
    expect(q('ask-answer').text()).toMatch(/stopped/i);
    expect(q('ask-send').exists()).toBe(true);
  });

  it('a finished answer is an AI block with Markdown, citation chips, the grounding footer and follow-ups', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where is auth handled?');
    b.emit({ requestId: 'r1', type: 'token', token: 'draft', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'done', result: DONE });
    await flushPromises();
    const ans = q('ask-answer');
    expect(ans.attributes('data-ai')).toBeDefined();
    expect(ans.attributes('style')).toMatch(/dashed/);
    expect(ans.find('.mdi-creation').exists()).toBe(true);
    expect(ans.text()).toMatch(/verify before acting/i);
    expect(ans.find('strong').text()).toBe('session.js');
    expect(q('ask-thinking').exists()).toBe(false);
    expect(q('ask-footer').text()).toContain('Grounded in 4 files · 41 lines read');

    const chips = qa('ask-cite');
    expect(chips).toHaveLength(2);
    expect(chips[0].text()).toContain('session.js:14–23');
    expect(chips[0].attributes('data-valid')).toBe('true');
    expect(chips[1].attributes('data-valid')).toBe('false');
    expect(chips[1].attributes('title')).toBe('lines not found');
    expect(chips[1].attributes('style')).toMatch(/line-through/);

    const fu = qa('ask-followup');
    expect(fu.length).toBeGreaterThan(0);
    await fu[0].trigger('click');
    await flushPromises();
    expect(b.ask.start).toHaveBeenCalledTimes(2);
    expect(b.ask.start.mock.calls[1][0].question).toBe(fu[0].text());
  });

  it('a citation chip opens the cited lines highlighted in the preview; an invalid chip does not', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Where is auth handled?');
    b.emit({ requestId: 'r1', type: 'done', result: DONE });
    await flushPromises();
    // The first valid citation is previewed automatically.
    expect(b.files.content).toHaveBeenCalledWith('src/auth/session.js');
    const cv = wrapper.findComponent(CodeViewStub);
    expect(cv.exists()).toBe(true);
    expect(cv.props('hlA')).toBe(14);
    expect(cv.props('hlB')).toBe(23);
    expect(cv.props('code')).toBe(FILE);
    expect(q('ask-preview-path').text()).toBe('src/auth/session.js');
    expect(q('ask-preview-range').text()).toBe('lines 14–23');

    b.files.content.mockClear();
    await qa('ask-cite')[1].trigger('click');
    await flushPromises();
    expect(b.files.content).not.toHaveBeenCalled();
    expect(q('ask-preview-path').text()).toBe('src/auth/session.js');
  });

  it('a stored retry replaces the first attempt text', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Q');
    b.emit({ requestId: 'r1', type: 'token', token: 'first try', attempt: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'retry', step: 'retrying', attempt: 2 });
    b.emit({ requestId: 'r1', type: 'token', token: 'second', attempt: 2 });
    await flushPromises();
    expect(q('ask-answer').text()).toContain('second');
    expect(q('ask-answer').text()).not.toContain('first try');
  });

  it('reloads previous answers when Ask is reopened (FR-064)', async () => {
    const history = [
      { id: 2, question: 'Second question?', answerMd: 'Second answer', provider: 'embedded', model: M3B.id, createdAt: 20,
        citations: [{ ordinal: 1, path: 'src/b.js', startLine: 1, endLine: 5, isValid: true }] },
      { id: 1, question: 'First question?', answerMd: 'First answer', provider: 'embedded', model: M3B.id, createdAt: 10, citations: [] },
    ];
    const b = makeBridge({ history });
    await mountAsk();
    expect(b.ask.history).toHaveBeenCalled();
    expect(qa('ask-user').map((u) => u.text())).toEqual(['First question?', 'Second question?']);
    const answers = qa('ask-answer');
    expect(answers).toHaveLength(2);
    expect(answers[1].text()).toContain('Second answer');
    expect(qa('ask-starter')).toHaveLength(0);
    expect(answers[1].find('[data-test="ask-footer"]').text()).toContain('Grounded in 1 file · 5 lines read');

    wrapper.unmount();
    wrapper = null;
    await mountAsk();
    expect(qa('ask-answer')).toHaveLength(2);
  });

  it('renders an HTML / script answer as inert text (NFR-016)', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('xss?');
    const evil = '<script>window.__askPwned = 1</script><img src=x onerror="window.__askPwned = 1"> [link](javascript:alert(1)) `<b>code</b>`';
    b.emit({ requestId: 'r1', type: 'done', result: { ...DONE, answer: evil, citations: [] } });
    await flushPromises();
    const ans = q('ask-answer');
    expect(ans.element.querySelectorAll('script, img, a, b, iframe')).toHaveLength(0);
    const attrs = [...ans.element.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.name));
    expect(attrs.filter((a) => /^on|^href$|^src$/i.test(a))).toEqual([]);
    expect(ans.text()).toContain('<script>window.__askPwned = 1</script>');
    expect(ans.text()).toContain('<b>code</b>');
    expect(window.__askPwned).toBeUndefined();
  });

  it('no model downloaded: offers "Download Qwen2.5-Coder 3B (≈2 GB)" inline and downloads it', async () => {
    const b = makeBridge({ models: [{ ...M3B, state: 'not_downloaded' }, M15] });
    await mountAsk();
    const dl = q('ask-download');
    expect(dl.exists()).toBe(true);
    expect(dl.text()).toContain('Download Qwen2.5-Coder 3B (≈2 GB)');
    await dl.trigger('click');
    await flushPromises();
    expect(b.models.download).toHaveBeenCalledWith(M3B.id);
    b.emitDownload({ type: 'progress', modelId: M3B.id, receivedBytes: 1052466400, totalBytes: 2104932800 });
    await flushPromises();
    expect(q('ask-download-progress').text()).toContain('50%');
    b.models.list.mockResolvedValue({ activeModelId: M3B.id, models: [M3B, M15] });
    b.emitDownload({ type: 'done', modelId: M3B.id, state: 'ready' });
    await flushPromises();
    expect(q('ask-download').exists()).toBe(false);
  });

  it('no model downloaded is also shown when Ask start refuses with model_not_downloaded', async () => {
    makeBridge({ start: async () => ({ ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.' }) });
    await mountAsk();
    await askQuestion('Q');
    expect(q('ask-error').attributes('data-kind')).toBe('no_model');
    expect(q('ask-download').text()).toContain('Download Qwen2.5-Coder 3B (≈2 GB)');
  });

  it.each([
    ['load_failed', 'The model could not be loaded.'],
    ['oom', 'The inference host ran out of memory.'],
  ])('model failed to load (%s): suggests the 1.5B model and switches to it', async (code, message) => {
    const b = makeBridge({ models: [M3B, { ...M15, state: 'ready' }] });
    await mountAsk();
    await askQuestion('Q');
    b.emit({ requestId: 'r1', type: 'error', error: { code, message } });
    await flushPromises();
    const err = q('ask-error');
    expect(['load_failed', 'oom']).toContain(err.attributes('data-kind'));
    expect(err.text()).toContain('Qwen2.5-Coder 1.5B');
    await q('ask-use-smaller').trigger('click');
    await flushPromises();
    expect(b.models.select).toHaveBeenCalledWith(M15.id);
  });

  it('the smaller-model suggestion downloads the 1.5B model first when it is missing', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('Q');
    b.emit({ requestId: 'r1', type: 'error', error: { code: 'oom', message: 'Out of memory' } });
    await flushPromises();
    await q('ask-use-smaller').trigger('click');
    await flushPromises();
    expect(b.models.download).toHaveBeenCalledWith(M15.id);
    b.emitDownload({ type: 'done', modelId: M15.id, state: 'ready' });
    await flushPromises();
    expect(b.models.select).toHaveBeenCalledWith(M15.id);
  });

  it("Ollama isn't responding: Retry re-asks and LLM Settings opens the Ollama pane", async () => {
    const b = makeBridge({ settings: { activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama3' } } });
    await mountAsk();
    await askQuestion('Where is auth?');
    b.emit({ requestId: 'r1', type: 'error', error: { code: 'not_reachable', message: "Ollama isn't responding at http://127.0.0.1:11434." } });
    await flushPromises();
    const err = q('ask-error');
    expect(err.attributes('data-kind')).toBe('ollama');
    expect(err.text()).toContain('Ollama isn’t responding');
    await q('ask-retry').trigger('click');
    await flushPromises();
    expect(b.ask.start).toHaveBeenCalledTimes(2);
    expect(b.ask.start.mock.calls[1][0].question).toBe('Where is auth?');

    b.emit({ requestId: 'r1', type: 'error', error: { code: 'not_reachable', message: 'x' } });
    await flushPromises();
    await q('ask-settings').trigger('click');
    const store = useInsightStore();
    expect(store.state.screen).toBe('settings');
    expect(store.state.ptab).toBe('ollama');
  });
});

describe('Ask pre-filled for a file (FR-066)', () => {
  it('opens with the question pre-filled and scoped to the file; sending passes the scope', async () => {
    const b = makeBridge();
    const store = useInsightStore();
    store.askAbout('src/billing/invoice.ts');
    expect(store.state.screen).toBe('ask');
    await mountAsk();
    const input = q('ask-input').element.value;
    expect(input).toContain('src/billing/invoice.ts');
    expect(q('ask-scope').text()).toContain('src/billing/invoice.ts');
    await q('ask-send').trigger('click');
    await flushPromises();
    expect(b.ask.start).toHaveBeenCalledWith({ question: input, scope: { path: 'src/billing/invoice.ts' } });
  });

  it('the scope can be cleared before sending', async () => {
    const b = makeBridge();
    useInsightStore().askAbout('src/a.js');
    await mountAsk();
    await q('ask-scope-clear').trigger('click');
    expect(q('ask-scope').exists()).toBe(false);
    await q('ask-send').trigger('click');
    await flushPromises();
    expect(b.ask.start.mock.calls[0][0].scope).toBeUndefined();
  });
});
