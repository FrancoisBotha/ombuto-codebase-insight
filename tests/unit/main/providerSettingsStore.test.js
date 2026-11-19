// ASK-004: the provider settings store persists the active AI provider
// ('embedded' by default, or 'ollama') and the Ollama endpoint and model.
// GUARD-003 adds 'openrouter' and 'direct', the OpenRouter model, routing and
// allowed providers, the Direct API provider and model, "ask before each
// request", and accepts a non-loopback Ollama endpoint (marked remote).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createProviderSettingsStore,
  openProviderSettingsStore,
  DEFAULT_ACTIVE_PROVIDER,
  DEFAULT_OLLAMA_ENDPOINT,
  ACTIVE_PROVIDERS,
  DIRECT_PROVIDERS,
  DEFAULT_OPENROUTER_ROUTING,
} from '../../../src/main/settings/providerSettingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('providerSettingsStore', () => {
  it('needs a get/set store', () => {
    expect(() => createProviderSettingsStore()).toThrow(TypeError);
    expect(() => createProviderSettingsStore({ store: {} })).toThrow(TypeError);
  });

  it("defaults to the embedded provider, the standard loopback Ollama endpoint and no model", () => {
    expect(DEFAULT_ACTIVE_PROVIDER).toBe('embedded');
    expect(ACTIVE_PROVIDERS).toEqual(['embedded', 'ollama', 'openrouter', 'direct']);
    expect(DEFAULT_OLLAMA_ENDPOINT).toBe('http://127.0.0.1:11434');
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getActiveProvider()).toBe('embedded');
    expect(settings.getOllamaEndpoint()).toBe('http://127.0.0.1:11434');
    expect(settings.getOllamaModel()).toBe('');
    expect(settings.getOllamaConfig()).toEqual({ endpoint: 'http://127.0.0.1:11434', model: '' });
  });

  it('stores the active provider and rejects unknown ones, keeping the stored value', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.setActiveProvider('ollama')).toBe('ollama');
    expect(settings.getActiveProvider()).toBe('ollama');
    for (const bad of ['anthropic', 'openai', 'cli', '', null, 1]) {
      expect(() => settings.setActiveProvider(bad)).toThrow(TypeError);
    }
    expect(settings.getActiveProvider()).toBe('ollama');
    expect(settings.setActiveProvider('embedded')).toBe('embedded');
  });

  it('stores a normalised loopback Ollama endpoint', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.setOllamaEndpoint('http://localhost:11500/')).toBe('http://localhost:11500');
    expect(settings.getOllamaEndpoint()).toBe('http://localhost:11500');
    expect(settings.setOllamaEndpoint('http://[::1]:11434')).toBe('http://[::1]:11434');
  });

  it('stores a non-loopback Ollama endpoint and marks it remote (GUARD-003); rejects invalid ones', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    settings.setOllamaEndpoint('http://localhost:11500');
    expect(settings.isOllamaRemote()).toBe(false);
    expect(settings.setOllamaEndpoint('http://192.168.1.20:11434/')).toBe('http://192.168.1.20:11434');
    expect(settings.getOllamaEndpoint()).toBe('http://192.168.1.20:11434');
    expect(settings.isOllamaRemote()).toBe(true);
    expect(() => settings.setOllamaEndpoint('')).toThrow();
    expect(() => settings.setOllamaEndpoint('ftp://example.com')).toThrow();
    expect(settings.getOllamaEndpoint()).toBe('http://192.168.1.20:11434');
  });

  it('stores the Ollama model name (trimmed) and rejects non-strings', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.setOllamaModel('  qwen2.5-coder:3b ')).toBe('qwen2.5-coder:3b');
    expect(settings.getOllamaModel()).toBe('qwen2.5-coder:3b');
    expect(() => settings.setOllamaModel(42)).toThrow(TypeError);
    expect(settings.getOllamaModel()).toBe('qwen2.5-coder:3b');
    expect(settings.setOllamaModel('')).toBe('');
  });

  it('falls back to defaults for corrupt stored values', () => {
    const settings = createProviderSettingsStore({
      store: memoryStore({ activeProvider: 'bogus', ollamaEndpoint: 'ftp://example.com:11434', ollamaModel: 7 }),
    });
    expect(settings.getActiveProvider()).toBe('embedded');
    expect(settings.getOllamaEndpoint()).toBe('http://127.0.0.1:11434');
    expect(settings.getOllamaModel()).toBe('');
  });

  it('stores "Use CPU only" (FR-099): false by default and when corrupt, rejects non-booleans (ASK-007)', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getCpuOnly()).toBe(false);
    expect(settings.setCpuOnly(true)).toBe(true);
    expect(settings.getCpuOnly()).toBe(true);
    expect(() => settings.setCpuOnly('yes')).toThrow(TypeError);
    expect(settings.getCpuOnly()).toBe(true);
    expect(createProviderSettingsStore({ store: memoryStore({ cpuOnly: 'true' }) }).getCpuOnly()).toBe(false);
  });

  it('accepts openrouter and direct as active providers', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.setActiveProvider('openrouter')).toBe('openrouter');
    expect(settings.getActiveProvider()).toBe('openrouter');
    expect(settings.setActiveProvider('direct')).toBe('direct');
    expect(settings.getActiveProvider()).toBe('direct');
  });

  it('OpenRouter: model (from settings, none by default), routing and allowed providers', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getOpenRouterModel()).toBe('');
    expect(settings.getOpenRouterRouting()).toEqual(DEFAULT_OPENROUTER_ROUTING);
    expect(DEFAULT_OPENROUTER_ROUTING).toEqual({ sort: '', allowFallbacks: true, dataCollection: 'deny' });
    expect(settings.getOpenRouterAllowedProviders()).toEqual([]);

    expect(settings.setOpenRouterModel('  anthropic/claude-test ')).toBe('anthropic/claude-test');
    expect(settings.setOpenRouterRouting({ sort: 'price', allowFallbacks: false })).toEqual({
      sort: 'price',
      allowFallbacks: false,
      dataCollection: 'deny',
    });
    expect(settings.setOpenRouterRouting({ dataCollection: 'allow' })).toEqual({ sort: 'price', allowFallbacks: false, dataCollection: 'allow' });
    expect(settings.setOpenRouterAllowedProviders([' anthropic ', 'openai', 'anthropic', ''])).toEqual(['anthropic', 'openai']);
    expect(settings.getOpenRouterConfig()).toEqual({
      model: 'anthropic/claude-test',
      routing: { sort: 'price', allowFallbacks: false, dataCollection: 'allow' },
      allowedProviders: ['anthropic', 'openai'],
    });
  });

  it('OpenRouter: rejects bad values and keeps the stored ones', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    settings.setOpenRouterRouting({ sort: 'latency' });
    expect(() => settings.setOpenRouterModel(1)).toThrow(TypeError);
    expect(() => settings.setOpenRouterRouting({ sort: 'cheapest' })).toThrow(TypeError);
    expect(() => settings.setOpenRouterRouting({ allowFallbacks: 'no' })).toThrow(TypeError);
    expect(() => settings.setOpenRouterRouting({ dataCollection: 'maybe' })).toThrow(TypeError);
    expect(() => settings.setOpenRouterRouting(null)).toThrow(TypeError);
    expect(() => settings.setOpenRouterAllowedProviders('anthropic')).toThrow(TypeError);
    expect(() => settings.setOpenRouterAllowedProviders([1])).toThrow(TypeError);
    expect(settings.getOpenRouterRouting().sort).toBe('latency');
    const corrupt = createProviderSettingsStore({
      store: memoryStore({ openRouterModel: 5, openRouterRouting: { sort: 'x', allowFallbacks: 'y' }, openRouterAllowedProviders: 'z' }),
    });
    expect(corrupt.getOpenRouterConfig()).toEqual({ model: '', routing: DEFAULT_OPENROUTER_ROUTING, allowedProviders: [] });
  });

  it('Direct API: provider (anthropic|openai) and a model per provider, none by default', () => {
    expect(DIRECT_PROVIDERS).toEqual(['anthropic', 'openai']);
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getDirectProvider()).toBe('anthropic');
    expect(settings.getDirectModel()).toBe('');
    expect(settings.setDirectModel(' claude-test ')).toBe('claude-test');
    expect(settings.setDirectProvider('openai')).toBe('openai');
    expect(settings.getDirectModel()).toBe('');
    settings.setDirectModel('gpt-test');
    expect(settings.getDirectConfig()).toEqual({ provider: 'openai', model: 'gpt-test' });
    expect(settings.getDirectModel('anthropic')).toBe('claude-test');
    expect(() => settings.setDirectProvider('google')).toThrow(TypeError);
    expect(() => settings.setDirectModel(null)).toThrow(TypeError);
    expect(settings.getDirectProvider()).toBe('openai');
    expect(createProviderSettingsStore({ store: memoryStore({ directProvider: 'x' }) }).getDirectProvider()).toBe('anthropic');
  });

  it('"ask before each request" is off by default and only takes booleans', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getAskBeforeEachRequest()).toBe(false);
    expect(settings.setAskBeforeEachRequest(true)).toBe(true);
    expect(settings.getAskBeforeEachRequest()).toBe(true);
    expect(() => settings.setAskBeforeEachRequest('yes')).toThrow(TypeError);
    expect(settings.getAskBeforeEachRequest()).toBe(true);
    expect(createProviderSettingsStore({ store: memoryStore({ askBeforeEachRequest: 'true' }) }).getAskBeforeEachRequest()).toBe(false);
  });

  it('persists across reopen with electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-settings-'));
    try {
      const first = await openProviderSettingsStore({ cwd });
      expect(first.getActiveProvider()).toBe('embedded');
      first.setActiveProvider('ollama');
      first.setOllamaEndpoint('http://localhost:11434');
      first.setOllamaModel('llama3.2:3b');
      first.setCpuOnly(true);
      first.setOpenRouterModel('openai/gpt-test');
      first.setOpenRouterAllowedProviders(['openai']);
      first.setDirectProvider('openai');
      first.setDirectModel('gpt-test');
      first.setAskBeforeEachRequest(true);

      const second = await openProviderSettingsStore({ cwd });
      expect(second.getActiveProvider()).toBe('ollama');
      expect(second.getOllamaConfig()).toEqual({ endpoint: 'http://localhost:11434', model: 'llama3.2:3b' });
      expect(second.getCpuOnly()).toBe(true);
      expect(second.getOpenRouterConfig()).toEqual({ model: 'openai/gpt-test', routing: DEFAULT_OPENROUTER_ROUTING, allowedProviders: ['openai'] });
      expect(second.getDirectConfig()).toEqual({ provider: 'openai', model: 'gpt-test' });
      expect(second.getAskBeforeEachRequest()).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
