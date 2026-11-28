// HELP-010 (epic 21 FR-149): the privacy mode payload carries provider, model
// and readiness for every provider type, so the title bar can show method,
// provider, model and a readiness dot. Readiness is computed without sending
// any prompt (model file state, a short /api/tags probe on a loopback Ollama,
// key presence, CLI detection), cached, and refreshed on provider change,
// download progress and a slow interval; PRIVACY_MODE_EVENT fires on change.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createAiHandlers, PROVIDER_READINESS, READINESS_REFRESH_INTERVAL_MS } from '../../../../src/main/ai/aiIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { remoteSetup } from './guard/guardedSendHarness.js';

const REGISTRY = { models: [{ id: 'qwen-3b', name: 'Qwen2.5 Coder 3B', filename: 'qwen.gguf', url: 'https://x/qwen.gguf' }] };

function keyStoreStub(initial = {}) {
  const keys = { ...initial };
  return {
    getStatus: () => ({ openrouter: Boolean(keys.openrouter), anthropic: Boolean(keys.anthropic), openai: Boolean(keys.openai) }),
    setKey: (provider, key) => {
      keys[provider] = key;
    },
    removeKey: (provider) => {
      delete keys[provider];
    },
  };
}

function setup({ provider = 'openrouter', keys = { openrouter: 'k', anthropic: 'k', openai: 'k' }, modelState = 'ready', ollamaTest, detectCli, download } = {}) {
  const env = remoteSetup({ provider });
  const guardedSend = createGuardedSend({ ...env, cli: { spawn: vi.fn(), platform: 'linux' } });
  const state = { modelState };
  const modelStore = {
    registry: REGISTRY,
    listModels: () => [],
    getActiveModelId: () => 'qwen-3b',
    getState: () => state.modelState,
    setActiveModelId: (id) => id,
    download: download ?? vi.fn(() => new Promise(() => {})),
    cancel: vi.fn(),
    delete: vi.fn(),
  };
  const embedded = { describe: () => ({}), generate: vi.fn(), status: async () => null, unload: vi.fn() };
  const ollama = { describe: () => ({}), generate: vi.fn(), test: ollamaTest ?? vi.fn(async () => ({ ok: true, status: 'ok', models: ['llama'], modelAvailable: true })) };
  const notifyPrivacyMode = vi.fn();
  const keyStore = keyStoreStub(keys);
  const handlers = createAiHandlers({
    modelStore,
    modelsDir: 'C:\\models',
    providerSettings: env.providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    keyStore,
    notifyPrivacyMode,
    ...(detectCli ? { detectCli } : {}),
    totalMemBytes: 8 * 1024 ** 3,
    currentRepo: () => null,
    openAskDb: () => null,
    readHistory: () => [],
  });
  return { env, handlers, notifyPrivacyMode, ollama, state, modelStore, keyStore };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('privacy mode payload: provider, model and readiness (HELP-010, FR-149)', () => {
  it('exports the readiness states', () => {
    expect(Object.values(PROVIDER_READINESS).sort()).toEqual(['downloading', 'model_missing', 'not_configured', 'ready', 'runtime_missing', 'unreachable']);
  });

  it('embedded: the model display name, ready when the file is present and verified', () => {
    const { handlers } = setup();
    handlers.setProviderSettings({ activeProvider: 'embedded' });
    expect(handlers.privacyMode()).toMatchObject({ mode: 'local_embedded', provider: 'embedded', model: 'Qwen2.5 Coder 3B', readiness: 'ready' });
  });

  it.each([
    ['not_downloaded', 'model_missing'],
    ['corrupt', 'model_missing'],
    ['downloading', 'downloading'],
  ])('embedded: model state %s is readiness %s', (modelState, readiness) => {
    const { handlers } = setup({ modelState });
    handlers.setProviderSettings({ activeProvider: 'embedded' });
    expect(handlers.privacyMode().readiness).toBe(readiness);
  });

  it('OpenRouter: provider is the pinned routing provider or null; ready only with a key', () => {
    const { handlers, keyStore } = setup();
    expect(handlers.privacyMode()).toMatchObject({ mode: 'openrouter', provider: null, model: 'vendor/model-test', readiness: 'ready' });
    handlers.setProviderSettings({ openRouter: { allowedProviders: ['anthropic'] } });
    expect(handlers.privacyMode()).toMatchObject({ provider: 'anthropic' });
    handlers.removeApiKey('openrouter');
    expect(handlers.privacyMode().readiness).toBe('not_configured');
    keyStore.setKey('openrouter', 'k');
    handlers.setProviderSettings({ openRouter: { model: '' } });
    expect(handlers.privacyMode()).toMatchObject({ model: null, readiness: 'not_configured' });
  });

  it('Direct API: provider anthropic or openai, ready only with that provider’s key and a model', () => {
    const { handlers } = setup({ provider: 'anthropic', keys: { openai: 'k' } });
    expect(handlers.privacyMode()).toMatchObject({ mode: 'direct', provider: 'anthropic', model: 'anthropic-model-test', readiness: 'not_configured' });
    handlers.setProviderSettings({ direct: { provider: 'openai', model: 'gpt-test' } });
    expect(handlers.privacyMode()).toMatchObject({ provider: 'openai', model: 'gpt-test', readiness: 'ready' });
  });

  it('local Ollama: probes /api/tags (no prompt) with a short timeout; ready when the model is listed', async () => {
    const { handlers, ollama } = setup();
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    const mode = await handlers.refreshReadiness();
    expect(mode).toMatchObject({ mode: 'local_ollama', provider: 'ollama', model: 'llama', readiness: 'ready' });
    expect(ollama.test).toHaveBeenCalled();
    const args = ollama.test.mock.calls.at(-1)[0];
    expect(args.signal).toBeInstanceOf(AbortSignal);
    expect(args.endpoint).toBeUndefined();
    expect(ollama.generate).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, status: 'not_reachable' }, 'unreachable'],
    [{ ok: false, status: 'no_models', models: [] }, 'model_missing'],
    [{ ok: true, status: 'ok', models: ['other'], modelAvailable: false }, 'model_missing'],
  ])('local Ollama: probe %j is readiness %s', async (result, readiness) => {
    const { handlers } = setup({ ollamaTest: vi.fn(async () => result) });
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    expect((await handlers.refreshReadiness()).readiness).toBe(readiness);
    expect(handlers.privacyMode().readiness).toBe(readiness);
  });

  it('local Ollama without a model is not configured and is not probed', async () => {
    const { handlers, ollama } = setup();
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: '' } });
    ollama.test.mockClear();
    expect((await handlers.refreshReadiness()).readiness).toBe('not_configured');
    expect(ollama.test).not.toHaveBeenCalled();
  });

  it('remote Ollama is never probed from here', async () => {
    const { handlers, ollama } = setup();
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://10.1.2.3:11434', model: 'llama' } });
    expect((await handlers.refreshReadiness())).toMatchObject({ mode: 'remote_ollama', readiness: 'ready' });
    expect(ollama.test).not.toHaveBeenCalled();
  });

  it('local CLI: ready when the CLI is detected, not configured when it is not', async () => {
    const detectCli = vi.fn(async (id) => id === 'cli:claude');
    const { handlers } = setup({ detectCli });
    handlers.setProviderSettings({ activeProvider: 'cli:claude' });
    expect(await handlers.refreshReadiness()).toMatchObject({ mode: 'local_cli', provider: 'cli:claude', model: 'Claude Code', readiness: 'ready' });
    handlers.setProviderSettings({ activeProvider: 'cli:codex' });
    expect((await handlers.refreshReadiness()).readiness).toBe('not_configured');
    expect(detectCli).toHaveBeenCalledWith('cli:codex');
  });

  it('caches probe results: privacyMode() does not probe again while the provider is unchanged', async () => {
    const { handlers, ollama } = setup();
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    await handlers.refreshReadiness();
    const calls = ollama.test.mock.calls.length;
    for (let i = 0; i < 5; i += 1) handlers.privacyMode();
    await Promise.resolve();
    expect(ollama.test.mock.calls.length).toBe(calls);
  });
});

describe('PRIVACY_MODE_EVENT on readiness changes (HELP-010)', () => {
  it('fires when a probe changes readiness, and not when nothing changed', async () => {
    let result = { ok: true, status: 'ok', models: ['llama'], modelAvailable: true };
    const { handlers, notifyPrivacyMode } = setup({ ollamaTest: vi.fn(async () => result) });
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    await handlers.refreshReadiness();
    notifyPrivacyMode.mockClear();
    await handlers.refreshReadiness();
    expect(notifyPrivacyMode).not.toHaveBeenCalled();
    result = { ok: false, status: 'not_reachable' };
    await handlers.refreshReadiness();
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(1);
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_ollama', readiness: 'unreachable' }));
  });

  it('fires when a key is added or removed', () => {
    const { handlers, notifyPrivacyMode } = setup({ keys: {} });
    expect(handlers.privacyMode().readiness).toBe('not_configured');
    handlers.setApiKey('openrouter', 'sk-test-key');
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'openrouter', readiness: 'ready' }));
    handlers.removeApiKey('openrouter');
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ readiness: 'not_configured' }));
    expect(JSON.stringify(notifyPrivacyMode.mock.calls)).not.toContain('sk-test-key');
  });

  it('fires on download start and finish of the active embedded model', async () => {
    let finish;
    const { handlers, notifyPrivacyMode, state, modelStore } = setup({ modelState: 'not_downloaded' });
    modelStore.download = vi.fn(() => {
      state.modelState = 'downloading'; // the downloader reports it at once
      return new Promise((resolve) => (finish = resolve));
    });
    handlers.setProviderSettings({ activeProvider: 'embedded' });
    expect(handlers.privacyMode().readiness).toBe('model_missing');
    notifyPrivacyMode.mockClear();
    handlers.downloadModel(null, 'qwen-3b');
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_embedded', readiness: 'downloading' }));
    state.modelState = 'ready';
    finish({ ok: true });
    await vi.waitFor(() => expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ readiness: 'ready' })));
  });

  it('refreshes on download progress', () => {
    let progress;
    const { handlers, notifyPrivacyMode, state, modelStore } = setup({ modelState: 'not_downloaded' });
    modelStore.download = vi.fn((_id, { onProgress }) => {
      progress = onProgress;
      return new Promise(() => {});
    });
    handlers.setProviderSettings({ activeProvider: 'embedded' });
    handlers.privacyMode();
    handlers.downloadModel(null, 'qwen-3b');
    expect(notifyPrivacyMode).not.toHaveBeenCalledWith(expect.objectContaining({ readiness: 'downloading' }));
    state.modelState = 'downloading';
    progress({ receivedBytes: 1, totalBytes: 10 });
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_embedded', readiness: 'downloading' }));
  });

  it('a provider change re-probes and fires again when the probe disagrees with the first answer', async () => {
    const { handlers, notifyPrivacyMode } = setup({ ollamaTest: vi.fn(async () => ({ ok: false, status: 'not_reachable' })) });
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    expect(notifyPrivacyMode).toHaveBeenCalledWith(expect.objectContaining({ mode: 'local_ollama' }));
    await vi.waitFor(() => expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_ollama', readiness: 'unreachable' })));
  });

  it('refreshes on a slow interval and stops with dispose', async () => {
    vi.useFakeTimers();
    const ollamaTest = vi.fn(async () => ({ ok: true, status: 'ok', models: ['llama'], modelAvailable: true }));
    const { handlers } = setup({ ollamaTest });
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } });
    await vi.advanceTimersByTimeAsync(0);
    const stop = handlers.startReadinessMonitor();
    const before = ollamaTest.mock.calls.length;
    expect(READINESS_REFRESH_INTERVAL_MS).toBeGreaterThanOrEqual(30_000);
    await vi.advanceTimersByTimeAsync(READINESS_REFRESH_INTERVAL_MS);
    expect(ollamaTest.mock.calls.length).toBe(before + 1);
    stop();
    await vi.advanceTimersByTimeAsync(READINESS_REFRESH_INTERVAL_MS * 3);
    expect(ollamaTest.mock.calls.length).toBe(before + 1);
    handlers.dispose();
  });
});
