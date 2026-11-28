// The Embedded provider (epic 10 ASK-003): the default local provider. It
// runs the active registry model in the inference host through the inference
// client, and implements the provider interface in ./provider.js.
//
// - Only a model in state 'ready' (ASK-002 model store: downloaded and
//   SHA-256-verified) is loaded; anything else fails with
//   'model not downloaded'.
// - The model stays resident between generations. After a host crash or a
//   cancel that restarted the host, the next generate reloads it.
// - The 'cpuOnly' setting (FR-099 "Use CPU only") is read on every load and
//   passed to the host, which then skips GPU detection.
// - budgetInfo() reports the host's context size, the backend and the prompt
//   throughput measured from previous answers, for the Ask snippet budget
//   (ASK-011, ../snippetBudget.js).
// - The local AI runtime (NPX-005): node-llama-cpp is installed on demand.
//   When resolveRuntime() reports it 'missing', load and generate fail with
//   code 'runtime_missing' before any host starts (and the host's own
//   runtime_missing answer keeps that code), so the renderer can offer
//   "Install local AI runtime".
// - The provider makes no network requests (NFR-027).
// - Tool calls (TOOLS-006, FR-203): generate({ tools }) forwards the
//   definitions to the host, which runs them as node-llama-cpp functions and
//   returns the calls as toolCalls. supportsTools() is false for a registry
//   model flagged functionCalling: false.
import path from 'node:path';
import { MODEL_STATE } from '../../models/modelStore.js';
import { findModel, modelFilename } from '../../models/modelRegistry.js';
import { createGenerationStream, PROVIDER_BADGES, PROVIDER_IDS, ProviderError } from './provider.js';
import { normalizeTools, toolSupport } from './tools.js';
import { backendClass, estimatePromptTokens } from '../snippetBudget.js';

export const MODEL_NOT_DOWNLOADED = 'model not downloaded';
export const RUNTIME_NOT_INSTALLED = 'local AI runtime not installed';

/** Throughput measurements kept per loaded model (the slowest is used). */
export const THROUGHPUT_SAMPLES = 3;
/** Shorter prompts are dominated by fixed costs and aren't measured. */
export const MIN_MEASURED_PROMPT_TOKENS = 256;

/**
 * @param {object} deps
 * @param {ReturnType<import('../inferenceClient.js').createInferenceClient>} deps.client
 * @param {{registry: object, getActiveModelId: () => string, getState: (id: string) => string}} deps.modelStore
 * @param {string} deps.modelsDir  <userData>/models
 * @param {() => {cpuOnly?: boolean, contextSize?: number, threads?: number}} [deps.getSettings]
 * @param {() => {status: 'bundled'|'installed'|'missing'}} [deps.resolveRuntime]  where node-llama-cpp is
 *        (src/inference/llamaRuntime.js); without it the runtime counts as present
 */
export function createEmbeddedProvider({ client, modelStore, modelsDir, getSettings = () => ({}), resolveRuntime = null } = {}) {
  if (!client || typeof client.load !== 'function' || typeof client.generate !== 'function') {
    throw new TypeError('createEmbeddedProvider needs an inference client');
  }
  if (!modelStore || typeof modelStore.getState !== 'function' || typeof modelStore.getActiveModelId !== 'function') {
    throw new TypeError('createEmbeddedProvider needs a model store');
  }
  if (typeof modelsDir !== 'string' || modelsDir === '') throw new TypeError('createEmbeddedProvider needs a modelsDir');

  const settings = () => {
    const s = getSettings() ?? {};
    return {
      cpuOnly: s.cpuOnly === true,
      ...(Number.isFinite(s.contextSize) ? { contextSize: s.contextSize } : {}),
      ...(Number.isFinite(s.threads) ? { threads: s.threads } : {}),
    };
  };

  // Prompt throughput (ASK-011, NFR-028), per loaded model and runtime: the
  // estimated prompt tokens of each first-attempt answer over its time to
  // first token. The slowest of the last few is used, so one fast outlier
  // (e.g. a prompt the KV cache mostly covered) can't inflate the budget.
  let throughputKey = null;
  let samples = [];
  const runtimeKey = (info) =>
    info ? JSON.stringify([info.modelPath, info.gpu ?? null, info.cpuOnly ?? null, info.contextSize ?? null, info.threads ?? null]) : null;

  function recordSample(info, tokensPerSec) {
    const key = runtimeKey(info);
    if (key === null || !Number.isFinite(tokensPerSec) || tokensPerSec <= 0) return;
    if (key !== throughputKey) {
      throughputKey = key;
      samples = [];
    }
    samples.push(tokensPerSec);
    if (samples.length > THROUGHPUT_SAMPLES) samples.shift();
  }

  /** Records the answer's prompt throughput, unless it isn't a fair measurement. */
  function measure(info, messages, result) {
    // A retry re-sends the first prompt, which the context mostly still holds.
    if (!Array.isArray(messages) || messages.some((m) => m?.role === 'assistant')) return;
    const promptTokens = estimatePromptTokens(messages);
    const ms = result?.firstTokenMs;
    if (promptTokens < MIN_MEASURED_PROMPT_TOKENS || !Number.isFinite(ms) || ms <= 0) return;
    recordSample(info, promptTokens / (ms / 1000));
  }

  /** True when node-llama-cpp is neither bundled nor installed. */
  function runtimeMissing() {
    if (typeof resolveRuntime !== 'function') return false;
    try {
      return resolveRuntime()?.status === 'missing';
    } catch {
      return false;
    }
  }

  /** The model path and load options for `id` (the model must be in the registry). */
  function loadTarget(id) {
    const model = findModel(modelStore.registry, id);
    const modelPath = path.join(modelsDir, modelFilename(model));
    const options = {
      ...settings(),
      ...(Number.isFinite(model.contextLength) ? { modelContextLength: model.contextLength } : {}),
      ...(Number.isFinite(model.sizeBytes) ? { modelSizeBytes: model.sizeBytes } : {}),
    };
    return { modelPath, options };
  }

  /** The host's loaded model when it matches the target, else null. */
  function residentFor({ modelPath, options }) {
    const current = client.loadedModel();
    if (
      current &&
      current.modelPath === modelPath &&
      current.cpuOnly === options.cpuOnly &&
      current.options?.contextSize === options.contextSize &&
      current.options?.threads === options.threads
    ) {
      return current;
    }
    return null;
  }

  /** Loads `modelId` (default: the active model), reusing it when already resident. */
  async function load({ modelId } = {}) {
    const id = modelId ?? modelStore.getActiveModelId();
    const state = modelStore.getState(id);
    if (state !== MODEL_STATE.READY) {
      throw new ProviderError(MODEL_NOT_DOWNLOADED, {
        code: 'model_not_downloaded',
        provider: PROVIDER_IDS.EMBEDDED,
        modelId: id,
        state,
      });
    }
    if (runtimeMissing()) {
      throw new ProviderError(RUNTIME_NOT_INSTALLED, { code: 'runtime_missing', provider: PROVIDER_IDS.EMBEDDED, modelId: id });
    }
    const target = loadTarget(id);
    const current = residentFor(target);
    if (current) return { ...current, modelId: id };
    const info = await client.load(target.modelPath, target.options);
    // A host that benchmarks the prompt at load can report it here.
    if (Number.isFinite(info?.promptTokensPerSec)) recordSample(info, info.promptTokensPerSec);
    return { ...info, modelId: id };
  }

  /**
   * True when the next generate would first load the model (ASK-012: the Ask
   * screen shows that as its own 'Loading model' step). False when it is
   * resident, and when it isn't ready: then there is nothing to load and
   * generate fails with 'model not downloaded'. Never starts a host.
   */
  function needsLoad({ modelId } = {}) {
    const id = modelId ?? modelStore.getActiveModelId();
    let state;
    try {
      state = modelStore.getState(id);
    } catch {
      return false;
    }
    if (state !== MODEL_STATE.READY || runtimeMissing()) return false;
    return residentFor(loadTarget(id)) === null;
  }

  return {
    load,
    needsLoad,

    /**
     * For the Ask snippet budget (ASK-011): loads the active model if needed
     * (as generate would), then reports the host's context, the backend class
     * and the measured prompt throughput (null until an answer measured it).
     *
     * @returns {Promise<{contextSize: number|null, backend: 'cpu'|'gpu', promptTokensPerSec: number|null}>}
     */
    async budgetInfo() {
      const info = await load();
      const key = runtimeKey(info);
      const measured = key !== null && key === throughputKey && samples.length > 0 ? Math.min(...samples) : null;
      return {
        contextSize: Number.isFinite(info.contextSize) ? info.contextSize : null,
        backend: backendClass(info.gpu),
        promptTokensPerSec: measured,
      };
    },

    describe() {
      return {
        provider: PROVIDER_IDS.EMBEDDED,
        model: modelStore.getActiveModelId(),
        badge: PROVIDER_BADGES[PROVIDER_IDS.EMBEDDED],
      };
    },

    /** Whether the active model takes tool definitions: not when the registry flags it functionCalling: false. */
    async supportsTools() {
      let id;
      try {
        id = modelStore.getActiveModelId();
      } catch (err) {
        return toolSupport(false, err?.message ?? String(err));
      }
      const model = findModel(modelStore.registry, id);
      if (!model) return toolSupport(false, `The local model "${id}" isn't in the model list.`);
      if (model.functionCalling === false) {
        return toolSupport(false, `The local model "${model.name ?? id}" doesn't support tool calls. Choose another model in Settings → LLM Provider.`);
      }
      return toolSupport(true);
    },

    /** Frees the model in the host (e.g. before deleting its file). */
    unload() {
      return client.unload();
    },

    status() {
      return client.status();
    },

    /**
     * `modelId` overrides the active model (the local-LLM guard tier's model
     * override, LCLI-004); by default the active model answers.
     *
     * @param {{messages: object[], stream?: boolean, signal?: AbortSignal, format?: 'text'|'json'|object, maxTokens?: number, temperature?: number, modelId?: string, tools?: object[]}} request
     */
    generate({ messages, stream = true, signal, format, maxTokens, temperature, modelId: requestedModelId, tools } = {}) {
      return createGenerationStream(async (push) => {
        const toolDefs = normalizeTools(tools);
        const modelId = typeof requestedModelId === 'string' && requestedModelId ? requestedModelId : modelStore.getActiveModelId();
        const base = { provider: PROVIDER_IDS.EMBEDDED, model: modelId };
        if (signal?.aborted) return { ...base, text: '', cancelled: true, tokenCount: 0 };

        const info = await load({ modelId });
        const runtime = { gpu: info.gpu, contextSize: info.contextSize, threads: info.threads };
        if (signal?.aborted) return { ...base, ...runtime, text: '', cancelled: true, tokenCount: 0 };

        const handle = client.generate(messages, {
          format,
          maxTokens,
          temperature,
          onToken: stream ? push : undefined,
          ...(toolDefs.length > 0 ? { tools: toolDefs } : {}),
        });
        const onAbort = () => client.cancel(handle.id);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const result = await handle.result;
          measure(info, messages, result);
          if (!stream && result.text) push(result.text);
          return { ...base, ...runtime, ...result, ...(toolDefs.length > 0 ? { toolCalls: Array.isArray(result.toolCalls) ? result.toolCalls : [] } : {}) };
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      });
    },
  };
}
