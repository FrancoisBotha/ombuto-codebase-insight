// ASK-001 spike: inference host. Runs node-llama-cpp inside an Electron
// utilityProcess (never in main or the renderer, NFR-026). Main drives it
// with the messages in HOST_MSG; the shape is a first draft of the protocol
// ASK-003 builds (load, generate streamed, cancel, unload, status).
//
// attachHost() takes the port and the node-llama-cpp module so unit tests
// drive it with fakes. When this file is the utilityProcess entry point it
// attaches itself to process.parentPort.
import { createPeakSampler, summariseGeneration } from './metrics.mjs';

export const HOST_MSG = Object.freeze({
  READY: 'ready',
  LOAD: 'load',
  LOADED: 'loaded',
  GENERATE: 'generate',
  TOKEN: 'token',
  DONE: 'done',
  CANCEL: 'cancel',
  UNLOAD: 'unload',
  UNLOADED: 'unloaded',
  STATUS: 'status',
  STATUS_REPLY: 'status-reply',
  ERROR: 'error',
});

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

/**
 * @param {{on: Function, postMessage: Function}} port  process.parentPort or a fake
 * @param {{llamaModule: {getLlama: Function, LlamaChatSession: Function}}} deps
 */
export function attachHost(port, { llamaModule }) {
  const post = (msg) => port.postMessage(msg);
  const rss = createPeakSampler(() => process.memoryUsage().rss);
  const timer = setInterval(() => rss.sample(), 50);
  timer.unref?.();
  rss.sample();

  let llama = null;
  let model = null;
  let context = null;
  let sequence = null;
  const running = new Map(); // id -> { controller, cancelAt }

  async function unload() {
    for (const g of running.values()) g.controller.abort();
    await context?.dispose?.();
    await model?.dispose?.();
    await llama?.dispose?.();
    llama = model = context = sequence = null;
  }

  async function handleLoad(msg) {
    try {
      await unload();
      const t0 = performance.now();
      llama = await llamaModule.getLlama({ gpu: msg.gpu ?? 'auto' });
      const t1 = performance.now();
      model = await llama.loadModel({ modelPath: msg.modelPath });
      const t2 = performance.now();
      context = await model.createContext({ contextSize: msg.contextSize ?? 4096 });
      sequence = context.getSequence();
      const t3 = performance.now();
      rss.sample();
      post({
        type: HOST_MSG.LOADED,
        gpu: llama.gpu,
        gpuDevices: await llama.getGpuDeviceNames?.(),
        vram: await llama.getVramState?.(),
        threads: llama.cpuMathCores,
        gpuLayers: model.gpuLayers,
        contextSize: context.contextSize,
        getLlamaMs: t1 - t0,
        loadModelMs: t2 - t1,
        createContextMs: t3 - t2,
        loadMs: t3 - t0,
      });
    } catch (err) {
      post({ type: HOST_MSG.ERROR, op: 'load', message: errorMessage(err) });
    }
  }

  async function handleGenerate(msg) {
    const { id } = msg;
    if (!model) {
      post({ type: HOST_MSG.ERROR, id, op: 'generate', message: 'no model loaded' });
      return;
    }
    const entry = { controller: new AbortController(), cancelAt: null };
    running.set(id, entry);
    let session = null;
    try {
      let prompt = msg.prompt;
      if (msg.truncateToTokens) prompt = model.detokenize(model.tokenize(prompt).slice(0, msg.truncateToTokens));
      const promptTokens = model.tokenize(prompt).length;
      await sequence.clearHistory?.(); // no KV-cache reuse between runs: every TTFT is a cold prompt
      session = new llamaModule.LlamaChatSession({ contextSequence: sequence });
      let genTokens = 0;
      let firstTokenMs = null;
      const startMs = performance.now();
      // Spike finding: in node-llama-cpp 3.22.3 an abort still rejects with an
      // AbortError despite stopOnAbortSignal (seen both mid-prompt and
      // mid-decode), so an abort is treated as a normal, cancelled finish.
      await session.prompt(prompt, {
        maxTokens: msg.maxTokens ?? 128,
        temperature: 0,
        signal: entry.controller.signal,
        stopOnAbortSignal: true,
        onToken(tokens) {
          if (firstTokenMs == null) firstTokenMs = performance.now();
          genTokens += tokens.length;
        },
        onTextChunk(text) {
          post({ type: HOST_MSG.TOKEN, id, text });
        },
      }).catch((err) => {
        if (!entry.controller.signal.aborted) throw err;
      });
      const endMs = performance.now();
      rss.sample();
      const aborted = entry.controller.signal.aborted;
      post({
        type: HOST_MSG.DONE,
        id,
        metrics: {
          ...summariseGeneration({ startMs, firstTokenMs, endMs, genTokens, promptTokens }),
          aborted,
          cancelToStopMs: aborted && entry.cancelAt != null ? endMs - entry.cancelAt : null,
        },
      });
    } catch (err) {
      post({ type: HOST_MSG.ERROR, id, op: 'generate', message: errorMessage(err) });
    } finally {
      running.delete(id);
      session?.dispose?.({ disposeSequence: false });
    }
  }

  function handleCancel(msg) {
    const g = running.get(msg.id);
    if (!g) return;
    g.cancelAt = performance.now();
    g.controller.abort();
  }

  function handleStatus() {
    const now = rss.sample();
    const maxRssBytes = (process.resourceUsage?.().maxRSS ?? 0) * 1024;
    post({
      type: HOST_MSG.STATUS_REPLY,
      gpu: llama ? llama.gpu : null,
      rssBytes: now,
      peakRssBytes: Math.max(rss.peak(), maxRssBytes),
      pid: process.pid,
    });
  }

  const handlers = {
    [HOST_MSG.LOAD]: handleLoad,
    [HOST_MSG.GENERATE]: handleGenerate,
    [HOST_MSG.CANCEL]: handleCancel,
    [HOST_MSG.STATUS]: handleStatus,
    [HOST_MSG.UNLOAD]: async () => {
      await unload();
      post({ type: HOST_MSG.UNLOADED });
    },
  };

  const onMessage = (e) => {
    const msg = e && 'data' in e ? e.data : e;
    const h = handlers[msg?.type];
    if (h) h(msg);
    else post({ type: HOST_MSG.ERROR, message: `unknown message ${msg?.type}` });
  };
  port.on('message', onMessage);
  post({ type: HOST_MSG.READY, pid: process.pid });
  return {
    detach() {
      clearInterval(timer);
      port.off?.('message', onMessage);
    },
  };
}

if (process.parentPort) {
  const llamaModule = await import('node-llama-cpp');
  attachHost(process.parentPort, { llamaModule });
}
