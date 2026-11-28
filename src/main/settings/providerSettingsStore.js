// AI provider settings (epic 10 ASK-004, epic 11 GUARD-003), persisted in
// main with electron-store:
// - the active provider: 'embedded' (default), 'ollama', 'openrouter' or
//   'direct' (the Direct API, FR-069);
// - the Ollama endpoint and model (FR-098). A non-loopback endpoint is stored
//   too (GUARD-003 lifts NFR-017) and reported remote, so it goes through the
//   outbound guard;
// - the embedded runtime's "Use CPU only" switch (FR-099, ASK-007);
// - OpenRouter (FR-068): model, routing preferences and allowed providers;
// - the Direct API (FR-069): provider (anthropic | openai), a model per
//   provider, and "ask before each request" (default off);
// - the local CLI providers (epic 13 LCLI-002, FR-083): a command template per
//   CLI, stored as an argument array (never a shell string), editable and
//   resettable to its guardrails-on default, and the run timeout (NFR-022);
// - "Let the CLI read the repo directly (bypasses guardrails)" (epic 13
//   LCLI-003, FR-084): cliBypassGuard (default off) and a separate bypass
//   template per CLI that may enable read-only tools only
//   (cliTemplates.validateBypassTemplate);
// - the selected CLI (epic 13 LCLI-005): the one Settings → Local CLI shows,
//   tests and activates ('cli:claude' by default);
// - the code map run timeout (epic 26 CMAP-002, FR-163): 5 to 60 minutes,
//   default 30, apart from the CLI run timeout;
// - "Local LLM only" (epic 43 LOCLLM-001): localLlmOnly, default off. Turning
//   it on moves a remote active provider (OpenRouter, Direct API, a CLI, Ollama
//   on a non-loopback endpoint) to embedded; the endpoint value is kept. While
//   it is on, setActiveProvider refuses the remote ids, Ollama can't be made
//   active with a non-loopback endpoint, and a non-loopback endpoint can't be
//   saved while Ollama is active. Each refusal throws an Error with code
//   'local_only' and stores nothing.
// Model ids live here, never in code: the remote models default to '' (none
// chosen). API keys are NOT here: they live in the safeStorage key store
// (apiKeyStore.js, NFR-020).
// `createProviderSettingsStore` takes any object with `get`/`set` so unit
// tests can use an in-memory store; `openProviderSettingsStore` wires the real
// electron-store.
import { PROVIDER_IDS } from '../ai/providers/provider.js';
import { validateOllamaEndpoint } from '../ai/providers/ollamaProvider.js';
import {
  CLI_PROVIDER_IDS,
  DEFAULT_CLI_TEMPLATES,
  DEFAULT_CLI_BYPASS_TEMPLATES,
  DEFAULT_CLI_TIMEOUT_MS,
  MIN_CLI_TIMEOUT_MS,
  MAX_CLI_TIMEOUT_MS,
  isCliProviderId,
  validateCliTemplate,
  validateBypassTemplate,
} from '../ai/providers/cli/cliTemplates.js';

export { MIN_CLI_TIMEOUT_MS, MAX_CLI_TIMEOUT_MS };

/** The active provider value for the Direct API; the concrete provider is getDirectProvider(). */
export const DIRECT_ACTIVE_PROVIDER = 'direct';

/** The providers that can be active, including the local CLI providers (Epic 13). */
export const ACTIVE_PROVIDERS = Object.freeze([
  PROVIDER_IDS.EMBEDDED,
  PROVIDER_IDS.OLLAMA,
  PROVIDER_IDS.OPENROUTER,
  DIRECT_ACTIVE_PROVIDER,
  ...CLI_PROVIDER_IDS,
]);
export const DEFAULT_ACTIVE_PROVIDER = PROVIDER_IDS.EMBEDDED;

/** Ollama's standard port on the IPv4 loopback (avoids localhost resolving to ::1 first). */
export const DEFAULT_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';
export const DEFAULT_OLLAMA_MODEL = '';
export const DEFAULT_CPU_ONLY = false;

/** The Direct API providers (FR-069). */
export const DIRECT_PROVIDERS = Object.freeze([PROVIDER_IDS.ANTHROPIC, PROVIDER_IDS.OPENAI]);
export const DEFAULT_DIRECT_PROVIDER = PROVIDER_IDS.ANTHROPIC;

/** OpenRouter routing sort orders; '' leaves the choice to OpenRouter's default load balancing. */
export const OPENROUTER_SORTS = Object.freeze(['', 'price', 'throughput', 'latency']);
export const OPENROUTER_DATA_COLLECTION = Object.freeze(['allow', 'deny']);
/** Privacy-leaning default: route only to providers that don't retain or train on prompts. */
export const DEFAULT_OPENROUTER_ROUTING = Object.freeze({ sort: '', allowFallbacks: true, dataCollection: 'deny' });

export const DEFAULT_ASK_BEFORE_EACH_REQUEST = false;

/** FR-084 "Let the CLI read the repo directly (bypasses guardrails)": off by default. */
export const DEFAULT_CLI_BYPASS_GUARD = false;

/** The CLI Settings → Local CLI selects first (LCLI-005). */
export const DEFAULT_SELECTED_CLI = CLI_PROVIDER_IDS[0];

/** The code map run timeout (FR-163): 5 to 60 minutes, default 30. */
export const MIN_CODEMAP_TIMEOUT_MS = 5 * 60_000;
export const MAX_CODEMAP_TIMEOUT_MS = 60 * 60_000;
export const DEFAULT_CODEMAP_TIMEOUT_MS = 30 * 60_000;

/** "Local LLM only" (epic 43): off by default. */
export const DEFAULT_LOCAL_LLM_ONLY = false;

/** The error code of a change "Local LLM only" refuses. */
export const LOCAL_ONLY_ERROR_CODE = 'local_only';

/** True for an active provider id that sends requests off this machine whatever its config (Ollama depends on its endpoint). */
export const isRemoteProviderId = (id) => id === PROVIDER_IDS.OPENROUTER || id === DIRECT_ACTIVE_PROVIDER || isCliProviderId(id);

function localOnlyError(message) {
  const err = new Error(message);
  err.code = LOCAL_ONLY_ERROR_CODE;
  return err;
}

const ACTIVE_KEY = 'activeProvider';
const LOCAL_LLM_ONLY_KEY = 'localLlmOnly';
const ENDPOINT_KEY = 'ollamaEndpoint';
const MODEL_KEY = 'ollamaModel';
const CPU_ONLY_KEY = 'cpuOnly';
const OPENROUTER_MODEL_KEY = 'openRouterModel';
const OPENROUTER_ROUTING_KEY = 'openRouterRouting';
const OPENROUTER_ALLOWED_KEY = 'openRouterAllowedProviders';
const DIRECT_PROVIDER_KEY = 'directProvider';
const DIRECT_MODELS_KEY = 'directModels';
const ASK_BEFORE_KEY = 'askBeforeEachRequest';
const CLI_TEMPLATES_KEY = 'cliTemplates';
const CLI_TIMEOUT_KEY = 'cliTimeoutMs';
const CLI_BYPASS_KEY = 'cliBypassGuard';
const CLI_BYPASS_TEMPLATES_KEY = 'cliBypassTemplates';
const CLI_SELECTED_KEY = 'cliSelected';
const CODEMAP_TIMEOUT_KEY = 'codemapTimeoutMs';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const trimmedString = (value) => (typeof value === 'string' ? value.trim() : '');

function readRouting(value) {
  if (!isPlainObject(value)) return { ...DEFAULT_OPENROUTER_ROUTING };
  return {
    sort: OPENROUTER_SORTS.includes(value.sort) ? value.sort : DEFAULT_OPENROUTER_ROUTING.sort,
    allowFallbacks: typeof value.allowFallbacks === 'boolean' ? value.allowFallbacks : DEFAULT_OPENROUTER_ROUTING.allowFallbacks,
    dataCollection: OPENROUTER_DATA_COLLECTION.includes(value.dataCollection)
      ? value.dataCollection
      : DEFAULT_OPENROUTER_ROUTING.dataCollection,
  };
}

/** Trimmed, de-duplicated, non-empty provider slugs, in order. */
const cleanSlugs = (list) => [...new Set(list.map((p) => p.trim()).filter((p) => p !== ''))];

function modelString(value, what) {
  if (typeof value !== 'string') throw new TypeError(`${what} model must be a string`);
  return value.trim();
}

function assertCliProvider(value) {
  if (!isCliProviderId(value)) throw new TypeError(`CLI provider must be one of ${CLI_PROVIDER_IDS.join(', ')}`);
}

const validTimeout = (ms) => Number.isInteger(ms) && ms >= MIN_CLI_TIMEOUT_MS && ms <= MAX_CLI_TIMEOUT_MS;
const validCodemapTimeout = (ms) => Number.isInteger(ms) && ms >= MIN_CODEMAP_TIMEOUT_MS && ms <= MAX_CODEMAP_TIMEOUT_MS;

function assertDirectProvider(value) {
  if (!DIRECT_PROVIDERS.includes(value)) {
    throw new TypeError(`Direct API provider must be one of ${DIRECT_PROVIDERS.join(', ')}`);
  }
}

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

    /**
     * Stores an ACTIVE_PROVIDERS value and returns it; throws on anything else, keeping the stored value.
     * While "Local LLM only" is on, a remote id, or Ollama with a non-loopback endpoint, is refused (code local_only).
     */
    setActiveProvider(value) {
      if (!ACTIVE_PROVIDERS.includes(value)) {
        throw new TypeError(`active provider must be one of ${ACTIVE_PROVIDERS.join(', ')}`);
      }
      if (api.getLocalLlmOnly()) {
        if (isRemoteProviderId(value)) {
          throw localOnlyError(`"Local LLM only" is on: ${value} sends requests to an external LLM service and can't be selected.`);
        }
        if (value === PROVIDER_IDS.OLLAMA && api.isOllamaRemote()) {
          throw localOnlyError(
            `"Local LLM only" is on: Ollama can't be selected while its endpoint (${api.getOllamaEndpoint()}) is not on this machine. Use localhost, 127.0.0.1 or ::1.`,
          );
        }
      }
      store.set(ACTIVE_KEY, value);
      return value;
    },

    // --- Local LLM only (epic 43) -----------------------------------------------------

    /** "Local LLM only"; false when unset or corrupt. */
    getLocalLlmOnly() {
      return store.get(LOCAL_LLM_ONLY_KEY, DEFAULT_LOCAL_LLM_ONLY) === true;
    },

    /**
     * Stores the boolean and returns it; throws on anything else, keeping the stored value. Turning it on while a
     * remote provider (OpenRouter, Direct API, a CLI, Ollama on a non-loopback endpoint) is active makes embedded
     * the active provider; the Ollama endpoint is kept.
     */
    setLocalLlmOnly(value) {
      if (typeof value !== 'boolean') throw new TypeError('"Local LLM only" must be a boolean');
      if (value) {
        const active = api.getActiveProvider();
        if (isRemoteProviderId(active) || (active === PROVIDER_IDS.OLLAMA && api.isOllamaRemote())) {
          store.set(ACTIVE_KEY, PROVIDER_IDS.EMBEDDED);
        }
      }
      store.set(LOCAL_LLM_ONLY_KEY, value);
      return value;
    },

    // --- Ollama ---------------------------------------------------------------------

    /** The stored Ollama endpoint (loopback or remote); the default when unset or corrupt. */
    getOllamaEndpoint() {
      const checked = validateOllamaEndpoint(store.get(ENDPOINT_KEY, DEFAULT_OLLAMA_ENDPOINT));
      return checked.ok ? checked.endpoint : DEFAULT_OLLAMA_ENDPOINT;
    },

    /**
     * Validates and normalises an http(s) endpoint (loopback or remote), stores
     * it and returns it. Throws a TypeError with the explanation otherwise
     * (nothing is stored).
     */
    setOllamaEndpoint(value) {
      const checked = validateOllamaEndpoint(value);
      if (!checked.ok) {
        const err = new TypeError(checked.message);
        err.code = checked.code;
        throw err;
      }
      if (checked.remote && api.getLocalLlmOnly() && api.getActiveProvider() === PROVIDER_IDS.OLLAMA) {
        throw localOnlyError(
          `"Local LLM only" is on: ${checked.endpoint} is not on this machine, so it can't be saved while Ollama is the active provider. Use localhost, 127.0.0.1 or ::1.`,
        );
      }
      store.set(ENDPOINT_KEY, checked.endpoint);
      return checked.endpoint;
    },

    /** True when the stored Ollama endpoint is not on a loopback host; it is then guarded like any remote provider. */
    isOllamaRemote() {
      return validateOllamaEndpoint(api.getOllamaEndpoint()).remote === true;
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

    // --- OpenRouter (FR-068) --------------------------------------------------------

    /** The OpenRouter model id (e.g. 'vendor/model'); '' when none is chosen. */
    getOpenRouterModel() {
      return trimmedString(store.get(OPENROUTER_MODEL_KEY, ''));
    },

    /** Stores the (trimmed) model id and returns it; '' clears it. Throws on non-strings. */
    setOpenRouterModel(value) {
      const name = modelString(value, 'OpenRouter');
      store.set(OPENROUTER_MODEL_KEY, name);
      return name;
    },

    /** { sort, allowFallbacks, dataCollection }; corrupt fields fall back to the defaults. */
    getOpenRouterRouting() {
      return readRouting(store.get(OPENROUTER_ROUTING_KEY, DEFAULT_OPENROUTER_ROUTING));
    },

    /** Merges a partial routing patch into the stored routing and returns it; throws (storing nothing) on a bad field. */
    setOpenRouterRouting(patch) {
      if (!isPlainObject(patch)) throw new TypeError('OpenRouter routing must be an object');
      if (patch.sort !== undefined && !OPENROUTER_SORTS.includes(patch.sort)) {
        throw new TypeError(`OpenRouter sort must be one of ${OPENROUTER_SORTS.map((v) => `'${v}'`).join(', ')}`);
      }
      if (patch.allowFallbacks !== undefined && typeof patch.allowFallbacks !== 'boolean') {
        throw new TypeError('OpenRouter allowFallbacks must be a boolean');
      }
      if (patch.dataCollection !== undefined && !OPENROUTER_DATA_COLLECTION.includes(patch.dataCollection)) {
        throw new TypeError(`OpenRouter dataCollection must be one of ${OPENROUTER_DATA_COLLECTION.join(', ')}`);
      }
      const current = api.getOpenRouterRouting();
      const next = {
        sort: patch.sort ?? current.sort,
        allowFallbacks: patch.allowFallbacks ?? current.allowFallbacks,
        dataCollection: patch.dataCollection ?? current.dataCollection,
      };
      store.set(OPENROUTER_ROUTING_KEY, next);
      return next;
    },

    /** The allowed OpenRouter provider slugs (sent as provider.only); [] allows any. */
    getOpenRouterAllowedProviders() {
      const value = store.get(OPENROUTER_ALLOWED_KEY, []);
      return Array.isArray(value) ? cleanSlugs(value.filter((p) => typeof p === 'string')) : [];
    },

    /** Stores the trimmed, de-duplicated slugs and returns them. Throws unless given an array of strings. */
    setOpenRouterAllowedProviders(list) {
      if (!Array.isArray(list) || !list.every((p) => typeof p === 'string')) {
        throw new TypeError('OpenRouter allowed providers must be an array of strings');
      }
      const slugs = cleanSlugs(list);
      store.set(OPENROUTER_ALLOWED_KEY, slugs);
      return slugs;
    },

    /** { model, routing, allowedProviders } — the shape the OpenRouter client's getConfig expects. */
    getOpenRouterConfig() {
      return {
        model: api.getOpenRouterModel(),
        routing: api.getOpenRouterRouting(),
        allowedProviders: api.getOpenRouterAllowedProviders(),
      };
    },

    // --- Direct API (FR-069) --------------------------------------------------------

    /** 'anthropic' or 'openai'; the default when unset or corrupt. */
    getDirectProvider() {
      const value = store.get(DIRECT_PROVIDER_KEY, DEFAULT_DIRECT_PROVIDER);
      return DIRECT_PROVIDERS.includes(value) ? value : DEFAULT_DIRECT_PROVIDER;
    },

    /** Stores 'anthropic' or 'openai' and returns it; throws on anything else, keeping the stored value. */
    setDirectProvider(value) {
      assertDirectProvider(value);
      store.set(DIRECT_PROVIDER_KEY, value);
      return value;
    },

    /** The model id for `provider` (default: the current Direct API provider); '' when none is chosen. */
    getDirectModel(provider = api.getDirectProvider()) {
      const models = store.get(DIRECT_MODELS_KEY, {});
      return isPlainObject(models) ? trimmedString(models[provider]) : '';
    },

    /** Stores the (trimmed) model id for `provider` (default: the current Direct API provider) and returns it. */
    setDirectModel(value, provider = api.getDirectProvider()) {
      assertDirectProvider(provider);
      const name = modelString(value, 'Direct API');
      const stored = store.get(DIRECT_MODELS_KEY, {});
      store.set(DIRECT_MODELS_KEY, { ...(isPlainObject(stored) ? stored : {}), [provider]: name });
      return name;
    },

    /** { provider, model } for the current Direct API provider — what the Direct API clients' getConfig expects. */
    getDirectConfig() {
      const provider = api.getDirectProvider();
      return { provider, model: api.getDirectModel(provider) };
    },

    /** FR-069 "Show exactly what will be sent and ask before each request"; false when unset or corrupt. */
    getAskBeforeEachRequest() {
      return store.get(ASK_BEFORE_KEY, DEFAULT_ASK_BEFORE_EACH_REQUEST) === true;
    },

    /** Stores the boolean and returns it; throws on anything else, keeping the stored value. */
    setAskBeforeEachRequest(value) {
      if (typeof value !== 'boolean') throw new TypeError('"Ask before each request" must be a boolean');
      store.set(ASK_BEFORE_KEY, value);
      return value;
    },

    // --- Local CLI providers (FR-083, NFR-022) --------------------------------------

    /** The CLI's command template (a fresh array); its default when unset or corrupt. */
    getCliTemplate(id) {
      assertCliProvider(id);
      const stored = store.get(CLI_TEMPLATES_KEY, {});
      const value = isPlainObject(stored) ? stored[id] : undefined;
      if (value !== undefined) {
        try {
          return validateCliTemplate(value);
        } catch {
          // corrupt: fall back to the default
        }
      }
      return [...DEFAULT_CLI_TEMPLATES[id]];
    },

    /** Validates and stores the CLI's template (an argument array), returning a copy. Throws a TypeError, storing nothing, otherwise. */
    setCliTemplate(id, args) {
      assertCliProvider(id);
      const checked = validateCliTemplate(args);
      const stored = store.get(CLI_TEMPLATES_KEY, {});
      store.set(CLI_TEMPLATES_KEY, { ...(isPlainObject(stored) ? stored : {}), [id]: checked });
      return [...checked];
    },

    /** Drops the CLI's stored template, so its guardrails-on default applies again; returns the default. */
    resetCliTemplate(id) {
      assertCliProvider(id);
      const stored = store.get(CLI_TEMPLATES_KEY, {});
      const next = { ...(isPlainObject(stored) ? stored : {}) };
      delete next[id];
      store.set(CLI_TEMPLATES_KEY, next);
      return [...DEFAULT_CLI_TEMPLATES[id]];
    },

    /** True when the CLI runs its default template. */
    isCliTemplateDefault(id) {
      const current = api.getCliTemplate(id);
      const def = DEFAULT_CLI_TEMPLATES[id];
      return current.length === def.length && current.every((a, i) => a === def[i]);
    },

    /** The CLI run timeout in milliseconds; the default when unset or out of range. */
    getCliTimeoutMs() {
      const value = store.get(CLI_TIMEOUT_KEY, DEFAULT_CLI_TIMEOUT_MS);
      return validTimeout(value) ? value : DEFAULT_CLI_TIMEOUT_MS;
    },

    /** Stores an integer timeout within [MIN_CLI_TIMEOUT_MS, MAX_CLI_TIMEOUT_MS] and returns it; throws otherwise. */
    setCliTimeoutMs(value) {
      if (!validTimeout(value)) {
        throw new TypeError(`The CLI timeout must be a whole number of milliseconds from ${MIN_CLI_TIMEOUT_MS} to ${MAX_CLI_TIMEOUT_MS}`);
      }
      store.set(CLI_TIMEOUT_KEY, value);
      return value;
    },

    /** FR-084 "Let the CLI read the repo directly"; false when unset or corrupt. */
    getCliBypassGuard() {
      return store.get(CLI_BYPASS_KEY, DEFAULT_CLI_BYPASS_GUARD) === true;
    },

    /** Stores the boolean and returns it; throws on anything else, keeping the stored value. */
    setCliBypassGuard(value) {
      if (typeof value !== 'boolean') throw new TypeError('"Let the CLI read the repo directly" must be a boolean');
      store.set(CLI_BYPASS_KEY, value);
      return value;
    },

    /** The CLI's bypass template (a fresh array); its default when unset, corrupt or not read-only. */
    getCliBypassTemplate(id) {
      assertCliProvider(id);
      const stored = store.get(CLI_BYPASS_TEMPLATES_KEY, {});
      const value = isPlainObject(stored) ? stored[id] : undefined;
      if (value !== undefined) {
        try {
          return validateBypassTemplate(id, value);
        } catch {
          // corrupt or write-capable: fall back to the default
        }
      }
      return [...DEFAULT_CLI_BYPASS_TEMPLATES[id]];
    },

    /** Validates (read-only tools only) and stores the CLI's bypass template, returning a copy. Throws a TypeError, storing nothing, otherwise. */
    setCliBypassTemplate(id, args) {
      assertCliProvider(id);
      const checked = validateBypassTemplate(id, args);
      const stored = store.get(CLI_BYPASS_TEMPLATES_KEY, {});
      store.set(CLI_BYPASS_TEMPLATES_KEY, { ...(isPlainObject(stored) ? stored : {}), [id]: checked });
      return [...checked];
    },

    /** Drops the CLI's stored bypass template; returns the default. */
    resetCliBypassTemplate(id) {
      assertCliProvider(id);
      const stored = store.get(CLI_BYPASS_TEMPLATES_KEY, {});
      const next = { ...(isPlainObject(stored) ? stored : {}) };
      delete next[id];
      store.set(CLI_BYPASS_TEMPLATES_KEY, next);
      return [...DEFAULT_CLI_BYPASS_TEMPLATES[id]];
    },

    /** True when the CLI runs its default bypass template. */
    isCliBypassTemplateDefault(id) {
      const current = api.getCliBypassTemplate(id);
      const def = DEFAULT_CLI_BYPASS_TEMPLATES[id];
      return current.length === def.length && current.every((a, i) => a === def[i]);
    },

    /** The selected CLI provider id (LCLI-005); the default when unset or corrupt. */
    getSelectedCli() {
      const value = store.get(CLI_SELECTED_KEY, DEFAULT_SELECTED_CLI);
      return isCliProviderId(value) ? value : DEFAULT_SELECTED_CLI;
    },

    /** Stores a CLI provider id and returns it; throws on anything else, keeping the stored value. */
    setSelectedCli(id) {
      assertCliProvider(id);
      store.set(CLI_SELECTED_KEY, id);
      return id;
    },

    /** The code map run timeout in milliseconds; the default when unset or out of range. */
    getCodemapTimeoutMs() {
      const value = store.get(CODEMAP_TIMEOUT_KEY, DEFAULT_CODEMAP_TIMEOUT_MS);
      return validCodemapTimeout(value) ? value : DEFAULT_CODEMAP_TIMEOUT_MS;
    },

    /** Stores an integer timeout within [MIN_CODEMAP_TIMEOUT_MS, MAX_CODEMAP_TIMEOUT_MS] and returns it; throws otherwise. */
    setCodemapTimeoutMs(value) {
      if (!validCodemapTimeout(value)) {
        throw new TypeError(`The code map timeout must be a whole number of milliseconds from ${MIN_CODEMAP_TIMEOUT_MS} to ${MAX_CODEMAP_TIMEOUT_MS}`);
      }
      store.set(CODEMAP_TIMEOUT_KEY, value);
      return value;
    },

    /** { args, timeoutMs, bypass, bypassArgs } — the shape the CLI provider's getConfig expects. */
    getCliConfig(id) {
      return {
        args: api.getCliTemplate(id),
        timeoutMs: api.getCliTimeoutMs(),
        bypass: api.getCliBypassGuard(),
        bypassArgs: api.getCliBypassTemplate(id),
      };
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
      [OPENROUTER_MODEL_KEY]: '',
      [OPENROUTER_ROUTING_KEY]: { ...DEFAULT_OPENROUTER_ROUTING },
      [OPENROUTER_ALLOWED_KEY]: [],
      [DIRECT_PROVIDER_KEY]: DEFAULT_DIRECT_PROVIDER,
      [DIRECT_MODELS_KEY]: {},
      [ASK_BEFORE_KEY]: DEFAULT_ASK_BEFORE_EACH_REQUEST,
      [CLI_TEMPLATES_KEY]: {},
      [CLI_TIMEOUT_KEY]: DEFAULT_CLI_TIMEOUT_MS,
      [CLI_BYPASS_KEY]: DEFAULT_CLI_BYPASS_GUARD,
      [CLI_BYPASS_TEMPLATES_KEY]: {},
      [CLI_SELECTED_KEY]: DEFAULT_SELECTED_CLI,
      [CODEMAP_TIMEOUT_KEY]: DEFAULT_CODEMAP_TIMEOUT_MS,
      [LOCAL_LLM_ONLY_KEY]: DEFAULT_LOCAL_LLM_ONLY,
    },
  });
  return createProviderSettingsStore({ store });
}
