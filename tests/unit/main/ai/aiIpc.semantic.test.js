// SEMRET-006 (FR-100, FR-104): the semantic search IPC handlers. Settings →
// Analysis → Semantic search (on/off, default retrieval mode), the retrieval
// modes available for the open repo with a reason for each unavailable one,
// the effective default mode, the Ask retrievalMode override, "Ask again
// with…" and the embedding model's download state in MODELS_LIST. Every
// service is a stub; tests/unit/main/ai/askAgain.test.js runs the real graph.
import { describe, it, expect, vi } from 'vitest';
import { createAiHandlers, RETRIEVAL_MODE_UNAVAILABLE } from '../../../../src/main/ai/aiIpc.js';

const MODELS_DIR = 'C:\\Users\\me\\AppData\\Roaming\\insight\\models';
const REPO = { repoId: 'repo-1', path: 'C:\\code\\secret-repo', headSha: 'a'.repeat(40) };
const EMBED_ID = 'jina-embeddings-v2-base-code-q8_0';

const CHAT = {
  id: 'big',
  name: 'Big',
  default: true,
  filename: 'big.gguf',
  url: 'https://huggingface.co/x/big.gguf',
  sizeBytes: 200,
  sha256: 'c'.repeat(64),
  licence: 'Qwen',
  minRamMb: 4096,
  contextLength: 32768,
  kind: 'chat',
};
const EMBEDDING = {
  id: EMBED_ID,
  name: 'Jina Embeddings v2 Base Code',
  default: true,
  filename: 'jina-embeddings-v2-base-code-q8_0.gguf',
  url: 'https://huggingface.co/x/jina.gguf',
  sizeBytes: 172869280,
  sha256: 'd'.repeat(64),
  licence: 'Apache-2.0',
  dimensions: 768,
  kind: 'embedding',
};
const REGISTRY = { models: [CHAT], embeddingModels: [EMBEDDING] };

function fakeSender(id = 1) {
  const sender = { id, sent: [], send: vi.fn((channel, payload) => sender.sent.push([channel, payload])), isDestroyed: () => false, once: vi.fn() };
  return sender;
}

function makeModelStore() {
  const states = { big: 'ready', [EMBED_ID]: 'ready' };
  return {
    registry: REGISTRY,
    states,
    listModels: () => [{ ...CHAT, state: states.big, downloadedBytes: 0, active: true }],
    listEmbeddingModels: () => [{ ...EMBEDDING, state: states[EMBED_ID], downloadedBytes: 0, active: true }],
    getEmbeddingModel: () => ({ ...EMBEDDING, state: states[EMBED_ID], downloadedBytes: 0, active: true, path: `${MODELS_DIR}\\jina.gguf` }),
    getActiveModelId: () => 'big',
    setActiveModelId: vi.fn(),
    getState: (id) => states[id],
    download: vi.fn(),
    cancel: vi.fn(() => true),
    delete: vi.fn(),
  };
}

function makeSettings(initial = {}) {
  const s = { semanticSearch: true, defaultRetrievalMode: null, ...initial };
  return {
    s,
    getSemanticSearch: () => s.semanticSearch,
    setSemanticSearch: vi.fn((v) => {
      if (typeof v !== 'boolean') throw new TypeError('semantic search must be true or false');
      return (s.semanticSearch = v);
    }),
    getDefaultRetrievalMode: () => s.defaultRetrievalMode,
    setDefaultRetrievalMode: vi.fn((v) => {
      if (v !== null && !['lexical', 'semantic', 'hybrid'].includes(v)) throw new TypeError('bad mode');
      return (s.defaultRetrievalMode = v);
    }),
  };
}

function setup({ settings = makeSettings(), vectors = 12, repo = REPO, answers = {}, ...overrides } = {}) {
  const modelStore = makeModelStore();
  const providerSettings = {
    getActiveProvider: () => 'embedded',
    getOllamaConfig: () => ({ endpoint: 'http://127.0.0.1:11434', model: '' }),
    getOllamaModel: () => '',
    getCpuOnly: () => false,
  };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'big', badge: 'Local · Embedded' }), generate: vi.fn(), status: vi.fn() };
  const ollama = { describe: () => ({}), generate: vi.fn(), test: vi.fn() };
  const runs = [];
  const runAsk = vi.fn(async (opts) => {
    runs.push(opts);
    return { status: 'done', answerId: 99, question: opts.question, retrievalMode: opts.retrievalMode ?? 'lexical', citations: [], snippets: [] };
  });
  const embed = vi.fn(async (texts) => texts.map(() => new Float32Array(768)));
  const countVectors = vi.fn(() => vectors);
  const readAnswer = vi.fn((id) => answers[id] ?? null);
  const deps = {
    modelStore,
    modelsDir: MODELS_DIR,
    providerSettings,
    providers: { embedded, ollama },
    totalMemBytes: 16 * 1024 ** 3,
    currentRepo: () => repo,
    openAskDb: vi.fn(() => ({ close: vi.fn(), open: true })),
    readHistory: vi.fn(() => []),
    runAsk,
    tokenBudget: () => 3000,
    defer: (fn) => fn(),
    settings,
    embed,
    countVectors,
    readAnswer,
    ...overrides,
  };
  return { handlers: createAiHandlers(deps), deps, modelStore, settings, runs, runAsk, embed, countVectors, readAnswer };
}

const flush = () => new Promise((r) => setImmediate(r));

describe("settings: 'semantic search enabled' and 'default retrieval mode' (AC1)", () => {
  it('reads and saves the semantic search switch through the settings store', () => {
    const { handlers, settings } = setup({ settings: makeSettings({ semanticSearch: false }) });
    expect(handlers.semanticSearch()).toBe(false);
    expect(handlers.setSemanticSearch(true)).toBe(true);
    expect(settings.setSemanticSearch).toHaveBeenCalledWith(true);
    expect(handlers.semanticSearch()).toBe(true);
  });

  it('refuses a non-boolean switch without saving it', () => {
    const { handlers, settings } = setup();
    expect(handlers.setSemanticSearch('yes')).toMatchObject({ ok: false, code: 'bad_request' });
    expect(settings.setSemanticSearch).not.toHaveBeenCalled();
  });

  it('reads and saves the default retrieval mode (null = automatic)', () => {
    const { handlers, settings } = setup();
    expect(handlers.defaultRetrievalMode()).toBeNull();
    for (const mode of ['lexical', 'semantic', 'hybrid']) {
      expect(handlers.setDefaultRetrievalMode(mode)).toBe(mode);
      expect(handlers.defaultRetrievalMode()).toBe(mode);
    }
    expect(handlers.setDefaultRetrievalMode(null)).toBeNull();
    expect(settings.s.defaultRetrievalMode).toBeNull();
  });

  it('refuses an unknown mode without saving it', () => {
    const { handlers, settings } = setup();
    expect(handlers.setDefaultRetrievalMode('fuzzy')).toMatchObject({ ok: false, code: 'bad_request' });
    expect(settings.setDefaultRetrievalMode).not.toHaveBeenCalled();
  });
});

describe('mode availability for the open repo (AC2)', () => {
  it('with the model downloaded and vectors present every mode is available', () => {
    const { handlers, countVectors } = setup();
    const a = handlers.retrievalModes();
    expect(a).toMatchObject({
      repoOpen: true,
      semanticSearchEnabled: true,
      modelDownloaded: true,
      vectorsPresent: true,
      embeddingModel: { id: EMBED_ID, name: EMBEDDING.name, state: 'ready' },
      modes: {
        lexical: { available: true, reason: null },
        semantic: { available: true, reason: null },
        hybrid: { available: true, reason: null },
      },
    });
    expect(countVectors).toHaveBeenCalledWith(REPO, EMBED_ID);
  });

  it('without the model: modelDownloaded false and a reason on semantic and hybrid; lexical stays available', () => {
    const { handlers, modelStore, countVectors } = setup();
    modelStore.states[EMBED_ID] = 'not_downloaded';
    const a = handlers.retrievalModes();
    expect(a.modelDownloaded).toBe(false);
    expect(a.vectorsPresent).toBe(false);
    expect(countVectors).not.toHaveBeenCalled();
    expect(a.modes.lexical).toEqual({ available: true, reason: null });
    for (const m of ['semantic', 'hybrid']) expect(a.modes[m]).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.no_model });
  });

  it('without vectors for this snapshot: vectorsPresent false with the no-vectors reason', () => {
    const a = setup({ vectors: 0 }).handlers.retrievalModes();
    expect(a.modelDownloaded).toBe(true);
    expect(a.vectorsPresent).toBe(false);
    for (const m of ['semantic', 'hybrid']) expect(a.modes[m]).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.no_vectors });
  });

  it('with semantic search off: semantic and hybrid say so', () => {
    const a = setup({ settings: makeSettings({ semanticSearch: false }) }).handlers.retrievalModes();
    expect(a.semanticSearchEnabled).toBe(false);
    for (const m of ['semantic', 'hybrid']) expect(a.modes[m]).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.disabled });
  });

  it('with no repo open: no vectors, and semantic and hybrid say to open one', () => {
    const a = setup({ repo: null }).handlers.retrievalModes();
    expect(a.repoOpen).toBe(false);
    expect(a.vectorsPresent).toBe(false);
    for (const m of ['semantic', 'hybrid']) expect(a.modes[m]).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.no_repo });
  });

  it('a failing vector count reads as no vectors', () => {
    const a = setup({ countVectors: () => { throw new Error('no db'); } }).handlers.retrievalModes();
    expect(a.vectorsPresent).toBe(false);
    expect(a.modes.semantic.available).toBe(false);
  });

  it('every reason is a non-empty string', () => {
    for (const reason of Object.values(RETRIEVAL_MODE_UNAVAILABLE)) expect(reason).toMatch(/\S/);
  });
});

describe('the effective default mode (AC3)', () => {
  const effective = (opts, mutate) => {
    const t = setup(opts);
    mutate?.(t);
    return t.handlers.retrievalModes();
  };

  it('is the saved default when that mode is available', () => {
    for (const mode of ['lexical', 'semantic', 'hybrid']) {
      const a = effective({ settings: makeSettings({ defaultRetrievalMode: mode }) });
      expect(a.savedDefaultMode).toBe(mode);
      expect(a.defaultMode).toBe(mode);
    }
  });

  it('is hybrid when nothing is saved and the model and vectors exist', () => {
    expect(effective().defaultMode).toBe('hybrid');
  });

  it('is lexical when the model is missing, whatever is saved', () => {
    for (const saved of [null, 'semantic', 'hybrid']) {
      const a = effective({ settings: makeSettings({ defaultRetrievalMode: saved }) }, (t) => (t.modelStore.states[EMBED_ID] = 'not_downloaded'));
      expect(a.defaultMode).toBe('lexical');
    }
  });

  it('is lexical without vectors, and with semantic search off', () => {
    expect(effective({ vectors: 0 }).defaultMode).toBe('lexical');
    expect(effective({ settings: makeSettings({ semanticSearch: false, defaultRetrievalMode: 'hybrid' }) }).defaultMode).toBe('lexical');
  });
});

describe('Ask: the retrievalMode override (AC4)', () => {
  it('passes the override and the embedding model to the graph', async () => {
    const { handlers, runs, embed } = setup();
    const res = handlers.startAsk(fakeSender(), { question: 'Where is billing retried?', retrievalMode: 'semantic' });
    expect(res).toMatchObject({ ok: true, retrievalMode: 'semantic' });
    await flush();
    expect(runs).toHaveLength(1);
    expect(runs[0].retrievalMode).toBe('semantic');
    expect(runs[0].semantic.modelId).toBe(EMBED_ID);
    await runs[0].semantic.embed(['q']);
    expect(embed).toHaveBeenCalledWith(['q']);
  });

  it('without an override uses the effective default mode', async () => {
    const t1 = setup();
    t1.handlers.startAsk(fakeSender(), { question: 'q?' });
    await flush();
    expect(t1.runs[0].retrievalMode).toBe('hybrid');

    const t2 = setup({ vectors: 0 });
    t2.handlers.startAsk(fakeSender(), { question: 'q?' });
    await flush();
    expect(t2.runs[0].retrievalMode).toBe('lexical');

    const t3 = setup({ settings: makeSettings({ defaultRetrievalMode: 'lexical' }) });
    t3.handlers.startAsk(fakeSender(), { question: 'q?' });
    await flush();
    expect(t3.runs[0].retrievalMode).toBe('lexical');
  });

  it('refuses an unknown retrieval mode', () => {
    const { handlers, runAsk } = setup();
    expect(handlers.startAsk(fakeSender(), { question: 'q?', retrievalMode: 'fuzzy' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(runAsk).not.toHaveBeenCalled();
  });

  it('gives the graph no embedding model when semantic search is off or the model is missing', async () => {
    const off = setup({ settings: makeSettings({ semanticSearch: false }) });
    off.handlers.startAsk(fakeSender(), { question: 'q?', retrievalMode: 'hybrid' });
    await flush();
    expect(off.runs[0]).toMatchObject({ retrievalMode: 'hybrid', semantic: null });

    const missing = setup();
    missing.modelStore.states[EMBED_ID] = 'not_downloaded';
    missing.handlers.startAsk(fakeSender(), { question: 'q?', retrievalMode: 'semantic' });
    await flush();
    expect(missing.runs[0].semantic).toBeNull();
  });

  it('the done event carries the result with its retrieval mode', async () => {
    const sender = fakeSender();
    const { handlers } = setup();
    const { requestId } = handlers.startAsk(sender, { question: 'q?', retrievalMode: 'hybrid' });
    await flush();
    const done = sender.sent.map(([, p]) => p).find((p) => p.type === 'done');
    expect(done).toMatchObject({ requestId, result: { retrievalMode: 'hybrid' } });
  });
});

describe("'Ask again' in another mode (AC5)", () => {
  const STORED = { id: 7, question: 'How are sessions created?', retrievalMode: 'lexical', citations: [] };

  it("re-runs a stored answer's question in the given mode and returns a new request", async () => {
    const { handlers, runs, readAnswer } = setup({ answers: { 7: STORED } });
    const res = handlers.askAgain(fakeSender(), { answerId: 7, retrievalMode: 'semantic' });
    expect(res).toMatchObject({ ok: true, sourceAnswerId: 7, retrievalMode: 'semantic' });
    expect(typeof res.requestId).toBe('string');
    expect(readAnswer).toHaveBeenCalledWith(7);
    await flush();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ question: STORED.question, retrievalMode: 'semantic' });
    expect(STORED).toEqual({ id: 7, question: 'How are sessions created?', retrievalMode: 'lexical', citations: [] });
  });

  it('refuses an unknown answer, a bad mode, a missing mode and no repo', () => {
    expect(setup().handlers.askAgain(fakeSender(), { answerId: 8, retrievalMode: 'semantic' })).toMatchObject({ ok: false, code: 'not_found' });
    const t = setup({ answers: { 7: STORED } });
    expect(t.handlers.askAgain(fakeSender(), { answerId: 7, retrievalMode: 'fuzzy' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(t.handlers.askAgain(fakeSender(), { answerId: 7 })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(t.handlers.askAgain(fakeSender(), { answerId: 'x', retrievalMode: 'lexical' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(t.handlers.askAgain(fakeSender(), null)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(setup({ repo: null, answers: { 7: STORED } }).handlers.askAgain(fakeSender(), { answerId: 7, retrievalMode: 'lexical' })).toMatchObject({
      ok: false,
      code: 'no_repo',
    });
    expect(t.runAsk).not.toHaveBeenCalled();
  });
});

describe("the embedding model's download state in MODELS_LIST (AC6)", () => {
  it('lists the embedding models with their state, apart from the chat models, without URL or file name', () => {
    const { handlers, modelStore } = setup();
    modelStore.states[EMBED_ID] = 'not_downloaded';
    const list = handlers.listModels();
    expect(list.models.map((m) => m.id)).toEqual(['big']);
    expect(list.embeddingModels).toHaveLength(1);
    expect(list.embeddingModels[0]).toMatchObject({ id: EMBED_ID, kind: 'embedding', state: 'not_downloaded', sizeBytes: EMBEDDING.sizeBytes, dimensions: 768 });
    expect(list.embeddingModels[0]).not.toHaveProperty('url');
    expect(list.embeddingModels[0]).not.toHaveProperty('filename');
    expect(list.embeddingModels[0]).not.toHaveProperty('path');
  });

  it('downloads the embedding model through the same MODEL_DOWNLOAD handler', () => {
    const { handlers, modelStore } = setup();
    modelStore.download.mockReturnValue(new Promise(() => {}));
    expect(handlers.downloadModel(fakeSender(), EMBED_ID)).toEqual({ ok: true, modelId: EMBED_ID, started: true });
    expect(modelStore.download).toHaveBeenCalledWith(EMBED_ID, expect.any(Object));
  });
});
