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
  MIN_CLI_TIMEOUT_MS,
  MAX_CLI_TIMEOUT_MS,
} from '../../../src/main/settings/providerSettingsStore.js';
import { DEFAULT_CLI_TEMPLATES, DEFAULT_CLI_TIMEOUT_MS } from '../../../src/main/ai/providers/cli/cliTemplates.js';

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
    expect(ACTIVE_PROVIDERS).toEqual(['embedded', 'ollama', 'openrouter', 'direct', 'cli:claude', 'cli:codex', 'cli:gemini']);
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

  describe('local CLI providers (LCLI-002)', () => {
    const CLIS = ['cli:claude', 'cli:codex', 'cli:gemini'];

    it('accepts the CLI providers as active providers', () => {
      const settings = createProviderSettingsStore({ store: memoryStore() });
      for (const id of CLIS) expect(settings.setActiveProvider(id)).toBe(id);
      expect(settings.getActiveProvider()).toBe('cli:gemini');
    });

    it.each(CLIS)('%s: the default template is an argument array, returned as a copy', (id) => {
      const settings = createProviderSettingsStore({ store: memoryStore() });
      const t = settings.getCliTemplate(id);
      expect(t).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
      expect(settings.isCliTemplateDefault(id)).toBe(true);
      t.push('--mutated');
      expect(settings.getCliTemplate(id)).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
    });

    it.each(CLIS)('%s: the template is editable, persisted, and resets to the default', (id) => {
      const mem = memoryStore();
      const settings = createProviderSettingsStore({ store: mem });
      expect(settings.setCliTemplate(id, ['--print', '{prompt}'])).toEqual(['--print', '{prompt}']);
      expect(settings.getCliTemplate(id)).toEqual(['--print', '{prompt}']);
      expect(settings.isCliTemplateDefault(id)).toBe(false);
      // Persisted in the backing store; other CLIs keep their defaults.
      expect(createProviderSettingsStore({ store: mem }).getCliTemplate(id)).toEqual(['--print', '{prompt}']);
      for (const other of CLIS.filter((o) => o !== id)) expect(settings.getCliTemplate(other)).toEqual([...DEFAULT_CLI_TEMPLATES[other]]);
      expect(settings.resetCliTemplate(id)).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
      expect(settings.getCliTemplate(id)).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
      expect(settings.isCliTemplateDefault(id)).toBe(true);
    });

    it('rejects shell strings and bad templates, keeping the stored one', () => {
      const settings = createProviderSettingsStore({ store: memoryStore() });
      settings.setCliTemplate('cli:claude', ['-p']);
      expect(() => settings.setCliTemplate('cli:claude', 'claude -p --tools ""')).toThrow(TypeError);
      expect(() => settings.setCliTemplate('cli:claude', ['-p', 1])).toThrow(TypeError);
      expect(() => settings.setCliTemplate('cli:nope', ['-p'])).toThrow(TypeError);
      expect(settings.getCliTemplate('cli:claude')).toEqual(['-p']);
    });

    it('falls back to the default template when the stored one is corrupt', () => {
      const settings = createProviderSettingsStore({ store: memoryStore({ cliTemplates: { 'cli:claude': 'claude -p' } }) });
      expect(settings.getCliTemplate('cli:claude')).toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
    });

    it('the run timeout is configurable within bounds', () => {
      const settings = createProviderSettingsStore({ store: memoryStore() });
      expect(settings.getCliTimeoutMs()).toBe(DEFAULT_CLI_TIMEOUT_MS);
      expect(settings.setCliTimeoutMs(30_000)).toBe(30_000);
      expect(settings.getCliTimeoutMs()).toBe(30_000);
      expect(() => settings.setCliTimeoutMs(MIN_CLI_TIMEOUT_MS - 1)).toThrow(TypeError);
      expect(() => settings.setCliTimeoutMs(MAX_CLI_TIMEOUT_MS + 1)).toThrow(TypeError);
      expect(() => settings.setCliTimeoutMs('60')).toThrow(TypeError);
      expect(settings.getCliTimeoutMs()).toBe(30_000);
      expect(createProviderSettingsStore({ store: memoryStore({ cliTimeoutMs: -5 }) }).getCliTimeoutMs()).toBe(DEFAULT_CLI_TIMEOUT_MS);
    });

    it('getCliConfig gives the runner its template and timeout', () => {
      const settings = createProviderSettingsStore({ store: memoryStore() });
      settings.setCliTimeoutMs(20_000);
      expect(settings.getCliConfig('cli:codex')).toMatchObject({ args: [...DEFAULT_CLI_TEMPLATES['cli:codex']], timeoutMs: 20_000, bypass: false });
    });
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
      first.setCliTemplate('cli:codex', ['exec', '{prompt}']);
      first.setCliTimeoutMs(45_000);

      const second = await openProviderSettingsStore({ cwd });
      expect(second.getActiveProvider()).toBe('ollama');
      expect(second.getOllamaConfig()).toEqual({ endpoint: 'http://localhost:11434', model: 'llama3.2:3b' });
      expect(second.getCpuOnly()).toBe(true);
      expect(second.getOpenRouterConfig()).toEqual({ model: 'openai/gpt-test', routing: DEFAULT_OPENROUTER_ROUTING, allowedProviders: ['openai'] });
      expect(second.getDirectConfig()).toEqual({ provider: 'openai', model: 'gpt-test' });
      expect(second.getAskBeforeEachRequest()).toBe(true);
      expect(second.getCliTemplate('cli:codex')).toEqual(['exec', '{prompt}']);
      expect(second.getCliTemplate('cli:claude')).toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
      expect(second.getCliTimeoutMs()).toBe(45_000);
      second.setActiveProvider('cli:gemini');
      expect((await openProviderSettingsStore({ cwd })).getActiveProvider()).toBe('cli:gemini');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
