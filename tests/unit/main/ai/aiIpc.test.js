// ASK-007: the IPC handlers for models, providers and Ask (epic 10). Pure of
// Electron: main injects the model store, provider settings, providers, the
// open repo and the Ask runner; every service here is a stub. A "sender" is a
// fake webContents (id, send, isDestroyed, once('destroyed')).
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createAiHandlers, DEFAULT_SNIPPET_BUDGET } from '../../../../src/main/ai/aiIpc.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { ANSWER_RESERVE_TOKENS, promptOverheadTokens } from '../../../../src/main/ai/snippetBudget.js';
import { OLLAMA_CONTEXT_SIZE } from '../../../../src/main/ai/providers/ollamaProvider.js';

const MODELS_DIR = 'C:\\Users\\me\\AppData\\Roaming\\insight\\models';
const REPO = { repoId: 'repo-1', path: 'C:\\code\\secret-repo', headSha: 'a'.repeat(40) };
const GIB = 1024 ** 3;

const REGISTRY = {
  models: [
    {
      id: 'small',
      name: 'Small',
      default: false,
      filename: 'small.gguf',
      url: 'https://huggingface.co/x/small.gguf',
      sizeBytes: 100,
      sha256: 'b'.repeat(64),
      licence: 'Apache-2.0',
      minRamMb: 4096,
      contextLength: 32768,
    },
    {
      id: 'big',
      name: 'Big',
      default: true,
      filename: 'big.gguf',
      url: 'https://huggingface.co/x/big.gguf',
      sizeBytes: 200,
      sha256: 'c'.repeat(64),
      licence: 'Qwen',
      minRamMb: 16384,
      contextLength: 32768,
    },
  ],
};

function fakeSender(id = 1) {
  const emitter = new EventEmitter();
  const sender = {
    id,
    sent: [],
    destroyed: false,
    send: vi.fn((channel, payload) => sender.sent.push([channel, payload])),
    isDestroyed: () => sender.destroyed,
    once: (event, fn) => emitter.once(event, fn),
    destroy() {
      sender.destroyed = true;
      emitter.emit('destroyed');
    },
    listenerCount: () => emitter.listenerCount('destroyed'),
  };
  return sender;
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

function makeModelStore() {
  const states = { small: 'not_downloaded', big: 'ready' };
  let active = 'big';
  const downloads = new Map();
  return {
    registry: REGISTRY,
    states,
    downloads,
    listModels: vi.fn(() =>
      REGISTRY.models.map((m) => ({ ...m, state: states[m.id], downloadedBytes: 0, active: m.id === active })),
    ),
    getActiveModelId: () => active,
    setActiveModelId: vi.fn((id) => {
      if (!REGISTRY.models.some((m) => m.id === id)) throw new TypeError(`Unknown model "${id}"`);
      active = id;
      return id;
    }),
    getState: vi.fn((id) => states[id]),
    download: vi.fn((id, { onProgress } = {}) => {
      const d = deferred();
      downloads.set(id, { ...d, onProgress });
      return d.promise;
    }),
    cancel: vi.fn(() => true),
    delete: vi.fn(async (id) => ({ ok: true, modelId: id })),
  };
}

function makeProviderSettings() {
  const s = { active: 'embedded', endpoint: 'http://127.0.0.1:11434', model: '', cpuOnly: false };
  return {
    s,
    getActiveProvider: () => s.active,
    setActiveProvider: vi.fn((v) => {
      if (!['embedded', 'ollama'].includes(v)) throw new TypeError('active provider must be one of embedded, ollama');
      return (s.active = v);
    }),
    getOllamaEndpoint: () => s.endpoint,
    setOllamaEndpoint: vi.fn((v) => (s.endpoint = v)),
    getOllamaModel: () => s.model,
    setOllamaModel: vi.fn((v) => (s.model = v.trim())),
    getOllamaConfig: () => ({ endpoint: s.endpoint, model: s.model }),
    getCpuOnly: () => s.cpuOnly,
    setCpuOnly: vi.fn((v) => (s.cpuOnly = v)),
  };
}

function setup(overrides = {}) {
  const modelStore = makeModelStore();
  const providerSettings = makeProviderSettings();
  const embedded = {
    describe: () => ({ provider: 'embedded', model: modelStore.getActiveModelId(), badge: 'Local · Embedded' }),
    generate: vi.fn(),
    status: vi.fn(async () => ({
      running: true,
      loaded: true,
      modelPath: `${MODELS_DIR}\\big.gguf`,
      gpu: 'vulkan',
      cpuOnly: false,
      contextSize: 4096,
      threads: 8,
      generating: false,
      pid: 4242,
      rssBytes: 123,
    })),
    unload: vi.fn(async () => ({ unloaded: true })),
  };
  const ollama = {
    describe: () => ({ provider: 'ollama', model: providerSettings.getOllamaModel(), badge: 'Local · Ollama' }),
    generate: vi.fn(),
    test: vi.fn(async () => ({ ok: true, status: 'ok', message: 'Connected', models: ['qwen2.5-coder:3b'] })),
  };
  const db = { prepare: vi.fn(), close: vi.fn(), open: true };
  const runs = [];
  const runAsk = vi.fn((opts) => {
    const d = deferred();
    runs.push({ opts, ...d });
    return d.promise;
  });
  const deps = {
    modelStore,
    modelsDir: MODELS_DIR,
    providerSettings,
    providers: { embedded, ollama },
    totalMemBytes: 8 * GIB,
    currentRepo: () => REPO,
    openAskDb: vi.fn(() => db),
    readHistory: vi.fn(() => [{ id: 1, question: 'q', citations: [] }]),
    runAsk,
    defer: (fn) => fn(),
    ...overrides,
  };
  const handlers = createAiHandlers(deps);
  return { handlers, deps, modelStore, providerSettings, embedded, ollama, db, runs, runAsk };
}

const flush = () => new Promise((r) => setImmediate(r));

/** Every string anywhere in a payload. */
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

describe('createAiHandlers', () => {
  it('needs its services', () => {
    expect(() => createAiHandlers()).toThrow(TypeError);
    expect(() => createAiHandlers({ ...setup().deps, modelStore: null })).toThrow(TypeError);
    expect(() => createAiHandlers({ ...setup().deps, providerSettings: null })).toThrow(TypeError);
  });
});

describe('models (AC1)', () => {
  it('lists the registry models with state, active and recommended-for-this-machine, plus the model folder', () => {
    const { handlers } = setup();
    const list = handlers.listModels();
    expect(list.modelsDir).toBe(MODELS_DIR);
    expect(list.totalMemBytes).toBe(8 * GIB);
    expect(list.activeModelId).toBe('big');
    expect(list.models.map((m) => [m.id, m.state, m.active, m.recommended])).toEqual([
      ['small', 'not_downloaded', false, true],
      ['big', 'ready', true, false],
    ]);
    const small = list.models[0];
    expect(small).toMatchObject({ name: 'Small', sizeBytes: 100, licence: 'Apache-2.0', minRamMb: 4096, default: false });
  });

  it('never hands the renderer a download URL or file name', () => {
    const { handlers } = setup();
    for (const m of handlers.listModels().models) {
      expect(m.url).toBeUndefined();
      expect(m.filename).toBeUndefined();
    }
  });

  it('starts a download, streams progress and done to the requesting window only, and returns at once', async () => {
    const { handlers, modelStore } = setup();
    const a = fakeSender(1);
    const b = fakeSender(2);
    const started = handlers.downloadModel(a, 'small');
    expect(started).toEqual({ ok: true, modelId: 'small', started: true });
    const dl = modelStore.downloads.get('small');
    dl.onProgress({ modelId: 'small', receivedBytes: 50, totalBytes: 100 });
    modelStore.states.small = 'ready';
    dl.resolve({ ok: true, modelId: 'small', path: `${MODELS_DIR}\\small.gguf` });
    await flush();
    expect(a.sent).toEqual([
      [IPC.MODEL_DOWNLOAD_EVENT, { type: 'progress', modelId: 'small', receivedBytes: 50, totalBytes: 100 }],
      [IPC.MODEL_DOWNLOAD_EVENT, { type: 'done', modelId: 'small', state: 'ready' }],
    ]);
    expect(b.sent).toEqual([]);
    expect(strings(a.sent).some((s) => s.includes('small.gguf'))).toBe(false);
  });

  it('reports a failed and a cancelled download as error / cancelled events', async () => {
    const { handlers, modelStore } = setup();
    const a = fakeSender(1);
    handlers.downloadModel(a, 'small');
    modelStore.downloads.get('small').resolve({ ok: false, modelId: 'small', code: 'CHECKSUM_MISMATCH', error: 'bad sha' });
    await flush();
    handlers.downloadModel(a, 'big');
    modelStore.downloads.get('big').resolve({ ok: false, modelId: 'big', code: 'CANCELLED', error: 'cancelled' });
    await flush();
    expect(a.sent.map(([, p]) => p)).toEqual([
      { type: 'error', modelId: 'small', code: 'CHECKSUM_MISMATCH', message: 'bad sha' },
      { type: 'cancelled', modelId: 'big' },
    ]);
  });

  it('a second window asking for a running download joins its stream instead of starting another', async () => {
    const { handlers, modelStore } = setup();
    const a = fakeSender(1);
    const b = fakeSender(2);
    handlers.downloadModel(a, 'small');
    expect(handlers.downloadModel(b, 'small')).toEqual({ ok: true, modelId: 'small', started: false });
    expect(modelStore.download).toHaveBeenCalledTimes(1);
    modelStore.downloads.get('small').onProgress({ modelId: 'small', receivedBytes: 1, totalBytes: 100 });
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(1);
  });

  it('refuses anything that is not a registry id: URLs never reach the downloader (AC5)', () => {
    const { handlers, modelStore } = setup();
    const a = fakeSender(1);
    for (const bad of ['https://evil.example/model.gguf', REGISTRY.models[0].url, '', null, 42, { id: 'small' }, '../small']) {
      const r = handlers.downloadModel(a, bad);
      expect(r.ok).toBe(false);
      expect(r.code).toBe('UNKNOWN_MODEL');
    }
    expect(modelStore.download).not.toHaveBeenCalled();
  });

  it('download passes only the model id and the progress callback to the model store', () => {
    const { handlers, modelStore } = setup();
    handlers.downloadModel(fakeSender(), 'small');
    expect(modelStore.download).toHaveBeenCalledWith('small', { onProgress: expect.any(Function) });
  });

  it('cancels a download', () => {
    const { handlers, modelStore } = setup();
    expect(handlers.cancelDownload('small')).toBe(true);
    expect(modelStore.cancel).toHaveBeenCalledWith('small');
    expect(handlers.cancelDownload('https://huggingface.co/x/small.gguf')).toBe(false);
    expect(modelStore.cancel).toHaveBeenCalledTimes(1);
  });

  it('deletes a model, unloading it first when it is the active model, and never returns a path', async () => {
    const { handlers, modelStore, embedded } = setup();
    await expect(handlers.deleteModel('small')).resolves.toEqual({ ok: true, modelId: 'small' });
    expect(embedded.unload).not.toHaveBeenCalled();
    await expect(handlers.deleteModel('big')).resolves.toEqual({ ok: true, modelId: 'big' });
    expect(embedded.unload).toHaveBeenCalledTimes(1);
    expect(modelStore.delete).toHaveBeenCalledWith('big');
    await expect(handlers.deleteModel('nope')).resolves.toMatchObject({ ok: false, code: 'UNKNOWN_MODEL' });
  });

  it('selects the active model', () => {
    const { handlers, modelStore } = setup();
    expect(handlers.selectModel('small')).toEqual({ ok: true, activeModelId: 'small' });
    expect(modelStore.setActiveModelId).toHaveBeenCalledWith('small');
    expect(handlers.selectModel('nope')).toMatchObject({ ok: false, code: 'UNKNOWN_MODEL' });
  });
});

describe('providers (AC2)', () => {
  it('gets the active provider, its badge, the Ollama settings and cpuOnly', () => {
    const { handlers } = setup();
    expect(handlers.getProviderSettings()).toEqual({
      activeProvider: 'embedded',
      badge: 'Local · Embedded',
      ollama: { endpoint: 'http://127.0.0.1:11434', model: '', remote: false }, // remote: GUARD-005
      cpuOnly: false,
    });
  });

  it('sets the active provider, Ollama endpoint and model, and cpuOnly', () => {
    const { handlers, providerSettings } = setup();
    const r = handlers.setProviderSettings({
      activeProvider: 'ollama',
      ollama: { endpoint: 'localhost:11434', model: ' qwen2.5-coder:3b ' },
      cpuOnly: true,
    });
    expect(providerSettings.setOllamaEndpoint).toHaveBeenCalledWith('localhost:11434');
    expect(r).toEqual({
      ok: true,
      settings: {
        activeProvider: 'ollama',
        badge: 'Local · Ollama',
        ollama: { endpoint: 'localhost:11434', model: 'qwen2.5-coder:3b', remote: false },
        cpuOnly: true,
      },
    });
  });

  it('refuses a non-loopback endpoint and saves nothing from that request (NFR-017)', () => {
    const { handlers, providerSettings } = setup();
    const r = handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://10.0.0.5:11434' } });
    expect(r).toMatchObject({ ok: false, code: 'not_loopback' });
    expect(providerSettings.setActiveProvider).not.toHaveBeenCalled();
    expect(providerSettings.setOllamaEndpoint).not.toHaveBeenCalled();
  });

  it('refuses an unknown provider or a non-boolean cpuOnly without saving', () => {
    const { handlers, providerSettings } = setup();
    expect(handlers.setProviderSettings({ activeProvider: 'openrouter' })).toMatchObject({ ok: false });
    expect(handlers.setProviderSettings({ cpuOnly: 'yes' })).toMatchObject({ ok: false });
    expect(handlers.setProviderSettings(null)).toMatchObject({ ok: false });
    expect(providerSettings.setActiveProvider).not.toHaveBeenCalled();
    expect(providerSettings.setCpuOnly).not.toHaveBeenCalled();
  });

  it('tests the Ollama connection with the saved or a candidate endpoint and model', async () => {
    const { handlers, ollama } = setup();
    await expect(handlers.testProvider()).resolves.toMatchObject({ ok: true, models: ['qwen2.5-coder:3b'] });
    expect(ollama.test).toHaveBeenLastCalledWith({});
    await handlers.testProvider({ endpoint: 'http://localhost:11434', model: 'm', extra: 1 });
    expect(ollama.test).toHaveBeenLastCalledWith({ endpoint: 'http://localhost:11434', model: 'm' });
  });

  it('reports the runtime status: backend in use and cpuOnly, without the model path', async () => {
    const { handlers } = setup();
    const status = await handlers.runtimeStatus();
    expect(status).toEqual({
      activeProvider: 'embedded',
      badge: 'Local · Embedded',
      model: 'big',
      running: true,
      loaded: true,
      loadedModelId: 'big',
      generating: false,
      backend: 'vulkan',
      cpuOnly: false,
      cpuOnlyInUse: false,
      contextSize: 4096,
      threads: 8,
    });
    expect(strings(status).some((s) => s.includes('\\') || s.includes('.gguf'))).toBe(false);
  });

  it('reports backend "cpu" when the host runs on the CPU, and a stopped host as not running', async () => {
    const { handlers, embedded, providerSettings } = setup();
    providerSettings.s.cpuOnly = true;
    embedded.status.mockResolvedValueOnce({ running: true, loaded: true, modelPath: 'x', gpu: false, cpuOnly: true, contextSize: 2048, threads: 4, generating: true });
    await expect(handlers.runtimeStatus()).resolves.toMatchObject({ backend: 'cpu', cpuOnly: true, cpuOnlyInUse: true, generating: true });
    embedded.status.mockResolvedValueOnce({ running: false, loaded: false, modelPath: null, gpu: null, generating: false });
    await expect(handlers.runtimeStatus()).resolves.toMatchObject({ running: false, loaded: false, backend: null, loadedModelId: null });
    embedded.status.mockRejectedValueOnce(new Error(`host died at ${MODELS_DIR}`));
    await expect(handlers.runtimeStatus()).resolves.toMatchObject({ running: false, backend: null });
  });
});

describe('Ask (AC3)', () => {
  it('starts an Ask with the question and optional file scope and returns a request id', async () => {
    const { handlers, runs, db, deps } = setup();
    const r = handlers.startAsk(fakeSender(), { question: '  where is auth?  ', scope: { path: 'src/auth.js', mode: 'restrict' } });
    expect(r.ok).toBe(true);
    expect(typeof r.requestId).toBe('string');
    expect(r.requestId).not.toBe('');
    await flush();
    expect(deps.openAskDb).toHaveBeenCalledWith(REPO);
    expect(runs[0].opts).toMatchObject({
      db,
      question: 'where is auth?',
      commitSha: REPO.headSha,
      tokenBudget: DEFAULT_SNIPPET_BUDGET,
      scope: { path: 'src/auth.js', mode: 'restrict' },
    });
    expect(runs[0].opts.provider.describe().provider).toBe('embedded');
    expect(runs[0].opts.signal).toBeInstanceOf(AbortSignal);
  });

  it("sizes the snippet budget to the embedded host's context and measured throughput (ASK-011)", async () => {
    const { handlers, runs, embedded } = setup();
    embedded.budgetInfo = vi.fn(async () => ({ contextSize: 2048, backend: 'cpu', promptTokensPerSec: 60 }));
    handlers.startAsk(fakeSender(), { question: 'where is auth?' });
    await flush();
    expect(embedded.budgetInfo).toHaveBeenCalled();
    const budget = runs[0].opts.tokenBudget;
    const overhead = promptOverheadTokens('where is auth?');
    expect(budget).toBeGreaterThan(0);
    expect(budget + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(2048);
    expect((budget + overhead) / 60).toBeLessThan(20);
  });

  it("sizes the snippet budget to Ollama's num_ctx (ASK-011)", async () => {
    const { handlers, runs, providerSettings } = setup();
    providerSettings.s.active = 'ollama';
    providerSettings.s.model = 'qwen2.5-coder:3b';
    handlers.startAsk(fakeSender(), { question: 'where is auth?' });
    await flush();
    const budget = runs[0].opts.tokenBudget;
    expect(budget + promptOverheadTokens('where is auth?') + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(OLLAMA_CONTEXT_SIZE);
  });

  describe("the 'Loading model' step (ASK-012)", () => {
    /** An embedded provider whose model isn't resident: load() waits on `loaded`. */
    function coldEmbedded(embedded) {
      const loaded = deferred();
      let resident = false;
      embedded.needsLoad = vi.fn(() => !resident);
      embedded.load = vi.fn(async () => {
        await loaded.promise;
        resident = true;
        return { modelId: 'big', contextSize: 4096 };
      });
      // Like the real provider, budgetInfo loads the model first.
      embedded.budgetInfo = vi.fn(async () => {
        await embedded.load();
        return { contextSize: 4096, backend: 'cpu', promptTokensPerSec: 200 };
      });
      return loaded;
    }

    const steps = (sender) => sender.sent.filter(([, e]) => e.type === 'node').map(([, e]) => e.step);

    it('sends a loading step before the load, then sizes the budget and runs the graph once it is loaded', async () => {
      const { handlers, runs, runAsk, embedded } = setup();
      const loaded = coldEmbedded(embedded);
      const sender = fakeSender();
      const { requestId } = handlers.startAsk(sender, { question: 'where is auth?' });
      await flush();
      expect(sender.sent).toEqual([[IPC.ASK_EVENT, { requestId, type: 'node', node: 'loadModel', step: 'loading', attempt: 1 }]]);
      expect(embedded.load).toHaveBeenCalledTimes(1);
      expect(runAsk).not.toHaveBeenCalled();

      loaded.resolve();
      await flush();
      expect(runAsk).toHaveBeenCalledTimes(1);
      const { onEvent } = runs[0].opts;
      onEvent({ type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
      onEvent({ type: 'node', node: 'buildPrompt', step: 'prompting', attempt: 1 });
      onEvent({ type: 'node', node: 'generate', step: 'generating', attempt: 1 });
      runs[0].resolve({ status: 'done', answerId: 1 });
      await flush();
      const s = steps(sender);
      expect(s.filter((x) => x === 'loading')).toHaveLength(1);
      expect(s.indexOf('loading')).toBeLessThan(s.indexOf('generating'));
      expect(s[0]).toBe('loading');
    });

    it('ends with cancelled, without running the graph, when the Ask is cancelled during the load', async () => {
      const { handlers, runAsk, embedded } = setup();
      const loaded = coldEmbedded(embedded);
      const sender = fakeSender();
      const { requestId } = handlers.startAsk(sender, { question: 'q' });
      await flush();
      handlers.cancelAsk(sender, requestId);
      loaded.resolve();
      await flush();
      expect(runAsk).not.toHaveBeenCalled();
      expect(sender.sent.at(-1)).toEqual([IPC.ASK_EVENT, { requestId, type: 'cancelled' }]);
    });

    it('sends no loading step when the embedded model is already resident', async () => {
      const { handlers, runs, embedded } = setup();
      embedded.needsLoad = vi.fn(() => false);
      embedded.load = vi.fn(async () => ({ modelId: 'big' }));
      const sender = fakeSender();
      handlers.startAsk(sender, { question: 'q' });
      await flush();
      expect(runs).toHaveLength(1);
      expect(embedded.load).not.toHaveBeenCalled();
      runs[0].opts.onEvent({ type: 'node', node: 'generate', step: 'generating', attempt: 1 });
      runs[0].resolve({ status: 'done' });
      await flush();
      expect(steps(sender)).toEqual(['generating']);
    });

    it('sends no loading step for Ollama', async () => {
      const { handlers, runs, providerSettings, embedded } = setup();
      coldEmbedded(embedded);
      providerSettings.s.active = 'ollama';
      providerSettings.s.model = 'qwen2.5-coder:3b';
      const sender = fakeSender();
      handlers.startAsk(sender, { question: 'q' });
      await flush();
      expect(runs).toHaveLength(1);
      expect(embedded.load).not.toHaveBeenCalled();
      runs[0].resolve({ status: 'done' });
      await flush();
      expect(steps(sender)).not.toContain('loading');
    });
  });

  it('gives every Ask a new request id', () => {
    const { handlers, runs } = setup();
    const a = handlers.startAsk(fakeSender(), { question: 'one' });
    runs[0].resolve({ status: 'done' });
    return flush().then(() => {
      const b = handlers.startAsk(fakeSender(), { question: 'two' });
      expect(b.requestId).not.toBe(a.requestId);
    });
  });

  it('streams node, token and done events tagged with the request id, then closes the database', async () => {
    const { handlers, runs, db } = setup();
    const sender = fakeSender();
    const { requestId } = handlers.startAsk(sender, { question: 'q' });
    await flush();
    const { onEvent } = runs[0].opts;
    onEvent({ type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 });
    onEvent({ type: 'token', token: 'Hi', attempt: 1 });
    onEvent({ type: 'done', result: { status: 'done', answerId: 7 } });
    runs[0].resolve({ status: 'done', answerId: 7 });
    await flush();
    expect(sender.sent).toEqual([
      [IPC.ASK_EVENT, { requestId, type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 }],
      [IPC.ASK_EVENT, { requestId, type: 'token', token: 'Hi', attempt: 1 }],
      [IPC.ASK_EVENT, { requestId, type: 'done', result: { status: 'done', answerId: 7 } }],
    ]);
    expect(db.close).toHaveBeenCalled();
  });

  it('streams an error event with the repo path redacted', async () => {
    const { handlers, runs } = setup();
    const sender = fakeSender();
    handlers.startAsk(sender, { question: 'q' });
    await flush();
    runs[0].opts.onEvent({ type: 'error', error: { code: 'ask_failed', message: `no such file ${REPO.path}\\src\\a.js` } });
    runs[0].resolve({ status: 'error' });
    await flush();
    const [, event] = sender.sent.at(-1);
    expect(event).toMatchObject({ type: 'error', error: { code: 'ask_failed' } });
    expect(event.error.message).not.toContain(REPO.path);
  });

  it('turns a runner failure or a database that will not open into an error event', async () => {
    const boom = setup({ runAsk: vi.fn(async () => { throw new Error('bad options'); }) });
    const s1 = fakeSender();
    boom.handlers.startAsk(s1, { question: 'q' });
    await flush();
    expect(s1.sent.at(-1)[1]).toMatchObject({ type: 'error', error: { code: 'ask_failed' } });

    const nodb = setup({ openAskDb: vi.fn(() => { throw new Error('insightDb: no database at C:\\Users\\me\\AppData\\insight.db'); }) });
    const s2 = fakeSender();
    nodb.handlers.startAsk(s2, { question: 'q' });
    await flush();
    const [, event] = s2.sent.at(-1);
    expect(event).toMatchObject({ type: 'error', error: { code: 'no_database' } });
    expect(event.error.message).not.toMatch(/AppData|insight\.db/);
    expect(nodb.runAsk).not.toHaveBeenCalled();
  });

  it('refuses to start without a repo, a question, a valid scope, a downloaded model or an Ollama model', () => {
    expect(setup({ currentRepo: () => null }).handlers.startAsk(fakeSender(), { question: 'q' })).toMatchObject({ ok: false, code: 'no_repo' });
    const { handlers, modelStore, providerSettings } = setup();
    expect(handlers.startAsk(fakeSender(), { question: '   ' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.startAsk(fakeSender(), null)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.startAsk(fakeSender(), { question: 'q', scope: { path: 42 } })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.startAsk(fakeSender(), { question: 'q', scope: { path: 'a.js', mode: 'weird' } })).toMatchObject({ ok: false, code: 'bad_request' });
    modelStore.states.big = 'not_downloaded';
    expect(handlers.startAsk(fakeSender(), { question: 'q' })).toMatchObject({ ok: false, code: 'model_not_downloaded', modelId: 'big' });
    providerSettings.s.active = 'ollama';
    expect(handlers.startAsk(fakeSender(), { question: 'q' })).toMatchObject({ ok: false, code: 'no_ollama_model' });
    providerSettings.s.model = 'qwen2.5-coder:3b';
    expect(handlers.startAsk(fakeSender(), { question: 'q' })).toMatchObject({ ok: true });
  });

  it('uses the Ollama provider when it is active', async () => {
    const { handlers, runs, providerSettings } = setup();
    providerSettings.s.active = 'ollama';
    providerSettings.s.model = 'qwen2.5-coder:3b';
    handlers.startAsk(fakeSender(), { question: 'q' });
    await flush();
    expect(runs[0].opts.provider.describe().provider).toBe('ollama');
  });

  it('runs one Ask at a time', async () => {
    const { handlers, runs } = setup();
    expect(handlers.startAsk(fakeSender(1), { question: 'q' }).ok).toBe(true);
    expect(handlers.startAsk(fakeSender(2), { question: 'q2' })).toMatchObject({ ok: false, code: 'busy' });
    await flush();
    runs[0].resolve({ status: 'done' });
    await flush();
    expect(handlers.startAsk(fakeSender(2), { question: 'q2' }).ok).toBe(true);
  });

  it('cancel aborts the requesting window’s Ask; other windows and unknown ids get false', async () => {
    const { handlers, runs } = setup();
    const owner = fakeSender(1);
    const other = fakeSender(2);
    const { requestId } = handlers.startAsk(owner, { question: 'q' });
    await flush();
    expect(handlers.cancelAsk(other, requestId)).toBe(false);
    expect(runs[0].opts.signal.aborted).toBe(false);
    expect(handlers.cancelAsk(owner, 'nope')).toBe(false);
    expect(handlers.cancelAsk(owner, requestId)).toBe(true);
    expect(runs[0].opts.signal.aborted).toBe(true);
  });

  it('always ends the stream with a terminal event, even when the runner emitted none', async () => {
    const { handlers, runs } = setup();
    const sender = fakeSender();
    const { requestId } = handlers.startAsk(sender, { question: 'q' });
    await flush();
    handlers.cancelAsk(sender, requestId);
    runs[0].resolve({ status: 'cancelled' });
    await flush();
    expect(sender.sent).toEqual([[IPC.ASK_EVENT, { requestId, type: 'cancelled' }]]);
  });

  it('returns the history for the open repo, or null with no repo open', () => {
    const { handlers, deps } = setup();
    expect(handlers.askHistory({ limit: 20 })).toEqual([{ id: 1, question: 'q', citations: [] }]);
    expect(deps.readHistory).toHaveBeenCalledWith({ limit: 20 });
    handlers.askHistory();
    expect(deps.readHistory).toHaveBeenLastCalledWith({});
    expect(setup({ currentRepo: () => null }).handlers.askHistory()).toBeNull();
    expect(setup({ readHistory: () => { throw new Error('no table'); } }).handlers.askHistory()).toEqual([]);
  });
});

describe('event streams are scoped to the window and cleaned up (AC4)', () => {
  it('closing the window cancels its Ask, stops sending to it and frees the slot', async () => {
    const { handlers, runs } = setup();
    const sender = fakeSender(1);
    handlers.startAsk(sender, { question: 'q' });
    await flush();
    sender.destroy();
    expect(runs[0].opts.signal.aborted).toBe(true);
    runs[0].opts.onEvent({ type: 'token', token: 'late' });
    runs[0].resolve({ status: 'cancelled' });
    await flush();
    expect(sender.send).not.toHaveBeenCalled();
    expect(handlers.activeAskCount()).toBe(0);
  });

  it('closing the window detaches it from download progress without cancelling the download', () => {
    const { handlers, modelStore } = setup();
    const a = fakeSender(1);
    const b = fakeSender(2);
    handlers.downloadModel(a, 'small');
    handlers.downloadModel(b, 'small');
    a.destroy();
    modelStore.downloads.get('small').onProgress({ modelId: 'small', receivedBytes: 2, totalBytes: 100 });
    expect(a.send).not.toHaveBeenCalled();
    expect(b.sent).toHaveLength(1);
    expect(modelStore.cancel).not.toHaveBeenCalled();
  });

  it('a finished stream leaves no subscriptions behind', async () => {
    const { handlers, runs, modelStore } = setup();
    const sender = fakeSender(1);
    handlers.startAsk(sender, { question: 'q' });
    handlers.downloadModel(sender, 'small');
    await flush();
    runs[0].resolve({ status: 'done' });
    modelStore.downloads.get('small').resolve({ ok: true, modelId: 'small' });
    await flush();
    expect(handlers.activeAskCount()).toBe(0);
    expect(handlers.downloadSubscriberCount('small')).toBe(0);
    // A window is watched once, however many streams it opens.
    handlers.startAsk(sender, { question: 'again' });
    expect(sender.listenerCount()).toBe(1);
  });

  it('dispose cancels every running Ask', async () => {
    const { handlers, runs } = setup();
    handlers.startAsk(fakeSender(), { question: 'q' });
    await flush();
    handlers.dispose();
    expect(runs[0].opts.signal.aborted).toBe(true);
  });
});
