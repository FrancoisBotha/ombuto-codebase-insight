// NPX-005: the AI handlers with the local AI runtime (node-llama-cpp) missing.
// The embedded provider's Ask, its readiness and the semantic-search mode
// availability report 'runtime_missing' so the renderer can offer the
// install; Ollama is unaffected. Every service is a stub.
import { describe, it, expect, vi } from 'vitest';
import { createAiHandlers, PROVIDER_READINESS, RETRIEVAL_MODE_UNAVAILABLE } from '../../../../src/main/ai/aiIpc.js';

const MODELS_DIR = 'C:\\Users\\me\\AppData\\Roaming\\insight\\models';
const REPO = { repoId: 'repo-1', path: 'C:\\code\\repo', headSha: 'a'.repeat(40) };
const EMBED_ID = 'jina';
const CHAT = { id: 'big', name: 'Big', default: true, filename: 'big.gguf', sizeBytes: 200, minRamMb: 4096, contextLength: 32768, kind: 'chat' };
const EMBEDDING = { id: EMBED_ID, name: 'Jina', default: true, filename: 'jina.gguf', sizeBytes: 100, dimensions: 768, kind: 'embedding' };

const MISSING = { status: 'missing', version: null, path: null, entry: null };
const BUNDLED = { status: 'bundled', version: '3.22.3', path: 'p', entry: 'e' };

function setup({ runtime = MISSING, active = 'embedded' } = {}) {
  const modelStore = {
    registry: { models: [CHAT], embeddingModels: [EMBEDDING] },
    listModels: () => [{ ...CHAT, state: 'ready', downloadedBytes: 0, active: true }],
    listEmbeddingModels: () => [{ ...EMBEDDING, state: 'ready', downloadedBytes: 0, active: true }],
    getEmbeddingModel: () => ({ ...EMBEDDING, state: 'ready', path: `${MODELS_DIR}\\jina.gguf` }),
    getActiveModelId: () => 'big',
    getState: () => 'ready',
  };
  const providerSettings = {
    getActiveProvider: () => active,
    getOllamaConfig: () => ({ endpoint: 'http://127.0.0.1:11434', model: 'llama' }),
    getOllamaModel: () => 'llama',
    getCpuOnly: () => false,
  };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'big', badge: 'Local · Embedded' }), generate: vi.fn(), status: vi.fn(async () => ({ running: false })) };
  const ollama = { describe: () => ({ provider: 'ollama', model: 'llama', badge: 'Local · Ollama' }), generate: vi.fn(), test: vi.fn(async () => ({ ok: true })) };
  const runAsk = vi.fn(async () => ({ status: 'done', answerId: 1, citations: [], snippets: [] }));
  const handlers = createAiHandlers({
    modelStore,
    modelsDir: MODELS_DIR,
    providerSettings,
    providers: { embedded, ollama },
    totalMemBytes: 16 * 1024 ** 3,
    currentRepo: () => REPO,
    openAskDb: vi.fn(() => ({ close: vi.fn(), open: true })),
    readHistory: vi.fn(() => []),
    runAsk,
    tokenBudget: () => 3000,
    defer: (fn) => fn(),
    settings: { getSemanticSearch: () => true, getDefaultRetrievalMode: () => null },
    embed: vi.fn(async (texts) => texts.map(() => new Float32Array(768))),
    countVectors: () => 12,
    readAnswer: () => null,
    resolveRuntime: () => runtime,
  });
  return { handlers, runAsk };
}

const sender = () => ({ id: 1, send: vi.fn(), isDestroyed: () => false, once: vi.fn() });

describe('embedded provider: runtime_missing (NPX-005)', () => {
  it("an Ask on the embedded provider fails with code 'runtime_missing'", async () => {
    const { handlers, runAsk } = setup();
    const res = await handlers.startAsk(sender(), { question: 'Where is the parser?' });
    expect(res).toMatchObject({ ok: false, code: 'runtime_missing' });
    expect(runAsk).not.toHaveBeenCalled();
  });

  it("readiness is 'runtime_missing' while the model is ready", () => {
    expect(PROVIDER_READINESS.RUNTIME_MISSING).toBe('runtime_missing');
    expect(setup().handlers.privacyMode().readiness).toBe('runtime_missing');
    expect(setup({ runtime: BUNDLED }).handlers.privacyMode().readiness).toBe('ready');
  });

  it('runtime status carries the local runtime', async () => {
    expect((await setup().handlers.runtimeStatus()).localRuntime).toEqual({ status: 'missing', version: null });
    expect((await setup({ runtime: BUNDLED }).handlers.runtimeStatus()).localRuntime).toEqual({ status: 'bundled', version: '3.22.3' });
  });

  it('Ollama does not need the runtime', async () => {
    const { handlers } = setup({ active: 'ollama' });
    expect(await handlers.startAsk(sender(), { question: 'Where is the parser?' })).toMatchObject({ ok: true });
  });
});

describe('semantic search: runtime_missing (NPX-005)', () => {
  it("semantic and hybrid are unavailable with code 'runtime_missing'", () => {
    const modes = setup().handlers.retrievalModes();
    expect(modes).toMatchObject({ runtimeInstalled: false, unavailableCode: 'runtime_missing', runtime: { status: 'missing' }, defaultMode: 'lexical' });
    expect(modes.modes.semantic).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.runtime_missing });
    expect(modes.modes.hybrid.available).toBe(false);
    expect(modes.modes.lexical.available).toBe(true);
  });

  it('are available once the runtime is there', () => {
    const modes = setup({ runtime: BUNDLED }).handlers.retrievalModes();
    expect(modes).toMatchObject({ runtimeInstalled: true, unavailableCode: null, defaultMode: 'hybrid' });
    expect(modes.modes.semantic.available).toBe(true);
  });
});
