// AI provider settings (epic 10 ASK-004), persisted in main with
// electron-store: the active provider ('embedded' by default, or 'ollama')
// the Ollama endpoint and model (FR-098), and the embedded runtime's "Use CPU
// only" switch (FR-099, ASK-007). Only a loopback Ollama endpoint
// is stored (NFR-017). `createProviderSettingsStore` takes any object with
// `get`/`set` so unit tests can use an in-memory store;
// `openProviderSettingsStore` wires the real electron-store.
import { PROVIDER_IDS } from '../ai/providers/provider.js';
import { validateOllamaEndpoint } from '../ai/providers/ollamaProvider.js';

/** The providers that can be active in this epic; Epic 11 and 13 add more. */
export const ACTIVE_PROVIDERS = Object.freeze([PROVIDER_IDS.EMBEDDED, PROVIDER_IDS.OLLAMA]);
export const DEFAULT_ACTIVE_PROVIDER = PROVIDER_IDS.EMBEDDED;

/** Ollama's standard port on the IPv4 loopback (avoids localhost resolving to ::1 first). */
export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = '';
export const DEFAULT_CPU_ONLY = false;

const ACTIVE_KEY = 'activeProvider';
const ENDPOINT_KEY = 'ollamaEndpoint';
const MODEL_KEY = 'ollamaModel';
const CPU_ONLY_KEY = 'cpuOnly';

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createProviderSettingsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createProviderSettingsStore needs a store with get(key, default) and set(key, value)');
  }

  const api = {
    /** The active provider id; the default when unset or corrupt. */
    getActiveProvider() {
      const value = store.get(ACTIVE_KEY, DEFAULT_ACTIVE_PROVIDER);
      return ACTIVE_PROVIDERS.includes(value) ? value : DEFAULT_ACTIVE_PROVIDER;
    },

    /** Stores 'embedded' or 'ollama' and returns it; throws on anything else, keeping the stored value. */
    setActiveProvider(value) {
      if (!ACTIVE_PROVIDERS.includes(value)) {
        throw new TypeError(`active provider must be one of ${ACTIVE_PROVIDERS.join(', ')}`);
      }
      store.set(ACTIVE_KEY, value);
      return value;
    },

    /** The stored Ollama endpoint; the default when unset, corrupt or not loopback. */
    getOllamaEndpoint() {
      const checked = validateOllamaEndpoint(store.get(ENDPOINT_KEY, DEFAULT_OLLAMA_ENDPOINT));
      return checked.ok ? checked.endpoint : DEFAULT_OLLAMA_ENDPOINT;
    },

    /**
     * Validates and normalises a loopback endpoint, stores it and returns it.
     * Throws a TypeError with the explanation otherwise (nothing is stored).
     */
    setOllamaEndpoint(value) {
      const checked = validateOllamaEndpoint(value);
      if (!checked.ok) {
        const err = new TypeError(checked.message);
        err.code = checked.code;
        throw err;
      }
      store.set(ENDPOINT_KEY, checked.endpoint);
      return checked.endpoint;
    },

    /** The stored Ollama model name; '' when unset or corrupt. */
    getOllamaModel() {
      const value = store.get(MODEL_KEY, DEFAULT_OLLAMA_MODEL);
      return typeof value === 'string' ? value.trim() : DEFAULT_OLLAMA_MODEL;
    },

    /** Stores the (trimmed) model name and returns it; '' clears it. Throws on non-strings. */
    setOllamaModel(value) {
      if (typeof value !== 'string') throw new TypeError('Ollama model must be a string');
      const name = value.trim();
      store.set(MODEL_KEY, name);
      return name;
    },

    /** FR-099 "Use CPU only" for the embedded runtime; false when unset or corrupt. */
    getCpuOnly() {
      return store.get(CPU_ONLY_KEY, DEFAULT_CPU_ONLY) === true;
    },

    /** Stores the boolean and returns it; throws on anything else, keeping the stored value. */
    setCpuOnly(value) {
      if (typeof value !== 'boolean') throw new TypeError('"Use CPU only" must be a boolean');
      store.set(CPU_ONLY_KEY, value);
      return value;
    },

    /** { endpoint, model } — the shape createOllamaProvider's getConfig expects. */
    getOllamaConfig() {
      return { endpoint: api.getOllamaEndpoint(), model: api.getOllamaModel() };
    },
  };
  return api;
}

/**
 * Opens the persistent provider settings store backed by electron-store. In
 * the Electron main process `cwd` may be omitted (defaults to userData);
 * outside Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'provider-settings')
 */
export async function openProviderSettingsStore({ cwd, name = 'provider-settings' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: {
      [ACTIVE_KEY]: DEFAULT_ACTIVE_PROVIDER,
      [ENDPOINT_KEY]: DEFAULT_OLLAMA_ENDPOINT,
      [MODEL_KEY]: DEFAULT_OLLAMA_MODEL,
      [CPU_ONLY_KEY]: DEFAULT_CPU_ONLY,
    },
  });
  return createProviderSettingsStore({ store });
}
