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
// - The provider makes no network requests (NFR-027).
import path from 'node:path';
import { MODEL_STATE } from '../../models/modelStore.js';
import { findModel, modelFilename } from '../../models/modelRegistry.js';
import { createGenerationStream, PROVIDER_BADGES, PROVIDER_IDS, ProviderError } from './provider.js';

export const MODEL_NOT_DOWNLOADED = 'model not downloaded';

/**
 * @param {object} deps
 * @param {ReturnType<import('../inferenceClient.js').createInferenceClient>} deps.client
 * @param {{registry: object, getActiveModelId: () => string, getState: (id: string) => string}} deps.modelStore
 * @param {string} deps.modelsDir  <userData>/models
 * @param {() => {cpuOnly?: boolean, contextSize?: number, threads?: number}} [deps.getSettings]
 */
export function createEmbeddedProvider({ client, modelStore, modelsDir, getSettings = () => ({}) } = {}) {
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
    const model = findModel(modelStore.registry, id);
    const modelPath = path.join(modelsDir, modelFilename(model));
    const options = {
      ...settings(),
      ...(Number.isFinite(model.contextLength) ? { modelContextLength: model.contextLength } : {}),
      ...(Number.isFinite(model.sizeBytes) ? { modelSizeBytes: model.sizeBytes } : {}),
    };
    const current = client.loadedModel();
    if (
      current &&
      current.modelPath === modelPath &&
      current.cpuOnly === options.cpuOnly &&
      current.options?.contextSize === options.contextSize &&
      current.options?.threads === options.threads
    ) {
      return { ...current, modelId: id };
    }
    const info = await client.load(modelPath, options);
    return { ...info, modelId: id };
  }

  return {
    load,

    describe() {
      return {
        provider: PROVIDER_IDS.EMBEDDED,
        model: modelStore.getActiveModelId(),
        badge: PROVIDER_BADGES[PROVIDER_IDS.EMBEDDED],
      };
    },

    /** Frees the model in the host (e.g. before deleting its file). */
    unload() {
      return client.unload();
    },

    status() {
      return client.status();
    },

    /**
     * @param {{messages: {role: string, content: string}[], stream?: boolean, signal?: AbortSignal, format?: 'text'|'json'|object, maxTokens?: number, temperature?: number}} request
     */
    generate({ messages, stream = true, signal, format, maxTokens, temperature } = {}) {
      return createGenerationStream(async (push) => {
        const modelId = modelStore.getActiveModelId();
        const base = { provider: PROVIDER_IDS.EMBEDDED, model: modelId };
        if (signal?.aborted) return { ...base, text: '', cancelled: true, tokenCount: 0 };

        const info = await load({ modelId });
        const runtime = { gpu: info.gpu, contextSize: info.contextSize, threads: info.threads };
        if (signal?.aborted) return { ...base, ...runtime, text: '', cancelled: true, tokenCount: 0 };

        const handle = client.generate(messages, { format, maxTokens, temperature, onToken: stream ? push : undefined });
        const onAbort = () => client.cancel(handle.id);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const result = await handle.result;
          if (!stream && result.text) push(result.text);
          return { ...base, ...runtime, ...result };
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      });
    },
  };
}
