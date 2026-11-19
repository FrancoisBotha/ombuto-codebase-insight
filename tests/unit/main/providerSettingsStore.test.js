// ASK-004: the provider settings store persists the active AI provider
// ('embedded' by default, or 'ollama') and the Ollama endpoint and model.
// Only loopback Ollama endpoints are stored (NFR-017).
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
    expect(ACTIVE_PROVIDERS).toEqual(['embedded', 'ollama']);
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
    for (const bad of ['openrouter', '', null, 1]) {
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

  it('rejects a non-loopback Ollama endpoint with an explanation and keeps the stored one (NFR-017)', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    settings.setOllamaEndpoint('http://localhost:11500');
    expect(() => settings.setOllamaEndpoint('http://192.168.1.20:11434')).toThrow(/loopback/i);
    expect(() => settings.setOllamaEndpoint('')).toThrow();
    expect(settings.getOllamaEndpoint()).toBe('http://localhost:11500');
  });

  it('stores the Ollama model name (trimmed) and rejects non-strings', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.setOllamaModel('  qwen2.5-coder:3b ')).toBe('qwen2.5-coder:3b');
    expect(settings.getOllamaModel()).toBe('qwen2.5-coder:3b');
    expect(() => settings.setOllamaModel(42)).toThrow(TypeError);
    expect(settings.getOllamaModel()).toBe('qwen2.5-coder:3b');
    expect(settings.setOllamaModel('')).toBe('');
  });

  it('falls back to defaults for corrupt or non-loopback stored values', () => {
    const settings = createProviderSettingsStore({
      store: memoryStore({ activeProvider: 'bogus', ollamaEndpoint: 'http://example.com:11434', ollamaModel: 7 }),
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

  it('persists across reopen with electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-settings-'));
    try {
      const first = await openProviderSettingsStore({ cwd });
      expect(first.getActiveProvider()).toBe('embedded');
      first.setActiveProvider('ollama');
      first.setOllamaEndpoint('http://localhost:11434');
      first.setOllamaModel('llama3.2:3b');
      first.setCpuOnly(true);

      const second = await openProviderSettingsStore({ cwd });
      expect(second.getActiveProvider()).toBe('ollama');
      expect(second.getOllamaConfig()).toEqual({ endpoint: 'http://localhost:11434', model: 'llama3.2:3b' });
      expect(second.getCpuOnly()).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
