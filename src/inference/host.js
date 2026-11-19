// Inference host (epic 10 ASK-003, NFR-026). Runs node-llama-cpp in its own
// Electron utilityProcess, never in main or the renderer, and serves the
// protocol in src/shared/inferenceProtocol.js: load, generate (streamed),
// cancel, unload and status, each request tagged with an id.
//
// - One model at a time: loading another model disposes the current one
//   first; loading the same model with the same options reuses it, so the
//   model stays resident between questions.
// - One generation at a time; a second generate is refused with 'busy'.
// - Backend: node-llama-cpp's auto-detection (CUDA, Vulkan or Metal, else
//   CPU), or CPU when the load asks for cpuOnly (FR-099). `build: 'never'`, so
//   a machine with no matching prebuilt fails clearly instead of compiling
//   llama.cpp (ASK-001).
// - Context size and threads come from free RAM and physical cores
//   (runtimeConfig.js).
// - Cancel aborts through the AbortSignal. node-llama-cpp 3.22.3 rejects an
//   aborted prompt with an AbortError even with stopOnAbortSignal, which is
//   treated as a clean cancel (ASK-001). A Stop during prompt processing is
//   not honoured by the runtime; main kills and restarts the host for that.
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
  isOutOfMemoryMessage,
  unwrapMessage,
} from '../shared/inferenceProtocol.js';
import { deriveRuntimeConfig } from './runtimeConfig.js';

const ROLES = new Set(['system', 'user', 'assistant']);
const DEFAULT_MAX_TOKENS = 1024;

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const isAbortError = (err) => err?.name === 'AbortError';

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
 * @param {() => Promise<object>} [deps.loadLlamaModule]  resolves to the node-llama-cpp module
 * @param {{freeMemBytes: () => number, physicalCores: () => number, pid: () => number}} [deps.system]
 * @param {(file: string) => number} [deps.statSize]
 */
export function attachHost(port, { loadLlamaModule = () => import('node-llama-cpp'), system = defaultSystem, statSize = defaultStatSize } = {}) {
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

  const getModule = () => {
    llamaModulePromise ??= loadLlamaModule();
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

  async function ensureLlama(cpuOnly) {
    if (llama && llama.cpuOnly === cpuOnly) return llama.instance;
    if (llama) {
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
    const { id } = msg;
    let parsed;
    try {
      parsed = toChatHistory(msg.messages);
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
    const t0 = performance.now();
    try {
      const grammar = await grammarFor(msg.format);
      session = new mod.LlamaChatSession({ contextSequence: current.sequence });
      session.setChatHistory(parsed.history);
      await session
        .prompt(parsed.prompt, {
          maxTokens: Number.isFinite(msg.maxTokens) && msg.maxTokens > 0 ? msg.maxTokens : DEFAULT_MAX_TOKENS,
          temperature: Number.isFinite(msg.temperature) ? msg.temperature : 0,
          ...(grammar ? { grammar } : {}),
          signal: controller.signal,
          stopOnAbortSignal: true,
          onTextChunk(chunk) {
            if (controller.signal.aborted || !chunk) return;
            firstTokenMs ??= Math.round(performance.now() - t0);
            text += chunk;
            tokenCount += 1;
            post({ type: INFERENCE_MSG.TOKEN, id, text: chunk });
          },
        })
        .catch((err) => {
          if (controller.signal.aborted || isAbortError(err)) return;
          throw err;
        });
      reply(id, INFERENCE_OP.GENERATE, {
        text,
        cancelled: controller.signal.aborted,
        tokenCount,
        firstTokenMs,
        durationMs: Math.round(performance.now() - t0),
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

  function handleCancel(msg) {
    const hit = running && running.id === msg.targetId;
    if (hit) running.controller.abort();
    reply(msg.id, INFERENCE_OP.CANCEL, { cancelled: Boolean(hit) });
  }

  async function handleUnload(msg) {
    try {
      await runLifecycle(disposeModel);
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
      pid: system.pid(),
      rssBytes: process.memoryUsage().rss,
    });
  }

  const handlers = {
    [INFERENCE_OP.LOAD]: handleLoad,
    [INFERENCE_OP.GENERATE]: handleGenerate,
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
