// LOCLLM-001 (epic 43): the "Local LLM only" setting in the provider settings
// store. Default off; turning it on moves a remote active provider (OpenRouter,
// Direct API, a CLI, a non-loopback Ollama) to Local · Embedded; while it is on
// setActiveProvider refuses the remote ids and Ollama can't be active with a
// non-loopback endpoint, each refusal leaving the stored values unchanged.
import { describe, it, expect } from 'vitest';
import { createProviderSettingsStore, LOCAL_ONLY_ERROR_CODE } from '../../../src/main/settings/providerSettingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

const setup = (initial) => {
  const store = memoryStore(initial);
  return { store, s: createProviderSettingsStore({ store }) };
};

describe('localLlmOnly setting (AC1)', () => {
  it('defaults to false, is stored under localLlmOnly and reads corrupt values as false', () => {
    const { s, store } = setup();
    expect(s.getLocalLlmOnly()).toBe(false);
    expect(s.setLocalLlmOnly(true)).toBe(true);
    expect(store.data.localLlmOnly).toBe(true);
    expect(s.getLocalLlmOnly()).toBe(true);
    expect(s.setLocalLlmOnly(false)).toBe(false);
    expect(store.data.localLlmOnly).toBe(false);
    expect(setup({ localLlmOnly: 'yes' }).s.getLocalLlmOnly()).toBe(false);
  });

  it('refuses a non-boolean and keeps the stored value', () => {
    const { s, store } = setup();
    expect(() => s.setLocalLlmOnly('true')).toThrow(TypeError);
    expect(store.data.localLlmOnly).toBeUndefined();
  });

  it.each([['openrouter'], ['direct'], ['cli:claude'], ['cli:codex'], ['cli:gemini']])(
    'turning it on while %s is active sets the active provider to embedded',
    (id) => {
      const { s } = setup();
      s.setActiveProvider(id);
      s.setLocalLlmOnly(true);
      expect(s.getActiveProvider()).toBe('embedded');
    },
  );

  it('turning it on with Ollama on a non-loopback endpoint switches to embedded and keeps the endpoint', () => {
    const { s } = setup();
    s.setOllamaEndpoint('http://10.1.2.3:11434');
    s.setActiveProvider('ollama');
    s.setLocalLlmOnly(true);
    expect(s.getActiveProvider()).toBe('embedded');
    expect(s.getOllamaEndpoint()).toBe('http://10.1.2.3:11434');
  });

  it('turning it on leaves a local provider (embedded, loopback Ollama) active', () => {
    const { s } = setup();
    s.setActiveProvider('ollama');
    s.setLocalLlmOnly(true);
    expect(s.getActiveProvider()).toBe('ollama');
    const other = setup().s;
    other.setLocalLlmOnly(true);
    expect(other.getActiveProvider()).toBe('embedded');
  });

  it('turning it off changes nothing else', () => {
    const { s } = setup();
    s.setActiveProvider('openrouter');
    s.setLocalLlmOnly(true);
    s.setLocalLlmOnly(false);
    expect(s.getActiveProvider()).toBe('embedded');
    expect(s.setActiveProvider('openrouter')).toBe('openrouter');
  });
});

describe('enforcement while localLlmOnly is on (AC2)', () => {
  it.each([['openrouter'], ['direct'], ['cli:claude'], ['cli:codex'], ['cli:gemini']])(
    'setActiveProvider(%s) is refused with a clear error and the stored value is unchanged',
    (id) => {
      const { s, store } = setup();
      s.setActiveProvider('embedded');
      s.setLocalLlmOnly(true);
      let error;
      try {
        s.setActiveProvider(id);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe(LOCAL_ONLY_ERROR_CODE);
      expect(LOCAL_ONLY_ERROR_CODE).toBe('local_only');
      expect(error.message).toMatch(/Local LLM only/);
      expect(store.data.activeProvider).toBe('embedded');
      expect(s.getActiveProvider()).toBe('embedded');
    },
  );

  it('allows embedded and Ollama on a loopback endpoint', () => {
    const { s } = setup();
    s.setLocalLlmOnly(true);
    expect(s.setActiveProvider('ollama')).toBe('ollama');
    expect(s.setActiveProvider('embedded')).toBe('embedded');
  });

  it('refuses activating Ollama while its endpoint is non-loopback', () => {
    const { s, store } = setup();
    s.setActiveProvider('embedded');
    s.setOllamaEndpoint('http://10.1.2.3:11434');
    s.setLocalLlmOnly(true);
    expect(() => s.setActiveProvider('ollama')).toThrow(/Local LLM only/);
    try {
      s.setActiveProvider('ollama');
    } catch (err) {
      expect(err.code).toBe('local_only');
    }
    expect(store.data.activeProvider).toBe('embedded');
  });

  it('refuses saving a non-loopback endpoint while Ollama is active, keeping the stored endpoint', () => {
    const { s, store } = setup();
    s.setActiveProvider('ollama');
    s.setLocalLlmOnly(true);
    let error;
    try {
      s.setOllamaEndpoint('http://10.1.2.3:11434');
    } catch (err) {
      error = err;
    }
    expect(error?.code).toBe('local_only');
    expect(error.message).toMatch(/Local LLM only/);
    expect(store.data.ollamaEndpoint).toBeUndefined();
    expect(s.getOllamaEndpoint()).toBe('http://127.0.0.1:11434');
    expect(s.getActiveProvider()).toBe('ollama');
  });

  it('still lets a non-loopback endpoint be saved while Ollama is not active (it can not be used)', () => {
    const { s } = setup();
    s.setLocalLlmOnly(true);
    expect(s.setOllamaEndpoint('http://10.1.2.3:11434')).toBe('http://10.1.2.3:11434');
    expect(s.getActiveProvider()).toBe('embedded');
  });
});
