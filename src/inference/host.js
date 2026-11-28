// Inference host (epic 10 ASK-003, NFR-026). Runs node-llama-cpp in its own
// Electron utilityProcess, never in main or the renderer, and serves the
// protocol in src/shared/inferenceProtocol.js: load, generate (streamed),
// embed, cancel, unload and status, each request tagged with an id.
//
// - One model at a time: loading another model disposes the current one
//   first; loading the same model with the same options reuses it, so the
//   model stays resident between questions.
// - One generation at a time; a second generate is refused with 'busy'.
// - Embed (epic 16 SEMRET-002): the embedding model named by the request
//   loads on demand into its own slot beside the chat model and stays
//   resident. Batches run one at a time, in order. Generate requests take
//   priority: a queued batch does not start, and a running batch pauses
//   between texts, while any generate is pending (embedding yields to Ask).
//   Vectors are returned unit-normalised, so cosine is a dot product.
// - Backend: node-llama-cpp's auto-detection (CUDA, Vulkan or Metal, else
//   CPU), or CPU when the load asks for cpuOnly (FR-099). `build: 'never'`, so
//   a machine with no matching prebuilt fails clearly instead of compiling
//   llama.cpp (ASK-001).
// - Context size and threads come from free RAM and physical cores
//   (runtimeConfig.js).
// - Tool calls (epic 36 TOOLS-006): a generate with `tools` runs
//   LlamaChat.generateResponse with them as node-llama-cpp `functions`
//   without handlers, so the model's calls stop the generation and come back
//   in the result as toolCalls [{ id, name, arguments }] for the caller to
//   run. Tool results in the messages become functionCall items on the model
//   turn (toLlamaToolHistory). Without tools, LlamaChatSession runs as before.
// - Cancel aborts through the AbortSignal. node-llama-cpp 3.22.3 rejects an
//   aborted prompt with an AbortError even with stopOnAbortSignal, which is
//   treated as a clean cancel (ASK-001). A Stop during prompt processing is
//   not honoured by the runtime; main kills and restarts the host for that.
//
// - Runtime (NPX-005): node-llama-cpp is not a dependency of the published
//   package. loadLlamaModule imports it from where llamaRuntime.js resolves it
//   (the app's node_modules, or the --insight-runtime-dir main passes, i.e.
//   <userData>/runtime). When it is missing, load and embed answer with the
//   typed 'runtime_missing' error and the host keeps serving; the module is
//   resolved again on the next request, so an install needs no host restart.
//
// attachHost() takes the port and its dependencies, so unit tests drive it
// with a fake port and a stubbed node-llama-cpp. When this file is the
// utilityProcess entry it attaches to process.parentPort; when it is forked
// as a plain Node child process (the opt-in real-runtime test) it speaks the
// same protocol over process.send.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  INFERENCE_ERROR,
  INFERENCE_MSG,
  INFERENCE_OP,
  EMBED_DEFAULTS,
  isEmbedRequest,
  isOutOfMemoryMessage,
  unwrapMessage,
} from '../shared/inferenceProtocol.js';
import { deriveRuntimeConfig, deriveThreads } from './runtimeConfig.js';
import { createLlamaModuleLoader, runtimeDirFromArgv } from './llamaRuntime.js';

const ROLES = new Set(['system', 'user', 'assistant']);
const DEFAULT_MAX_TOKENS = 1024;
/** A URL scheme of two or more letters (a Windows drive letter has one). Models load from local files only (NFR-030). */
const URL_LIKE = /^[a-z][a-z0-9+.-]+:\/\//i;
/** Tokens left for the BOS/EOS node-llama-cpp adds to each embedded text. */
const EMBED_SPECIAL_TOKENS = 4;

/** True for the resolver's typed error: node-llama-cpp is not installed. */
const isRuntimeMissing = (err) => err?.code === INFERENCE_ERROR.RUNTIME_MISSING;

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const isAbortError = (err) => err?.name === 'AbortError';
const isPositiveInt = (x) => Number.isSafeInteger(x) && x > 0;

/** Scales a vector to unit length (a zero vector stays zero). */
export function normalizeVector(vector) {
  let sum = 0;
  for (const x of vector) sum += x * x;
  const n = Math.sqrt(sum);
  return n > 0 ? Array.from(vector, (x) => x / n) : Array.from(vector, () => 0);
}

class HostError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Splits chat messages into node-llama-cpp chat history plus the prompt (the
 * last message, which must come from the user).
 */
export function toChatHistory(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'generate needs a non-empty messages array');
  }
  for (const m of messages) {
    if (!m || !ROLES.has(m.role) || typeof m.content !== 'string') {
      throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'each message needs a role (system, user or assistant) and string content');
    }
  }
  const last = messages[messages.length - 1];
  if (last.role !== 'user') throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'the last message must be from the user');
  const history = messages.slice(0, -1).map((m) => {
    if (m.role === 'system') return { type: 'system', text: m.content };
    if (m.role === 'user') return { type: 'user', text: m.content };
    return { type: 'model', response: [m.content] };
  });
  return { history, prompt: last.content };
}

/** Validates generate's `tools` as [{ name, description, parameters }]; [] when absent. */
export function toToolDefinitions(tools) {
  if (tools === undefined || tools === null) return [];
  if (!Array.isArray(tools) || tools.some((t) => !t || typeof t.name !== 'string' || t.name === '')) {
    throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'tools must be an array of { name, description, parameters }');
  }
  return tools;
}

/** Tool definitions as node-llama-cpp ChatModelFunctions: no handlers, the caller runs the tools. */
export function toLlamaFunctions(tools) {
  return Object.fromEntries(
    tools.map((t) => [
      t.name,
      { description: typeof t.description === 'string' ? t.description : '', params: t.parameters ?? { type: 'object', properties: {} } },
    ]),
  );
}

const resultText = (content) => (typeof content === 'string' ? content : JSON.stringify(content ?? null));

/**
 * Splits chat messages with tool turns into node-llama-cpp chat history for
 * LlamaChat.generateResponse: an assistant turn's toolCalls, with the
 * matching { role: 'tool' } results, become functionCall items on that model
 * turn. The history ends with the last user message, or with the model turn
 * whose tool results the model now continues from.
 */
export function toLlamaToolHistory(messages, tools = []) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'generate needs a non-empty messages array');
  }
  const descriptions = new Map(tools.map((t) => [t.name, t.description]));
  const history = [];
  /** The model turn whose tool calls wait for results. */
  let pending = null;
  for (const m of messages) {
    if (m?.role === 'tool') {
      const call = pending?.calls.get(m.toolCallId);
      if (!call) throw new HostError(INFERENCE_ERROR.BAD_REQUEST, `the tool result ${JSON.stringify(m.toolCallId)} answers no tool call`);
      pending.calls.delete(m.toolCallId);
      const description = descriptions.get(call.name);
      pending.item.response.push({
        type: 'functionCall',
        name: call.name,
        ...(typeof description === 'string' ? { description } : {}),
        params: call.arguments ?? {},
        result: resultText(m.content),
        ...(pending.first ? { startsNewChunk: true } : {}),
      });
      pending.first = false;
      continue;
    }
    if (!m || !ROLES.has(m.role) || typeof m.content !== 'string') {
      throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'each message needs a role (system, user, assistant or tool) and string content');
    }
    pending = null;
    if (m.role === 'system') history.push({ type: 'system', text: m.content });
    else if (m.role === 'user') history.push({ type: 'user', text: m.content });
    else {
      const item = { type: 'model', response: m.content !== '' ? [m.content] : [] };
      history.push(item);
      if (Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
        pending = { item, calls: new Map(m.toolCalls.map((c) => [c?.id, c])), first: true };
      }
    }
  }
  const last = history[history.length - 1];
  const endsOnToolResult = last?.type === 'model' && last.response.some((r) => r?.type === 'functionCall');
  if (last?.type !== 'user' && !endsOnToolResult) {
    throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'the last message must be from the user or a tool result');
  }
  return history;
}

const defaultSystem = {
  freeMemBytes: () => os.freemem(),
  physicalCores: () => Math.max(1, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 2)),
  pid: () => process.pid,
};

const defaultStatSize = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

/**
 * @param {{on: Function, off?: Function, postMessage: Function}} port  process.parentPort, a process.send adapter or a fake
 * @param {object} [deps]
 * @param {() => Promise<object>} [deps.loadLlamaModule]  resolves to the node-llama-cpp module; rejects with
 *        code 'runtime_missing' when it isn't installed (default: llamaRuntime.js's loader)
 * @param {{freeMemBytes: () => number, physicalCores: () => number, pid: () => number}} [deps.system]
 * @param {(file: string) => number} [deps.statSize]
 */
export function attachHost(port, { loadLlamaModule = createLlamaModuleLoader({ runtimeDir: runtimeDirFromArgv(process.argv) }), system = defaultSystem, statSize = defaultStatSize } = {}) {
  const post = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // The parent is gone; nothing to report to.
    }
  };
  const reply = (id, op, result) => post({ type: INFERENCE_MSG.RESULT, id, op, result });
  const fail = (id, op, code, message) => post({ type: INFERENCE_MSG.ERROR, id: id ?? null, op: op ?? null, code, message });

  let llamaModulePromise = null;
  /** @type {{instance: any, cpuOnly: boolean} | null} */
  let llama = null;
  /** @type {{modelPath: string, key: string, model: any, context: any, sequence: any, info: object} | null} */
  let loaded = null;
  /** @type {{id: string, controller: AbortController} | null} */
  let running = null;
  /** Serialises load/unload so they never interleave. */
  let lifecycle = Promise.resolve();
  /** @type {{modelPath: string, key: string, model: any, context: any, contextSize: number, threads: number, dimensions: number|null} | null} */
  let embedLoaded = null;
  /** The embedding step in progress; the embedding model is not disposed under it. */
  let embedStep = Promise.resolve();
  /** Embed batches waiting their turn, in arrival order. */
  const embedQueue = [];
  let embedPumping = false;
  /** Generate requests received and not yet answered, including those waiting for a load. */
  let generatesPending = 0;
  let generateIdleWaiters = [];

  /** Resolves once no generate request is pending: embedding yields to Ask. */
  const generateIdle = () =>
    generatesPending === 0 ? Promise.resolve() : new Promise((resolve) => generateIdleWaiters.push(resolve));

  const getModule = () => {
    if (!llamaModulePromise) {
      const attempt = Promise.resolve().then(() => loadLlamaModule());
      llamaModulePromise = attempt;
      // A failed import (e.g. the runtime isn't installed yet) is retried on the next request.
      attempt.catch(() => {
        if (llamaModulePromise === attempt) llamaModulePromise = null;
      });
    }
    return llamaModulePromise;
  };

  async function disposeModel() {
    if (running) running.controller.abort();
    const current = loaded;
    loaded = null;
    if (!current) return;
    await current.context?.dispose?.();
    await current.model?.dispose?.();
  }

  async function disposeEmbedding() {
    await embedStep;
    const current = embedLoaded;
    embedLoaded = null;
    if (!current) return;
    await current.context?.dispose?.();
    await current.model?.dispose?.();
  }

  async function ensureLlama(cpuOnly) {
    if (llama && llama.cpuOnly === cpuOnly) return llama.instance;
    if (llama) {
      await disposeEmbedding(); // it lives on the old backend; the next batch reloads it
      const old = llama.instance;
      llama = null;
      await old?.dispose?.();
    }
    const mod = await getModule();
    const instance = await mod.getLlama({ gpu: cpuOnly ? false : 'auto', build: 'never' });
    llama = { instance, cpuOnly };
    return instance;
  }

  async function doLoad(modelPath, options) {
    const cpuOnly = options.cpuOnly === true;
    const key = JSON.stringify({ modelPath, cpuOnly, contextSize: options.contextSize ?? null, threads: options.threads ?? null });
    if (loaded && loaded.key === key) return { ...loaded.info, reused: true };

    const t0 = performance.now();
    await disposeModel();
    const instance = await ensureLlama(cpuOnly); // re-created when the backend changes
    const freeMemBytes = system.freeMemBytes(); // after the old model is freed, before the new one maps
    const physicalCores = Number.isFinite(instance.cpuMathCores) && instance.cpuMathCores > 0 ? instance.cpuMathCores : system.physicalCores();
    const runtime = deriveRuntimeConfig({
      freeMemBytes,
      physicalCores,
      modelSizeBytes: options.modelSizeBytes ?? statSize(modelPath),
      modelContextLength: options.modelContextLength,
      requestedContextSize: options.contextSize,
      threads: options.threads,
    });
    const model = await instance.loadModel({ modelPath });
    let context;
    try {
      context = await model.createContext({ contextSize: runtime.contextSize, threads: runtime.threads });
    } catch (err) {
      await model.dispose?.();
      throw err;
    }
    const sequence = context.getSequence();
    let gpuDevices = [];
    try {
      gpuDevices = (await instance.getGpuDeviceNames?.()) ?? [];
    } catch {
      gpuDevices = [];
    }
    const info = {
      modelPath,
      gpu: instance.gpu ?? false,
      gpuDevices,
      cpuOnly,
      contextSize: context.contextSize ?? runtime.contextSize,
      threads: runtime.threads,
      memoryLimited: runtime.memoryLimited,
      loadMs: Math.round(performance.now() - t0),
      reused: false,
    };
    loaded = { modelPath, key, model, context, sequence, info };
    return info;
  }

  function runLifecycle(fn) {
    const next = lifecycle.then(fn, fn);
    lifecycle = next.catch(() => {});
    return next;
  }

  async function handleLoad(msg) {
    const { id } = msg;
    if (typeof msg.modelPath !== 'string' || msg.modelPath === '') {
      fail(id, INFERENCE_OP.LOAD, INFERENCE_ERROR.BAD_REQUEST, 'load needs a modelPath');
      return;
    }
    const options = msg.options && typeof msg.options === 'object' ? msg.options : {};
    try {
      const info = await runLifecycle(() => doLoad(msg.modelPath, options));
      reply(id, INFERENCE_OP.LOAD, info);
    } catch (err) {
      if (isRuntimeMissing(err)) {
        fail(id, INFERENCE_OP.LOAD, INFERENCE_ERROR.RUNTIME_MISSING, errorMessage(err));
        return;
      }
      const message = errorMessage(err);
      const oom = isOutOfMemoryMessage(message);
      fail(
        id,
        INFERENCE_OP.LOAD,
        oom ? INFERENCE_ERROR.OOM : INFERENCE_ERROR.LOAD_FAILED,
        oom ? `Out of memory while loading the model: ${message}` : `Could not load the model: ${message}`,
      );
    }
  }

  async function grammarFor(format) {
    if (format == null || format === 'text') return undefined;
    const instance = llama?.instance;
    if (format === 'json') return instance.getGrammarFor('json');
    if (typeof format === 'object') return instance.createGrammarForJsonSchema(format);
    throw new HostError(INFERENCE_ERROR.BAD_REQUEST, `unknown format ${JSON.stringify(format)}`);
  }

  async function handleGenerate(msg) {
    generatesPending += 1;
    try {
      await runGenerate(msg);
    } finally {
      generatesPending -= 1;
      if (generatesPending === 0) {
        const waiters = generateIdleWaiters;
        generateIdleWaiters = [];
        for (const resolve of waiters) resolve();
      }
    }
  }

  async function runGenerate(msg) {
    const { id } = msg;
    let parsed;
    let tools;
    try {
      tools = toToolDefinitions(msg.tools);
      if (tools.length > 0 && msg.format != null && msg.format !== 'text') {
        throw new HostError(INFERENCE_ERROR.BAD_REQUEST, 'generate takes tools or a format, not both');
      }
      parsed = tools.length > 0 ? { history: toLlamaToolHistory(msg.messages, tools) } : toChatHistory(msg.messages);
    } catch (err) {
      fail(id, INFERENCE_OP.GENERATE, err.code ?? INFERENCE_ERROR.BAD_REQUEST, errorMessage(err));
      return;
    }
    await lifecycle; // a load in progress finishes first
    if (!loaded) {
      fail(id, INFERENCE_OP.GENERATE, INFERENCE_ERROR.NO_MODEL, 'no model loaded');
      return;
    }
    if (running) {
      fail(id, INFERENCE_OP.GENERATE, INFERENCE_ERROR.BUSY, 'a generation is already running');
      return;
    }
    const controller = new AbortController();
    running = { id, controller };
    const current = loaded;
    const mod = await getModule();
    let session = null;
    let text = '';
    let tokenCount = 0;
    let firstTokenMs = null;
    let toolCalls = null;
    const t0 = performance.now();
    const promptOptions = {
      maxTokens: Number.isFinite(msg.maxTokens) && msg.maxTokens > 0 ? msg.maxTokens : DEFAULT_MAX_TOKENS,
      temperature: Number.isFinite(msg.temperature) ? msg.temperature : 0,
      signal: controller.signal,
      stopOnAbortSignal: true,
      onTextChunk(chunk) {
        if (controller.signal.aborted || !chunk) return;
        firstTokenMs ??= Math.round(performance.now() - t0);
        text += chunk;
        tokenCount += 1;
        post({ type: INFERENCE_MSG.TOKEN, id, text: chunk });
      },
    };
    const ignoreAbort = (err) => {
      if (controller.signal.aborted || isAbortError(err)) return null;
      throw err;
    };
    try {
      if (tools.length > 0) {
        // LlamaChat rather than LlamaChatSession: the session would run function handlers itself.
        session = new mod.LlamaChat({ contextSequence: current.sequence, autoDisposeSequence: false });
        const response = await session
          .generateResponse(parsed.history, { ...promptOptions, functions: toLlamaFunctions(tools) })
          .catch(ignoreAbort);
        const calls = Array.isArray(response?.functionCalls) && !controller.signal.aborted ? response.functionCalls : [];
        toolCalls = calls.map((c, i) => ({ id: `${id}-call-${i + 1}`, name: c.functionName, arguments: c.params ?? {} }));
      } else {
        const grammar = await grammarFor(msg.format);
        session = new mod.LlamaChatSession({ contextSequence: current.sequence });
        session.setChatHistory(parsed.history);
        await session.prompt(parsed.prompt, { ...promptOptions, ...(grammar ? { grammar } : {}) }).catch(ignoreAbort);
      }
      reply(id, INFERENCE_OP.GENERATE, {
        text,
        cancelled: controller.signal.aborted,
        tokenCount,
        firstTokenMs,
        durationMs: Math.round(performance.now() - t0),
        ...(toolCalls ? { toolCalls } : {}),
      });
    } catch (err) {
      const message = errorMessage(err);
      const oom = isOutOfMemoryMessage(message);
      fail(
        id,
        INFERENCE_OP.GENERATE,
        err.code ?? (oom ? INFERENCE_ERROR.OOM : INFERENCE_ERROR.GENERATE_FAILED),
        oom ? `Out of memory while generating: ${message}` : message,
      );
    } finally {
      if (running?.id === id) running = null;
      try {
        session?.dispose?.({ disposeSequence: false });
      } catch {
        // The session is gone either way.
      }
    }
  }

  async function doLoadEmbedding(modelPath, options) {
    const contextSizeWanted = isPositiveInt(options.contextSize) ? options.contextSize : EMBED_DEFAULTS.contextSize;
    const threadsWanted = isPositiveInt(options.threads) ? options.threads : null;
    const key = JSON.stringify({ modelPath, contextSize: contextSizeWanted, threads: threadsWanted });
    if (embedLoaded && embedLoaded.key === key) return embedLoaded;

    await disposeEmbedding();
    // Share the chat model's backend when there is one, so loading the
    // embedding model never disposes the chat model.
    const instance = llama ? llama.instance : await ensureLlama(options.cpuOnly === true);
    const cores = Number.isFinite(instance.cpuMathCores) && instance.cpuMathCores > 0 ? instance.cpuMathCores : system.physicalCores();
    const threads = threadsWanted ?? deriveThreads(cores);
    const model = await instance.loadModel({ modelPath });
    let context;
    let contextSize;
    try {
      const trained = isPositiveInt(model.trainContextSize) ? model.trainContextSize : contextSizeWanted;
      contextSize = Math.min(contextSizeWanted, trained);
      context = await model.createEmbeddingContext({ contextSize, batchSize: contextSize, threads });
    } catch (err) {
      await model.dispose?.();
      throw err;
    }
    embedLoaded = {
      modelPath,
      key,
      model,
      context,
      contextSize,
      threads,
      dimensions: isPositiveInt(model.embeddingVectorSize) ? model.embeddingVectorSize : null,
    };
    return embedLoaded;
  }

  /** Embeds one text, capped at `cap` tokens. The embedding model is not disposed meanwhile. */
  function embedOne(current, text, cap) {
    const step = (async () => {
      let tokens = current.model.tokenize(text);
      const truncated = tokens.length > cap;
      if (truncated) tokens = tokens.slice(0, cap);
      const embedding = await current.context.getEmbeddingFor(tokens);
      return { vector: normalizeVector(embedding.vector), tokenCount: tokens.length, truncated };
    })();
    embedStep = step.then(
      () => {},
      () => {},
    );
    return step;
  }

  function failEmbed(id, err, { loading }) {
    const message = errorMessage(err);
    if (isRuntimeMissing(err)) {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.RUNTIME_MISSING, message);
    } else if (isOutOfMemoryMessage(message)) {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.OOM, `Out of memory while ${loading ? 'loading the embedding model' : 'embedding'}: ${message}`);
    } else if (loading) {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.LOAD_FAILED, `Could not load the embedding model: ${message}`);
    } else {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.EMBED_FAILED, `Embedding failed: ${message}`);
    }
  }

  async function runEmbed(msg) {
    const { id } = msg;
    const options = msg.options && typeof msg.options === 'object' ? msg.options : {};
    const load = () => runLifecycle(() => doLoadEmbedding(msg.modelPath, options));
    let current;
    try {
      current = await load();
    } catch (err) {
      failEmbed(id, err, { loading: true });
      return;
    }
    const maxTokens = isPositiveInt(msg.maxTokens) ? msg.maxTokens : EMBED_DEFAULTS.maxTokens;
    const t0 = performance.now();
    const vectors = [];
    const tokens = [];
    let truncated = 0;
    for (const text of msg.texts) {
      await generateIdle(); // Ask goes first, checked before every text
      if (embedLoaded !== current) {
        // Freed meanwhile (unload, or a backend switch for the chat model): load it again.
        try {
          current = await load();
        } catch (err) {
          failEmbed(id, err, { loading: true });
          return;
        }
      }
      try {
        const cap = Math.max(1, Math.min(maxTokens, current.contextSize - EMBED_SPECIAL_TOKENS));
        const one = await embedOne(current, text, cap);
        vectors.push(one.vector);
        tokens.push(one.tokenCount);
        if (one.truncated) truncated += 1;
      } catch (err) {
        failEmbed(id, err, { loading: false });
        return;
      }
    }
    reply(id, INFERENCE_OP.EMBED, {
      vectors,
      dimensions: current.dimensions ?? vectors[0]?.length ?? null,
      modelPath: current.modelPath,
      tokens,
      truncated,
      durationMs: Math.round(performance.now() - t0),
    });
  }

  async function pumpEmbedQueue() {
    if (embedPumping) return;
    embedPumping = true;
    try {
      while (embedQueue.length > 0) {
        await generateIdle(); // a queued batch never starts while a generate is pending
        await runEmbed(embedQueue.shift());
      }
    } finally {
      embedPumping = false;
    }
  }

  function handleEmbed(msg) {
    const { id } = msg;
    if (!isEmbedRequest(msg)) {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.BAD_REQUEST, 'embed needs a texts array of strings and a modelPath');
      return;
    }
    if (URL_LIKE.test(msg.modelPath)) {
      fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.BAD_REQUEST, 'embed loads models from a local path only');
      return;
    }
    if (msg.texts.length === 0) {
      reply(id, INFERENCE_OP.EMBED, {
        vectors: [],
        dimensions: embedLoaded?.modelPath === msg.modelPath ? embedLoaded.dimensions : null,
        modelPath: msg.modelPath,
        tokens: [],
        truncated: 0,
        durationMs: 0,
      });
      return;
    }
    embedQueue.push(msg);
    pumpEmbedQueue().catch((err) => fail(id, INFERENCE_OP.EMBED, INFERENCE_ERROR.EMBED_FAILED, errorMessage(err)));
  }

  function handleCancel(msg) {
    const hit = running && running.id === msg.targetId;
    if (hit) running.controller.abort();
    reply(msg.id, INFERENCE_OP.CANCEL, { cancelled: Boolean(hit) });
  }

  async function handleUnload(msg) {
    try {
      await runLifecycle(async () => {
        await disposeModel();
        await disposeEmbedding();
      });
      reply(msg.id, INFERENCE_OP.UNLOAD, { unloaded: true });
    } catch (err) {
      fail(msg.id, INFERENCE_OP.UNLOAD, INFERENCE_ERROR.LOAD_FAILED, errorMessage(err));
    }
  }

  function handleStatus(msg) {
    reply(msg.id, INFERENCE_OP.STATUS, {
      loaded: loaded !== null,
      modelPath: loaded?.modelPath ?? null,
      gpu: loaded ? loaded.info.gpu : (llama?.instance.gpu ?? null),
      cpuOnly: loaded ? loaded.info.cpuOnly : null,
      contextSize: loaded?.info.contextSize ?? null,
      threads: loaded?.info.threads ?? null,
      generating: running !== null,
      embeddingModelPath: embedLoaded?.modelPath ?? null,
      embedQueued: embedQueue.length,
      pid: system.pid(),
      rssBytes: process.memoryUsage().rss,
    });
  }

  const handlers = {
    [INFERENCE_OP.LOAD]: handleLoad,
    [INFERENCE_OP.GENERATE]: handleGenerate,
    [INFERENCE_OP.EMBED]: handleEmbed,
    [INFERENCE_OP.CANCEL]: handleCancel,
    [INFERENCE_OP.UNLOAD]: handleUnload,
    [INFERENCE_OP.STATUS]: handleStatus,
  };

  const onMessage = (raw) => {
    const msg = unwrapMessage(raw);
    if (!msg || msg.type !== INFERENCE_MSG.REQUEST) {
      fail(msg?.id, msg?.op, INFERENCE_ERROR.BAD_REQUEST, `unknown message type ${JSON.stringify(msg?.type)}`);
      return;
    }
    if (typeof msg.id !== 'string' || msg.id === '') {
      fail(null, msg.op, INFERENCE_ERROR.BAD_REQUEST, 'every request needs a string id');
      return;
    }
    const handler = handlers[msg.op];
    if (!handler) {
      fail(msg.id, msg.op, INFERENCE_ERROR.BAD_REQUEST, `unknown op ${JSON.stringify(msg.op)}`);
      return;
    }
    Promise.resolve(handler(msg)).catch((err) => fail(msg.id, msg.op, INFERENCE_ERROR.GENERATE_FAILED, errorMessage(err)));
  };

  port.on('message', onMessage);
  post({ type: INFERENCE_MSG.READY, pid: system.pid() });

  return {
    detach() {
      running?.controller.abort();
      port.off?.('message', onMessage);
    },
  };
}

// Entry point. Electron's utilityProcess exposes process.parentPort; a plain
// Node fork (the opt-in real-runtime test) has process.send instead.
const isEntry = (() => {
  try {
    return path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (process.parentPort) {
  attachHost(process.parentPort);
} else if (isEntry && typeof process.send === 'function') {
  attachHost({
    on: (event, fn) => process.on(event, fn),
    off: (event, fn) => process.off(event, fn),
    postMessage: (msg) => process.connected && process.send(msg),
  });
  process.on('disconnect', () => process.exit(0));
}
