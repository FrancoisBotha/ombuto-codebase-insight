// SEMRET-001 embed host: a draft of the `embed` op epic 16 ticket 2 adds to
// the Epic 10 inference host (src/inference/host.js). It speaks the same
// protocol (src/shared/inferenceProtocol.js: ready / request / result /
// error, every request tagged with an id) and loads models the same way:
// node-llama-cpp's getLlama with `build: 'never'`, CPU when cpuOnly (always,
// in this spike), threads from deriveThreads() of the physical cores.
//
//   op 'load'   { modelPath, options: { contextSize?, threads? } }
//               → { dims, contextSize, threads, gpu, loadMs }
//   op 'embed'  { texts: string[], maxTokens? }
//               → { vectors: number[][] (unit length), tokens: number[], truncated, ms }
//   op 'unload' {}
//
// The bench forks this file as a plain Node child process (as the Epic 10
// real-runtime test forks host.js) and talks over process.send.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INFERENCE_ERROR, INFERENCE_MSG, unwrapMessage } from '../../../src/shared/inferenceProtocol.js';
import { deriveThreads } from '../../../src/inference/runtimeConfig.js';

export const EMBED_OP = Object.freeze({ LOAD: 'load', EMBED: 'embed', UNLOAD: 'unload' });

const DEFAULT_CONTEXT = 2048;
const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

function unit(v) {
  let s = 0;
  for (const x of v) s += x * x;
  const n = Math.sqrt(s) || 1;
  return Array.from(v, (x) => x / n);
}

export function attachEmbedHost(port, { loadLlamaModule = () => import('node-llama-cpp') } = {}) {
  const post = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // parent gone
    }
  };
  const reply = (id, op, result) => post({ type: INFERENCE_MSG.RESULT, id, op, result });
  const fail = (id, op, code, message) => post({ type: INFERENCE_MSG.ERROR, id: id ?? null, op: op ?? null, code, message });

  let llama = null;
  let loaded = null;
  let queue = Promise.resolve();

  async function unload() {
    const cur = loaded;
    loaded = null;
    await cur?.context?.dispose?.();
    await cur?.model?.dispose?.();
  }

  async function load(msg) {
    const options = msg.options ?? {};
    const t0 = performance.now();
    await unload();
    if (!llama) {
      const mod = await loadLlamaModule();
      llama = await mod.getLlama({ gpu: false, build: 'never' });
    }
    const model = await llama.loadModel({ modelPath: msg.modelPath });
    const trained = Number.isFinite(model.trainContextSize) ? model.trainContextSize : DEFAULT_CONTEXT;
    const contextSize = Math.min(options.contextSize ?? DEFAULT_CONTEXT, trained);
    const threads = options.threads ?? deriveThreads(llama.cpuMathCores);
    const context = await model.createEmbeddingContext({ contextSize, batchSize: contextSize, threads });
    loaded = { model, context, contextSize };
    return {
      dims: model.embeddingVectorSize,
      contextSize,
      threads,
      gpu: llama.gpu ?? false,
      loadMs: Math.round(performance.now() - t0),
    };
  }

  async function embed(msg) {
    if (!loaded) {
      const err = new Error('no model loaded');
      err.code = INFERENCE_ERROR.NO_MODEL;
      throw err;
    }
    if (!Array.isArray(msg.texts)) {
      const err = new Error('embed needs a texts array');
      err.code = INFERENCE_ERROR.BAD_REQUEST;
      throw err;
    }
    // Leave room for the BOS/EOS tokens node-llama-cpp adds.
    const cap = Math.min(msg.maxTokens ?? Infinity, loaded.contextSize - 4);
    const t0 = performance.now();
    const vectors = [];
    const tokens = [];
    let truncated = 0;
    for (const text of msg.texts) {
      let toks = loaded.model.tokenize(text);
      if (toks.length > cap) {
        toks = toks.slice(0, cap);
        truncated++;
      }
      tokens.push(toks.length);
      const e = await loaded.context.getEmbeddingFor(toks);
      vectors.push(unit(e.vector));
    }
    return { vectors, tokens, truncated, ms: Math.round((performance.now() - t0) * 1000) / 1000 };
  }

  const ops = { [EMBED_OP.LOAD]: load, [EMBED_OP.EMBED]: embed, [EMBED_OP.UNLOAD]: async () => (await unload(), { unloaded: true }) };

  const onMessage = (raw) => {
    const msg = unwrapMessage(raw);
    if (!msg || msg.type !== INFERENCE_MSG.REQUEST || typeof msg.id !== 'string') {
      fail(msg?.id, msg?.op, INFERENCE_ERROR.BAD_REQUEST, 'bad request');
      return;
    }
    const op = ops[msg.op];
    if (!op) {
      fail(msg.id, msg.op, INFERENCE_ERROR.BAD_REQUEST, `unknown op ${JSON.stringify(msg.op)}`);
      return;
    }
    // One request at a time, in order, as the Epic 10 host serialises work.
    queue = queue.then(async () => {
      try {
        reply(msg.id, msg.op, await op(msg));
      } catch (err) {
        fail(msg.id, msg.op, err.code ?? INFERENCE_ERROR.LOAD_FAILED, errorMessage(err));
      }
    });
  };

  port.on('message', onMessage);
  post({ type: INFERENCE_MSG.READY, pid: process.pid });
  return { detach: () => port.off?.('message', onMessage) };
}

const isEntry = (() => {
  try {
    return path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isEntry && typeof process.send === 'function') {
  attachEmbedHost({
    on: (event, fn) => process.on(event, fn),
    off: (event, fn) => process.off(event, fn),
    postMessage: (msg) => process.connected && process.send(msg),
  });
  process.on('disconnect', () => process.exit(0));
}
