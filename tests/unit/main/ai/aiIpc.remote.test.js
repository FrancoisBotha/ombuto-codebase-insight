// GUARD-005: the provider IPC for the remote providers (epic 11): the active
// provider and the OpenRouter / Direct API / Ollama config, API key set /
// replace / remove with boolean-only status, the OpenRouter model list (with
// the key held in main), and the active privacy mode with a change event.
// Real provider settings, a real key store over a fake safeStorage and a temp
// file, and a stubbed fetch.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { createApiKeyStore } from '../../../../src/main/settings/apiKeyStore.js';
import { remoteSetup, strings, SECRET_KEY } from './guard/guardedSendHarness.js';
import { stubFetch } from './providers/remote/stubFetch.js';

const OPENROUTER_MODELS = {
  data: [
    {
      id: 'anthropic/claude-sonnet-4.5',
      name: 'Anthropic: Claude Sonnet 4.5',
      description: 'A model.',
      context_length: 200000,
      pricing: { prompt: '0.000003', completion: '0.000015' },
    },
    { id: 'qwen/qwen3-coder', name: 'Qwen3 Coder', context_length: 'big', pricing: {} },
    { name: 'no id, dropped' },
  ],
};

function fakeSafeStorage({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from(`enc:${[...s].reverse().join('')}`),
    decryptString: (b) => [...b.toString().slice(4)].reverse().join(''),
  };
}

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-keys-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function setup({ provider = 'openrouter', respond, available = true, guarded = true, notifyPrivacyMode } = {}) {
  const env = remoteSetup({ provider });
  const keyStore = createApiKeyStore({ safeStorage: fakeSafeStorage({ available }), filePath: path.join(tmp, 'api-keys.json') });
  const { fetch, requests } = stubFetch(
    respond ?? ((req) => (req.url.endsWith('/models') ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(OPENROUTER_MODELS) } : { status: 500 })),
  );
  const guardedSend = guarded ? createGuardedSend({ providerSettings: env.providerSettings, keyStore, guardSettings: env.guardSettings, fetch }) : null;
  const modelStore = { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'qwen-3b', getState: () => 'ready', setActiveModelId: (id) => id };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'qwen-3b', badge: 'Local · Embedded' }), generate: vi.fn(), status: async () => null };
  const ollama = { describe: () => ({ provider: 'ollama', model: '', badge: 'Local · Ollama' }), generate: vi.fn(), test: vi.fn() };
  const handlers = createAiHandlers({
    modelStore,
    modelsDir: 'C:\\models',
    providerSettings: env.providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    keyStore,
    ...(notifyPrivacyMode ? { notifyPrivacyMode } : {}),
    totalMemBytes: 8 * 1024 ** 3,
    currentRepo: () => null,
    openAskDb: () => null,
    readHistory: () => [],
  });
  return { env, keyStore, handlers, requests };
}

describe('provider settings IPC with the remote providers (GUARD-005, FR-068, FR-069)', () => {
  it('returns the active provider and the OpenRouter, Direct API and Ollama config, with key status as booleans', () => {
    const { handlers, keyStore } = setup();
    keyStore.setKey('openrouter', SECRET_KEY);
    const view = handlers.getProviderSettings();
    expect(view).toMatchObject({
      activeProvider: 'openrouter',
      badge: 'OpenRouter',
      ollama: { endpoint: 'http://127.0.0.1:11434', model: '', remote: false },
      cpuOnly: false,
      openRouter: { model: 'vendor/model-test', routing: { sort: '', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: [] },
      direct: { provider: 'anthropic', model: '', models: { anthropic: '', openai: '' }, askBeforeEachRequest: false },
      keys: { openrouter: true, anthropic: false, openai: false },
    });
    expect(JSON.stringify(view)).not.toContain(SECRET_KEY);
  });

  it('selects a remote provider and saves the OpenRouter and Direct API config', () => {
    const { handlers, env } = setup({ provider: 'openai' });
    const r = handlers.setProviderSettings({
      activeProvider: 'openrouter',
      openRouter: { model: ' qwen/qwen3-coder ', routing: { sort: 'price' }, allowedProviders: ['together', ' fireworks '] },
      direct: { provider: 'anthropic', model: 'claude-test', askBeforeEachRequest: true },
    });
    expect(r.ok).toBe(true);
    expect(r.settings).toMatchObject({
      activeProvider: 'openrouter',
      openRouter: { model: 'qwen/qwen3-coder', routing: { sort: 'price', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: ['together', 'fireworks'] },
      direct: { provider: 'anthropic', model: 'claude-test', models: { anthropic: 'claude-test', openai: 'openai-model-test' }, askBeforeEachRequest: true },
    });
    expect(env.providerSettings.getActiveProvider()).toBe('openrouter');
    expect(handlers.setProviderSettings({ activeProvider: 'direct', direct: { provider: 'openai' } }).settings).toMatchObject({
      activeProvider: 'direct',
      badge: 'Direct API',
      direct: { provider: 'openai', model: 'openai-model-test' },
    });
  });

  it('allows a non-loopback Ollama endpoint now that it goes through the guard, and badges it remote', () => {
    const { handlers } = setup();
    const r = handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://10.0.0.5:11434', model: 'qwen' } });
    expect(r.ok).toBe(true);
    expect(r.settings).toMatchObject({ activeProvider: 'ollama', badge: 'Remote · Ollama', ollama: { endpoint: 'http://10.0.0.5:11434', remote: true } });
  });

  it('still refuses remote providers and endpoints when there is no guarded send path', () => {
    const { handlers } = setup({ guarded: false, provider: 'ollama' });
    expect(handlers.setProviderSettings({ activeProvider: 'openrouter' })).toMatchObject({ ok: false });
    expect(handlers.setProviderSettings({ ollama: { endpoint: 'http://10.0.0.5:11434' } })).toMatchObject({ ok: false, code: 'not_loopback' });
  });

  it('validates everything first and saves nothing when any part is invalid', () => {
    const { handlers, env } = setup();
    const before = JSON.stringify(env.settingsStore.data);
    for (const bad of [
      { activeProvider: 'cli:cursor' },
      { activeProvider: 'direct', direct: { provider: 'gemini' } },
      { activeProvider: 'direct', direct: { model: 42 } },
      { activeProvider: 'direct', direct: { askBeforeEachRequest: 'yes' } },
      { activeProvider: 'direct', direct: 'anthropic' },
      { openRouter: { model: 1 } },
      { openRouter: { routing: { sort: 'cheapest' } } },
      { openRouter: { routing: { allowFallbacks: 'no' } } },
      { openRouter: { routing: { dataCollection: 'maybe' } } },
      { openRouter: { allowedProviders: 'together' } },
      { openRouter: { model: 'ok' }, ollama: { endpoint: 'ftp://x' } },
    ]) {
      expect(handlers.setProviderSettings(bad), JSON.stringify(bad)).toMatchObject({ ok: false, message: expect.any(String) });
    }
    expect(JSON.stringify(env.settingsStore.data)).toBe(before);
  });
});

describe('API key IPC (GUARD-005, FR-070, NFR-020)', () => {
  it('sets, replaces and removes a key; every response is booleans only', () => {
    const { handlers, keyStore } = setup();
    expect(handlers.keyStatus()).toEqual({ openrouter: false, anthropic: false, openai: false });
    const set = handlers.setApiKey('anthropic', `  ${SECRET_KEY}  `);
    expect(set).toEqual({ ok: true, keys: { openrouter: false, anthropic: true, openai: false } });
    expect(keyStore.getKey('anthropic')).toBe(SECRET_KEY);
    expect(handlers.setApiKey('anthropic', 'sk-replacement-key')).toEqual({ ok: true, keys: { openrouter: false, anthropic: true, openai: false } });
    expect(keyStore.getKey('anthropic')).toBe('sk-replacement-key');
    expect(handlers.removeApiKey('anthropic')).toEqual({ ok: true, keys: { openrouter: false, anthropic: false, openai: false } });
    expect(keyStore.getKey('anthropic')).toBeNull();
    for (const v of Object.values(handlers.keyStatus())) expect(typeof v).toBe('boolean');
  });

  it('refuses unknown providers and empty keys, without echoing the key', () => {
    const { handlers } = setup();
    for (const r of [handlers.setApiKey('gemini', SECRET_KEY), handlers.setApiKey('openai', '   '), handlers.setApiKey('openai', 42), handlers.removeApiKey('gemini')]) {
      expect(r).toMatchObject({ ok: false, code: 'bad_request', message: expect.any(String) });
      expect(JSON.stringify(r)).not.toContain(SECRET_KEY);
    }
  });

  it('reports encryption_unavailable and stores nothing when safeStorage cannot encrypt', () => {
    const { handlers } = setup({ available: false });
    const r = handlers.setApiKey('openai', SECRET_KEY);
    expect(r).toMatchObject({ ok: false, code: 'encryption_unavailable' });
    expect(JSON.stringify(r)).not.toContain(SECRET_KEY);
    expect(handlers.keyStatus().openai).toBe(false);
  });

  it('without a key store, key calls fail and status is all false', () => {
    const env = remoteSetup();
    const handlers = createAiHandlers({
      modelStore: { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'm', getState: () => 'ready' },
      modelsDir: 'C:\\models',
      providerSettings: env.providerSettings,
      providers: { embedded: { describe: () => ({}) }, ollama: { describe: () => ({}) } },
      currentRepo: () => null,
      openAskDb: () => null,
      readHistory: () => [],
    });
    expect(handlers.keyStatus()).toEqual({ openrouter: false, anthropic: false, openai: false });
    expect(handlers.setApiKey('openai', SECRET_KEY)).toMatchObject({ ok: false });
  });
});

describe('OpenRouter model list IPC (GUARD-005, FR-068)', () => {
  it('lists models with the key held in main, and never returns the key', async () => {
    const { handlers, keyStore, requests } = setup();
    keyStore.setKey('openrouter', SECRET_KEY);
    const r = await handlers.listOpenRouterModels();
    expect(r.ok).toBe(true);
    expect(r.models).toEqual([
      {
        id: 'anthropic/claude-sonnet-4.5',
        name: 'Anthropic: Claude Sonnet 4.5',
        description: 'A model.',
        contextLength: 200000,
        pricing: { promptPerMillion: 3, completionPerMillion: 15 },
      },
      { id: 'qwen/qwen3-coder', name: 'Qwen3 Coder', description: '', contextLength: null, pricing: { promptPerMillion: null, completionPerMillion: null } },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: 'https://openrouter.ai/api/v1/models', method: 'GET' });
    expect(requests[0].headers.authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(JSON.stringify(r)).not.toContain(SECRET_KEY);
  });

  it('turns a failure into { ok: false } with the key scrubbed from the message', async () => {
    const { handlers, keyStore } = setup({
      respond: (req) => ({ status: 401, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: `bad key ${req.headers.authorization}` } }) }),
    });
    keyStore.setKey('openrouter', SECRET_KEY);
    const r = await handlers.listOpenRouterModels();
    expect(r).toMatchObject({ ok: false, code: 'auth_failed', message: expect.any(String) });
    expect(strings(r).join(' ')).not.toContain(SECRET_KEY);
  });

  it('reports a network failure without throwing', async () => {
    const { handlers } = setup({ respond: () => ({ throws: new TypeError(`connect failed ${SECRET_KEY}`) }) });
    const r = await handlers.listOpenRouterModels();
    expect(r).toMatchObject({ ok: false, code: 'network' });
    expect(strings(r).join(' ')).not.toContain(SECRET_KEY);
  });

  it('is unavailable without the guarded send path', async () => {
    const { handlers } = setup({ guarded: false });
    await expect(handlers.listOpenRouterModels()).resolves.toMatchObject({ ok: false });
  });
});

describe('privacy mode IPC (GUARD-005, FR-075)', () => {
  it.each([
    // No API keys are stored here, so OpenRouter and the Direct API are not configured (HELP-010);
    // the loopback Ollama answers from its settings until its probe returns.
    ['embedded', {}, { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'qwen-3b', readiness: 'ready' }],
    ['ollama', { ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama' } }, { mode: 'local_ollama', label: 'Local · Ollama', remote: false, provider: 'ollama', model: 'llama', readiness: 'ready' }],
    ['ollama', { ollama: { endpoint: 'http://10.1.2.3:11434', model: 'llama' } }, { mode: 'remote_ollama', label: 'Remote · Ollama', remote: true, provider: 'ollama', model: 'llama', readiness: 'ready' }],
    ['openrouter', {}, { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: null, model: 'vendor/model-test', readiness: 'not_configured' }],
    ['direct', { direct: { provider: 'openai', model: 'gpt-test' } }, { mode: 'direct', label: 'Direct API', remote: true, provider: 'openai', model: 'gpt-test', readiness: 'not_configured' }],
  ])('reports %s %j', (activeProvider, extra, expected) => {
    const { handlers } = setup();
    expect(handlers.setProviderSettings({ activeProvider, ...extra }).ok).toBe(true);
    expect(handlers.privacyMode()).toEqual(expected);
  });

  it('notifies when the mode changes, and only then', () => {
    const notifyPrivacyMode = vi.fn();
    const { handlers } = setup({ notifyPrivacyMode });
    handlers.setProviderSettings({ cpuOnly: true }); // openrouter stays active
    expect(notifyPrivacyMode).not.toHaveBeenCalled();
    handlers.setProviderSettings({ activeProvider: 'embedded' });
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(1);
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_embedded', label: 'Local · Embedded' }));
    handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://10.1.2.3:11434' } });
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'remote_ollama', remote: true }));
    handlers.setProviderSettings({ activeProvider: 'openrouter', openRouter: { model: 'other/model' } });
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'openrouter', model: 'other/model' }));
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(3);
    handlers.setProviderSettings({ activeProvider: 'cli:cursor' }); // refused: nothing changes
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(3);
  });
});
