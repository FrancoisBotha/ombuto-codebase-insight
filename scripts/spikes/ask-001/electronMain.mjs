// ASK-001 spike bench. Electron main entry (no window). For each model and
// backend it forks the inference host as a utilityProcess, loads the model,
// runs ~3k-token prompts, measures cancel, reads peak RAM, then shows that
// killing the host mid-generation leaves main running and a fresh host
// serves the next request. Finally it runs the 3-node LangGraph toy graph in
// main with the real host as its generator. Not wired into the app.
//
// Run:  npx electron scripts/spikes/ask-001/electronMain.mjs
// Env:  ASK001_MODELS_DIR  folder holding the two GGUF files
//       (default %LOCALAPPDATA%/ombuto-insight-spike/models)
//       ASK001_QUICK=1     one model, CPU+GPU, fewer runs (smoke check)
import { app, utilityProcess } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_MSG } from './inferenceHost.mjs';
import { buildSpikePrompt } from './prompt.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const modelsDir =
  process.env.ASK001_MODELS_DIR ??
  path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'ombuto-insight-spike', 'models');
const QUICK = process.env.ASK001_QUICK === '1';

const MODELS = [
  { id: 'qwen2.5-coder-1.5b-instruct-q4_k_m', file: 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf' },
  { id: 'qwen2.5-coder-3b-instruct-q4_k_m', file: 'qwen2.5-coder-3b-instruct-q4_k_m.gguf' },
].slice(0, QUICK ? 1 : 2);
const BACKENDS = [
  { label: 'gpu-auto', gpu: 'auto' },
  { label: 'cpu', gpu: false },
];
const PROMPT_TOKENS = 3000;
const MAX_TOKENS = 128;
const RUNS = QUICK ? 1 : 2;

const log = (...a) => console.log('[ask-001]', ...a);
const round = (v, d = 0) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);

// Main-side heartbeat: proves main keeps running while the host works or dies.
const heartbeat = { ticks: 0, maxLagMs: 0, last: performance.now() };
setInterval(() => {
  const now = performance.now();
  heartbeat.maxLagMs = Math.max(heartbeat.maxLagMs, now - heartbeat.last - 20);
  heartbeat.last = now;
  heartbeat.ticks += 1;
}, 20);

class Host {
  constructor() {
    this.forkAt = performance.now();
    this.child = utilityProcess.fork(path.join(here, 'inferenceHost.mjs'), [], {
      serviceName: 'ask-001-inference-host',
      stdio: 'inherit',
    });
    this.listeners = new Set();
    this.exited = new Promise((resolve) => this.child.once('exit', (code) => resolve({ code, at: performance.now() })));
    this.child.on('message', (m) => {
      for (const l of [...this.listeners]) l(m);
    });
    this.ready = this.next(HOST_MSG.READY).then((m) => ({ ...m, forkToReadyMs: performance.now() - this.forkAt }));
  }
  send(msg) {
    this.child.postMessage(msg);
  }
  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  next(type, pred = () => true) {
    return new Promise((resolve, reject) => {
      const off = this.on((m) => {
        if (m.type === HOST_MSG.ERROR && (!m.id || pred(m))) {
          off();
          reject(new Error(`host error (${m.op ?? '?'}): ${m.message}`));
        } else if (m.type === type && pred(m)) {
          off();
          resolve(m);
        }
      });
    });
  }
  async load(modelPath, gpu) {
    this.send({ type: HOST_MSG.LOAD, modelPath, gpu, contextSize: 4096 });
    return this.next(HOST_MSG.LOADED);
  }
  async status() {
    this.send({ type: HOST_MSG.STATUS });
    return this.next(HOST_MSG.STATUS_REPLY);
  }
  /** Generate; `onToken(text, count)` may return 'cancel' to send CANCEL. */
  async generate(id, prompt, { maxTokens = MAX_TOKENS, truncateToTokens, onToken } = {}) {
    let count = 0;
    let cancelSentAt = null;
    const sentAt = performance.now();
    let firstTokenAtMain = null;
    const off = this.on((m) => {
      if (m.type !== HOST_MSG.TOKEN || m.id !== id) return;
      count += 1;
      firstTokenAtMain ??= performance.now();
      if (onToken?.(m.text, count) === 'cancel' && cancelSentAt == null) this.cancel(id, (cancelSentAt = performance.now()));
    });
    const done = this.next(HOST_MSG.DONE, (m) => m.id === id);
    this.send({ type: HOST_MSG.GENERATE, id, prompt, maxTokens, truncateToTokens });
    const res = await done;
    off();
    return {
      ...res.metrics,
      mainTtftMs: firstTokenAtMain == null ? null : firstTokenAtMain - sentAt,
      mainCancelToDoneMs: cancelSentAt == null ? null : performance.now() - cancelSentAt,
      _cancelSentAt: cancelSentAt,
      sentAt,
    };
  }
  cancel(id) {
    this.send({ type: HOST_MSG.CANCEL, id });
  }
  appMetrics() {
    const pm = app.getAppMetrics().find((p) => p.pid === this.child.pid);
    return pm?.memory ?? null; // KB; peakWorkingSetSize is Windows-only
  }
  kill() {
    return this.child.kill();
  }
}

function roundMetrics(m) {
  return {
    promptTokens: m.promptTokens,
    genTokens: m.genTokens,
    ttftMs: round(m.ttftMs),
    mainTtftMs: round(m.mainTtftMs),
    tokensPerSec: round(m.tokensPerSec, 1),
    promptTokensPerSec: round(m.promptTokensPerSec, 0),
    totalMs: round(m.totalMs),
  };
}

async function benchConfig(model, backend, prompt) {
  const modelPath = path.join(modelsDir, model.file);
  const host = new Host();
  const ready = await host.ready;
  log(`${model.id} / ${backend.label}: host ready in ${round(ready.forkToReadyMs)} ms, loading`);
  const loaded = await host.load(modelPath, backend.gpu);
  log(`  loaded on ${loaded.gpu} in ${round(loaded.loadMs)} ms`);
  const runs = [];
  for (let i = 0; i < RUNS; i += 1) {
    const r = await host.generate(`${backend.label}-${i}`, prompt, { truncateToTokens: PROMPT_TOKENS });
    runs.push(roundMetrics(r));
    log(`  run ${i}: ttft ${round(r.ttftMs)} ms, ${round(r.tokensPerSec, 1)} tok/s, prompt ${r.promptTokens} tok`);
  }
  // Cancel during decode: after 10 tokens of a long answer.
  const cDecode = await host.generate(`${backend.label}-cancel-decode`, 'Write a long, detailed essay about software testing.', {
    maxTokens: 2000,
    onToken: (_t, n) => (n === 10 ? 'cancel' : undefined),
  });
  // Cancel during prompt processing: 3k-token prompt, cancel 300 ms in.
  let cPromptTimer;
  const cPromptP = host.generate(`${backend.label}-cancel-prompt`, prompt, { truncateToTokens: PROMPT_TOKENS });
  const cPromptSentAt = performance.now();
  cPromptTimer = setTimeout(() => host.cancel(`${backend.label}-cancel-prompt`), 300);
  const cPrompt = await cPromptP;
  clearTimeout(cPromptTimer);
  const cancelPromptMs = performance.now() - cPromptSentAt - 300;
  const status = await host.status();
  const appMem = host.appMetrics();
  host.send({ type: HOST_MSG.UNLOAD });
  await host.next(HOST_MSG.UNLOADED);
  host.kill();
  await host.exited;
  return {
    model: model.id,
    backend: backend.label,
    gpu: loaded.gpu,
    gpuDevices: loaded.gpuDevices,
    threads: loaded.threads,
    gpuLayers: loaded.gpuLayers,
    contextSize: loaded.contextSize,
    hostForkToReadyMs: round(ready.forkToReadyMs),
    load: {
      totalMs: round(loaded.loadMs),
      getLlamaMs: round(loaded.getLlamaMs),
      loadModelMs: round(loaded.loadModelMs),
      createContextMs: round(loaded.createContextMs),
    },
    runs,
    cancel: {
      duringDecode: {
        hostCancelToStopMs: round(cDecode.cancelToStopMs, 1),
        mainCancelToDoneMs: round(cDecode.mainCancelToDoneMs, 1),
        genTokens: cDecode.genTokens,
        aborted: cDecode.aborted,
      },
      duringPrompt: {
        hostCancelToStopMs: round(cPrompt.cancelToStopMs, 1),
        mainCancelToDoneMs: round(cancelPromptMs, 1),
        genTokens: cPrompt.genTokens,
        aborted: cPrompt.aborted,
      },
    },
    peakRamMB: {
      hostPeakRss: round(status.peakRssBytes / 2 ** 20),
      hostPeakWorkingSetElectron: appMem?.peakWorkingSetSize ? round(appMem.peakWorkingSetSize / 1024) : null,
      vramUsedAfterLoad: loaded.vram ? round(loaded.vram.used / 2 ** 20) : null,
    },
  };
}

async function killTest(prompt) {
  const model = MODELS[0];
  const host = new Host();
  await host.ready;
  await host.load(path.join(modelsDir, model.file), false);
  const mainPid = process.pid;
  const ticksBefore = heartbeat.ticks;
  heartbeat.maxLagMs = 0;
  let killedAt = null;
  const genP = host.generate('kill', prompt, {
    truncateToTokens: 500,
    maxTokens: 2000,
    onToken: (_t, n) => {
      if (n === 5 && killedAt == null) {
        killedAt = performance.now();
        host.kill();
      }
    },
  }).then(
    () => 'resolved',
    (e) => `rejected: ${e.message}`,
  );
  const exit = await host.exited;
  // The pending generate never completes; main must stop waiting on its own.
  const genOutcome = await Promise.race([genP, new Promise((r) => setTimeout(() => r('pending (host gone)'), 500))]);
  const afterMs = 1000;
  await new Promise((r) => setTimeout(r, afterMs));
  // Recovery: a fresh host serves the next request.
  const t0 = performance.now();
  const host2 = new Host();
  await host2.ready;
  await host2.load(path.join(modelsDir, model.file), false);
  const r = await host2.generate('after-kill', 'Say hello.', { maxTokens: 8 });
  const recoverMs = performance.now() - t0;
  host2.kill();
  await host2.exited;
  return {
    killToExitMs: round(exit.at - killedAt, 1),
    exitCode: exit.code,
    mainPidUnchanged: process.pid === mainPid,
    mainHeartbeatTicksDuring: heartbeat.ticks - ticksBefore,
    mainMaxEventLoopLagMs: round(heartbeat.maxLagMs, 1),
    pendingGenerateOutcome: genOutcome,
    freshHostRecoverMs: round(recoverMs),
    freshHostGeneratedTokens: r.genTokens,
  };
}

async function langGraphInMain(prompt) {
  const t0 = performance.now();
  const { runToyGraph } = await import('./toyGraph.mjs');
  const importMs = performance.now() - t0;
  const host = new Host();
  await host.ready;
  await host.load(path.join(modelsDir, MODELS[0].file), 'auto');
  // Bridge host TOKEN messages into an async iterator for the generate node.
  async function* generateTokens() {
    const queue = [];
    let wake = null;
    let finished = false;
    const off = host.on((m) => {
      if (m.id !== 'graph') return;
      if (m.type === HOST_MSG.TOKEN) queue.push(m.text);
      if (m.type === HOST_MSG.DONE || m.type === HOST_MSG.ERROR) finished = true;
      wake?.();
    });
    host.send({ type: HOST_MSG.GENERATE, id: 'graph', prompt, truncateToTokens: 1000, maxTokens: 48 });
    try {
      while (!finished || queue.length) {
        if (queue.length) yield queue.shift();
        else await new Promise((r) => (wake = r));
      }
    } finally {
      off();
    }
  }
  const t1 = performance.now();
  const out = await runToyGraph('Where is the pipeline worker started?', { generateTokens });
  const runMs = performance.now() - t1;
  host.kill();
  await host.exited;
  return {
    importMs: round(importMs),
    runMs: round(runMs),
    nodeEvents: out.nodeEvents,
    tokenEvents: out.tokens.length,
    answerPreview: out.final.answer.slice(0, 160),
  };
}

async function main() {
  const prompt = buildSpikePrompt({ root, targetChars: 16000 });
  const results = {
    ticket: 'ASK-001',
    date: new Date().toISOString(),
    machine: {
      cpu: os.cpus()[0]?.model,
      logicalCores: os.cpus().length,
      totalRamGB: round(os.totalmem() / 2 ** 30, 1),
      os: `${os.type()} ${os.release()}`,
    },
    versions: {
      electron: process.versions.electron,
      node: process.versions.node,
      nodeLlamaCpp: JSON.parse(fs.readFileSync(path.join(root, 'node_modules/node-llama-cpp/package.json'), 'utf8')).version,
      langgraph: JSON.parse(fs.readFileSync(path.join(root, 'node_modules/@langchain/langgraph/package.json'), 'utf8')).version,
    },
    settings: { promptTokens: PROMPT_TOKENS, maxTokens: MAX_TOKENS, contextSize: 4096, temperature: 0, runsPerConfig: RUNS },
    configs: [],
  };
  for (const model of MODELS) {
    for (const backend of BACKENDS) {
      try {
        results.configs.push(await benchConfig(model, backend, prompt));
      } catch (err) {
        log(`FAILED ${model.id}/${backend.label}: ${err.message}`);
        results.configs.push({ model: model.id, backend: backend.label, error: err.message });
      }
    }
  }
  results.killTest = await killTest(prompt);
  log('kill test', results.killTest);
  results.langGraph = await langGraphInMain(prompt);
  log('langgraph', results.langGraph);
  const out = path.join(here, QUICK ? 'results.quick.json' : 'results.json');
  fs.writeFileSync(out, `${JSON.stringify(results, null, 2)}\n`);
  log(`wrote ${out}`);
}

app.whenReady().then(async () => {
  try {
    await main();
    app.exit(0);
  } catch (err) {
    console.error('[ask-001] spike failed:', err);
    app.exit(1);
  }
});
app.on('window-all-closed', () => {}); // no windows; keep running until main() finishes
