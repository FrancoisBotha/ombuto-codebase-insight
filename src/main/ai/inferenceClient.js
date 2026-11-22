// Main-side client for the inference host utilityProcess (epic 10 ASK-003,
// NFR-026). It forks src/inference/host.js lazily, speaks the protocol in
// src/shared/inferenceProtocol.js (every request has an id; replies and
// streamed tokens echo it) and keeps main safe from whatever happens there:
//
// - A crash, out-of-memory or outside kill of the host rejects every request
//   in flight with a readable InferenceError. Main keeps running, and the next
//   request forks a fresh host. The loaded model is forgotten, so callers (the
//   Embedded provider) reload it.
// - cancel(id) ends a generation within 1 s. Once tokens are flowing it aborts
//   through the host's AbortSignal (tens of ms in ASK-001). Before the first
//   token the runtime is still evaluating the prompt and ignores the signal,
//   so the host is killed and restarted instead (ASK-001 recommendation). If
//   an abort is not acknowledged within `cancelKillMs`, the host is killed too.
// - embed(texts) (epic 16 SEMRET-002) sends a batch to the host's embed op and
//   returns Float32Array vectors of the embedding model's dimension. The host
//   runs batches behind any generate request (embedding yields to Ask).
//
// Pure of Electron: main injects `fork` (a utilityProcess.fork wrapper); tests
// inject a fake child that runs the host in-process.
import {
  INFERENCE_ERROR,
  INFERENCE_MSG,
  INFERENCE_OP,
  isEmbedResult,
  isOutOfMemoryMessage,
  unwrapMessage,
} from '../../shared/inferenceProtocol.js';

/** Windows STATUS_NO_MEMORY, the exit code of a process that ran out of memory. */
const WIN_STATUS_NO_MEMORY = 0xc0000017;
/** Kill the host if an acknowledged-token generation hasn't stopped by then (NFR-026: within 1 s). */
export const DEFAULT_CANCEL_KILL_MS = 750;
export const DEFAULT_READY_TIMEOUT_MS = 30_000;

export class InferenceError extends Error {
  /**
   * @param {string} message
   * @param {{code?: string, exitCode?: number|null, cause?: unknown}} [details]
   */
  constructor(message, { code, exitCode, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'InferenceError';
    this.code = code ?? INFERENCE_ERROR.GENERATE_FAILED;
    if (exitCode !== undefined) this.exitCode = exitCode;
  }
}

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const withoutUndefined = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

/**
 * @typedef {object} EmbeddingModelRef
 * @property {string} modelPath     the local GGUF file
 * @property {number} [dimensions]  the registry's vector length; embed() checks every vector against it
 * @property {{cpuOnly?: boolean, contextSize?: number, threads?: number}} [options]
 */

/**
 * @param {object} deps
 * @param {() => {on: Function, postMessage: Function, kill: Function, pid?: number}} deps.fork
 * @param {number} [deps.cancelKillMs]
 * @param {number} [deps.readyTimeoutMs]
 * @param {(event: {code: number|null, expected: boolean, oom: boolean, message: string}) => void} [deps.onHostExit]
 * @param {(...args: any[]) => void} [deps.log]
 * @param {() => (EmbeddingModelRef | null | Promise<EmbeddingModelRef | null>)} [deps.resolveEmbeddingModel]
 *   the embedding model embed() uses when the call names none (SEMRET-002); null when none is downloaded
 */
export function createInferenceClient({
  fork,
  cancelKillMs = DEFAULT_CANCEL_KILL_MS,
  readyTimeoutMs = DEFAULT_READY_TIMEOUT_MS,
  onHostExit,
  log = console.error,
  resolveEmbeddingModel,
} = {}) {
  if (typeof fork !== 'function') throw new TypeError('createInferenceClient needs fork()');

  /** @type {null | {child: any, ready: Promise<void>, markReady: () => void, readyTimer: any, expectedExit: boolean, oom: boolean}} */
  let host = null;
  /** @type {Map<string, object>} */
  const pending = new Map();
  /** @type {null | {host: object, modelPath: string, options: object, info: object}} */
  let loaded = null;
  let seq = 0;
  let disposed = false;

  const nextId = () => `inf-${Date.now().toString(36)}-${(seq += 1)}`;

  function settle(id, ok, value) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.cancelTimer);
    if (ok) entry.resolve(value);
    else entry.reject(value);
  }

  function cancelledResult(entry) {
    return {
      text: entry.text,
      cancelled: true,
      tokenCount: entry.tokenCount,
      firstTokenMs: entry.firstTokenMs,
      durationMs: Math.round(performance.now() - entry.startedAt),
    };
  }

  function exitMessage(h, code) {
    if (h.oom || code === WIN_STATUS_NO_MEMORY) {
      return {
        code: INFERENCE_ERROR.OOM,
        message:
          'The inference host ran out of memory and stopped. Try a smaller model; the host will restart on the next request.',
      };
    }
    if (h.expectedExit) {
      return { code: INFERENCE_ERROR.HOST_EXITED, message: 'The inference host was restarted to stop a generation.' };
    }
    return {
      code: INFERENCE_ERROR.HOST_EXITED,
      message: `The inference host stopped unexpectedly (exit code ${code ?? 'unknown'}). It will restart on the next request.`,
    };
  }

  function handleExit(h, code) {
    clearTimeout(h.readyTimer);
    if (host === h) host = null;
    if (loaded?.host === h) loaded = null;
    const { code: errCode, message } = exitMessage(h, code);
    for (const [id, entry] of [...pending]) {
      if (entry.host === h) settle(id, false, new InferenceError(message, { code: errCode, exitCode: code ?? null }));
    }
    if (disposed) return;
    try {
      onHostExit?.({ code: code ?? null, expected: h.expectedExit, oom: errCode === INFERENCE_ERROR.OOM, message });
    } catch (err) {
      log('inferenceClient: onHostExit threw', err);
    }
  }

  function handleMessage(h, raw) {
    const msg = unwrapMessage(raw);
    if (!msg) return;
    if (msg.type === INFERENCE_MSG.READY) {
      h.markReady();
      return;
    }
    const entry = typeof msg.id === 'string' ? pending.get(msg.id) : undefined;
    switch (msg.type) {
      case INFERENCE_MSG.TOKEN: {
        if (!entry || entry.cancelled || typeof msg.text !== 'string') return;
        entry.gotToken = true;
        entry.firstTokenMs ??= Math.round(performance.now() - entry.startedAt);
        entry.text += msg.text;
        entry.tokenCount += 1;
        try {
          entry.onToken?.(msg.text);
        } catch (err) {
          log('inferenceClient: onToken threw', err);
        }
        return;
      }
      case INFERENCE_MSG.RESULT: {
        if (!entry) return;
        if (msg.op === INFERENCE_OP.LOAD && host === h) {
          loaded = { host: h, modelPath: msg.result?.modelPath, options: entry.options ?? {}, info: msg.result };
        } else if (msg.op === INFERENCE_OP.UNLOAD && loaded?.host === h) {
          loaded = null;
        }
        const result = msg.op === INFERENCE_OP.GENERATE ? { ...msg.result, cancelled: Boolean(msg.result?.cancelled || entry.cancelled) } : msg.result;
        settle(msg.id, true, result);
        return;
      }
      case INFERENCE_MSG.ERROR: {
        if (msg.code === INFERENCE_ERROR.OOM || isOutOfMemoryMessage(msg.message)) h.oom = true;
        if (!entry) {
          log('inferenceClient: host error', msg.code, msg.message);
          return;
        }
        if (msg.op === INFERENCE_OP.LOAD && loaded?.host === h) loaded = null;
        settle(msg.id, false, new InferenceError(msg.message ?? 'Inference failed', { code: msg.code }));
        return;
      }
      default:
        return;
    }
  }

  function startHost() {
    let child;
    try {
      child = fork();
    } catch (err) {
      throw new InferenceError(`Could not start the inference host: ${errorMessage(err)}`, {
        code: INFERENCE_ERROR.HOST_START_FAILED,
        cause: err,
      });
    }
    let markReady;
    const ready = new Promise((resolve) => (markReady = resolve));
    const h = { child, ready, markReady, readyTimer: null, expectedExit: false, oom: false };
    h.readyTimer = setTimeout(() => {
      log('inferenceClient: the inference host did not start in time; killing it');
      killHost(h);
    }, readyTimeoutMs);
    h.readyTimer.unref?.();
    ready.then(() => clearTimeout(h.readyTimer));
    child.on('message', (raw) => handleMessage(h, raw));
    child.on('exit', (code) => handleExit(h, code));
    // Electron's utilityProcess reports V8 fatal errors (e.g. heap OOM) before exiting.
    child.on('error', (type, location, report) => {
      if (isOutOfMemoryMessage(`${type} ${location ?? ''} ${report ?? ''}`)) h.oom = true;
      log('inferenceClient: inference host error', type, location);
    });
    host = h;
    return h;
  }

  function killHost(h) {
    h.expectedExit = true;
    if (host === h) host = null;
    if (loaded?.host === h) loaded = null;
    try {
      h.child.kill();
    } catch (err) {
      log('inferenceClient: kill failed', err);
    }
  }

  /**
   * Queues a request on the current host (forking one if needed) and returns
   * its id with a promise for the reply.
   */
  function request(op, payload, extra = {}) {
    const id = nextId();
    if (disposed) {
      return { id, promise: Promise.reject(new InferenceError('Inference client disposed', { code: INFERENCE_ERROR.DISPOSED })) };
    }
    let h;
    try {
      h = host ?? startHost();
    } catch (err) {
      return { id, promise: Promise.reject(err) };
    }
    const promise = new Promise((resolve, reject) => {
      pending.set(id, {
        op,
        host: h,
        resolve,
        reject,
        posted: false,
        cancelled: false,
        gotToken: false,
        text: '',
        tokenCount: 0,
        firstTokenMs: null,
        startedAt: performance.now(),
        cancelTimer: null,
        ...extra,
      });
    });
    h.ready.then(() => {
      const entry = pending.get(id);
      if (!entry) return;
      entry.posted = true;
      try {
        h.child.postMessage(withoutUndefined({ type: INFERENCE_MSG.REQUEST, op, id, ...payload }));
      } catch (err) {
        settle(id, false, new InferenceError(`Could not reach the inference host: ${errorMessage(err)}`, { code: INFERENCE_ERROR.HOST_EXITED, cause: err }));
      }
    });
    return { id, promise };
  }

  return {
    /**
     * Loads a model in the host, replacing any loaded model.
     * @param {string} modelPath
     * @param {{cpuOnly?: boolean, contextSize?: number, threads?: number, modelContextLength?: number, modelSizeBytes?: number}} [options]
     */
    load(modelPath, options = {}) {
      return request(INFERENCE_OP.LOAD, { modelPath, options }, { options }).promise;
    },

    /**
     * Starts a generation. Tokens arrive through `onToken`; `result` resolves
     * with {text, cancelled, tokenCount, firstTokenMs, durationMs}.
     * @param {{role: string, content: string}[]} messages
     * @param {{format?: 'text'|'json'|object, maxTokens?: number, temperature?: number, onToken?: (text: string) => void}} [options]
     * @returns {{id: string, result: Promise<object>}}
     */
    generate(messages, { format, maxTokens, temperature, onToken, tools } = {}) {
      const payload = { messages, format, maxTokens, temperature, ...(Array.isArray(tools) && tools.length > 0 ? { tools } : {}) };
      const { id, promise } = request(INFERENCE_OP.GENERATE, payload, { onToken });
      return { id, result: promise };
    },

    /**
     * Embeds a batch of texts with the embedding model (SEMRET-002) and
     * resolves with one unit-length Float32Array per text, each of the
     * model's dimension. The host loads the model on demand and runs the
     * batch behind any generate request (embedding yields to Ask).
     * @param {string[]} texts
     * @param {{modelPath?: string, dimensions?: number, options?: object, maxTokens?: number}} [opts]
     *   modelPath / dimensions / options override resolveEmbeddingModel()
     * @returns {Promise<Float32Array[]>}
     */
    async embed(texts, { modelPath, dimensions, options, maxTokens } = {}) {
      if (!Array.isArray(texts) || !texts.every((t) => typeof t === 'string')) {
        throw new InferenceError('embed needs an array of strings', { code: INFERENCE_ERROR.BAD_REQUEST });
      }
      if (texts.length === 0) return [];
      let ref = modelPath ? { modelPath, dimensions, options } : null;
      if (!ref) {
        const resolved = typeof resolveEmbeddingModel === 'function' ? await resolveEmbeddingModel() : null;
        if (resolved?.modelPath) ref = { ...resolved, dimensions: dimensions ?? resolved.dimensions, options: options ?? resolved.options };
      }
      if (!ref?.modelPath) {
        throw new InferenceError('No embedding model is downloaded.', { code: INFERENCE_ERROR.NO_MODEL });
      }
      const result = await request(INFERENCE_OP.EMBED, {
        texts,
        modelPath: ref.modelPath,
        maxTokens,
        options: ref.options,
      }).promise;
      const expected = Number.isSafeInteger(ref.dimensions) && ref.dimensions > 0 ? ref.dimensions : result?.dimensions;
      if (!isEmbedResult({ vectors: result?.vectors, dimensions: expected }) || result.vectors.length !== texts.length) {
        throw new InferenceError(
          `The embedding model returned vectors that do not match its dimension (${expected ?? 'unknown'}).`,
          { code: INFERENCE_ERROR.EMBED_FAILED },
        );
      }
      return result.vectors.map((v) => Float32Array.from(v));
    },

    /** Stops generation `id`. Returns false when it is unknown or already finished. */
    cancel(id) {
      const entry = pending.get(id);
      if (!entry || entry.op !== INFERENCE_OP.GENERATE) return false;
      if (entry.cancelled) return true;
      entry.cancelled = true;
      const h = entry.host;
      if (!entry.posted) {
        settle(id, true, cancelledResult(entry));
        return true;
      }
      if (!entry.gotToken) {
        // Still evaluating the prompt: the runtime ignores the signal here.
        settle(id, true, cancelledResult(entry));
        killHost(h);
        return true;
      }
      if (h === host) {
        request(INFERENCE_OP.CANCEL, { targetId: id }).promise.catch(() => {});
      }
      entry.cancelTimer = setTimeout(() => {
        if (!pending.has(id)) return;
        settle(id, true, cancelledResult(entry));
        killHost(h);
      }, cancelKillMs);
      entry.cancelTimer.unref?.();
      return true;
    },

    /** Frees the loaded model. Does not start a host just to unload. */
    async unload() {
      if (!host) {
        loaded = null;
        return { unloaded: true };
      }
      return request(INFERENCE_OP.UNLOAD, {}).promise;
    },

    /** Host status; {running: false, loaded: false} without starting a host. */
    async status() {
      if (!host) return { running: false, loaded: false, modelPath: null, gpu: null, generating: false };
      const result = await request(INFERENCE_OP.STATUS, {}).promise;
      return { running: true, ...result };
    },

    /** The model the current host has loaded ({modelPath, options, gpu, contextSize, threads, ...}), or null. */
    loadedModel() {
      return loaded ? { ...loaded.info, modelPath: loaded.modelPath, options: { ...loaded.options } } : null;
    },

    /** True while a host process is up. */
    isRunning() {
      return host !== null;
    },

    /** Kills the host (app quit) and rejects everything in flight. */
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of [...pending.keys()]) {
        settle(id, false, new InferenceError('Inference client disposed', { code: INFERENCE_ERROR.DISPOSED }));
      }
      if (host) killHost(host);
    },
  };
}
