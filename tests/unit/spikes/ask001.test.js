// ASK-001 spike (epic 10 §14). The spike code under scripts/spikes/ask-001/ is
// not wired into the app. These tests cover the parts that run without a model
// or Electron: the pinned dependencies, the inference-host message protocol
// (driven with a fake port and a fake node-llama-cpp), the metric maths, the
// ~3k-token prompt builder and the 3-node LangGraph toy graph.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachHost, HOST_MSG } from '../../../scripts/spikes/ask-001/inferenceHost.mjs';
import { summariseGeneration, createPeakSampler } from '../../../scripts/spikes/ask-001/metrics.mjs';
import { buildSpikePrompt } from '../../../scripts/spikes/ask-001/prompt.mjs';
import { runToyGraph, TOY_NODES } from '../../../scripts/spikes/ask-001/toyGraph.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

class FakePort extends EventEmitter {
  constructor() {
    super();
    this.posted = [];
  }
  postMessage(msg) {
    this.posted.push(msg);
    this.emit('posted', msg);
  }
  /** Electron's parentPort delivers `{ data }` message events. */
  send(data) {
    this.emit('message', { data });
  }
  waitFor(type, pred = () => true) {
    const hit = this.posted.find((m) => m.type === type && pred(m));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const on = (m) => {
        if (m.type === type && pred(m)) {
          this.off('posted', on);
          resolve(m);
        }
      };
      this.on('posted', on);
    });
  }
}

// A fake node-llama-cpp: tokenize splits on spaces; the chat session emits one
// token every tick until maxTokens or the abort signal.
function fakeLlamaModule() {
  const calls = { getLlama: [] };
  const model = {
    tokenize: (text) => text.split(' ').filter(Boolean).map((_, i) => i),
    detokenize: (tokens) => tokens.map(() => 'w').join(' '),
    dispose: async () => {},
  };
  const context = {
    contextSize: 4096,
    getSequence: () => ({ clearHistory: async () => {} }),
    dispose: async () => {},
  };
  class LlamaChatSession {
    async prompt(_text, { maxTokens, signal, onToken, onTextChunk }) {
      let out = '';
      for (let i = 0; i < maxTokens; i += 1) {
        if (signal?.aborted) break;
        await new Promise((r) => setTimeout(r, 2));
        if (signal?.aborted) break;
        onToken?.([i]);
        onTextChunk?.('t');
        out += 't';
      }
      return out;
    }
    dispose() {}
  }
  return {
    calls,
    LlamaChatSession,
    getLlama: async (opts) => {
      calls.getLlama.push(opts);
      return {
        gpu: opts?.gpu === false ? false : 'vulkan',
        cpuMathCores: 8,
        getGpuDeviceNames: async () => ['Fake GPU'],
        getVramState: async () => ({ total: 1, used: 0, free: 1 }),
        loadModel: async () => ({ ...model, createContext: async () => context }),
        dispose: async () => {},
      };
    },
  };
}

describe('ASK-001 dependencies (AC1, AC5)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  it.each(['node-llama-cpp', '@langchain/langgraph', '@langchain/core'])('%s is pinned to an exact version', (name) => {
    // node-llama-cpp is a devDependency since NPX-005: the published package installs it on demand.
    const v = pkg.dependencies[name] ?? pkg.devDependencies[name];
    expect(v, `${name} missing from dependencies and devDependencies`).toBeTruthy();
    expect(v).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('inference host protocol (AC1, AC3, AC4)', () => {
  it('announces ready, loads with the requested backend and reports it', async () => {
    const port = new FakePort();
    const llama = fakeLlamaModule();
    attachHost(port, { llamaModule: llama });
    await port.waitFor(HOST_MSG.READY);
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf', gpu: false, contextSize: 4096 });
    const loaded = await port.waitFor(HOST_MSG.LOADED);
    expect(llama.calls.getLlama[0]).toMatchObject({ gpu: false });
    expect(loaded.gpu).toBe(false);
    expect(loaded.loadMs).toBeGreaterThanOrEqual(0);
    expect(loaded.contextSize).toBe(4096);
  });

  it('streams tokens and reports time to first token, tokens/s and prompt tokens', async () => {
    const port = new FakePort();
    attachHost(port, { llamaModule: fakeLlamaModule() });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf', gpu: 'auto' });
    await port.waitFor(HOST_MSG.LOADED);
    port.send({ type: HOST_MSG.GENERATE, id: 'g1', prompt: 'a b c d e', maxTokens: 5 });
    const done = await port.waitFor(HOST_MSG.DONE, (m) => m.id === 'g1');
    expect(port.posted.filter((m) => m.type === HOST_MSG.TOKEN && m.id === 'g1')).toHaveLength(5);
    expect(done.metrics).toMatchObject({ promptTokens: 5, genTokens: 5, aborted: false });
    expect(done.metrics.ttftMs).toBeGreaterThanOrEqual(0);
    expect(done.metrics.tokensPerSec).toBeGreaterThan(0);
  });

  it('truncates the prompt to a token budget when asked', async () => {
    const port = new FakePort();
    attachHost(port, { llamaModule: fakeLlamaModule() });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf' });
    await port.waitFor(HOST_MSG.LOADED);
    port.send({ type: HOST_MSG.GENERATE, id: 'g2', prompt: 'a b c d e f g h', truncateToTokens: 3, maxTokens: 1 });
    const done = await port.waitFor(HOST_MSG.DONE, (m) => m.id === 'g2');
    expect(done.metrics.promptTokens).toBe(3);
  });

  it('cancel aborts a running generation through its AbortSignal', async () => {
    const port = new FakePort();
    attachHost(port, { llamaModule: fakeLlamaModule() });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf' });
    await port.waitFor(HOST_MSG.LOADED);
    port.send({ type: HOST_MSG.GENERATE, id: 'g3', prompt: 'a', maxTokens: 100000 });
    await port.waitFor(HOST_MSG.TOKEN, (m) => m.id === 'g3');
    port.send({ type: HOST_MSG.CANCEL, id: 'g3' });
    const done = await port.waitFor(HOST_MSG.DONE, (m) => m.id === 'g3');
    expect(done.metrics.aborted).toBe(true);
    expect(done.metrics.cancelToStopMs).toBeLessThan(1000);
    expect(done.metrics.genTokens).toBeLessThan(100000);
  });

  it('treats an AbortError from the session as a cancelled finish, not a failure', async () => {
    const port = new FakePort();
    const llama = fakeLlamaModule();
    const Base = llama.LlamaChatSession;
    llama.LlamaChatSession = class extends Base {
      async prompt(text, opts) {
        await super.prompt(text, opts);
        if (opts.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
        return 'x';
      }
    };
    attachHost(port, { llamaModule: llama });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf' });
    await port.waitFor(HOST_MSG.LOADED);
    port.send({ type: HOST_MSG.GENERATE, id: 'g4', prompt: 'a', maxTokens: 100000 });
    await port.waitFor(HOST_MSG.TOKEN, (m) => m.id === 'g4');
    port.send({ type: HOST_MSG.CANCEL, id: 'g4' });
    const done = await port.waitFor(HOST_MSG.DONE, (m) => m.id === 'g4');
    expect(done.metrics.aborted).toBe(true);
    expect(port.posted.some((m) => m.type === HOST_MSG.ERROR)).toBe(false);
  });

  it('reports a load failure as an error message instead of crashing', async () => {
    const port = new FakePort();
    const llama = fakeLlamaModule();
    llama.getLlama = async () => {
      throw new Error('no backend');
    };
    attachHost(port, { llamaModule: llama });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf' });
    const err = await port.waitFor(HOST_MSG.ERROR);
    expect(err.message).toMatch(/no backend/);
  });

  it('status reports memory and the GPU backend', async () => {
    const port = new FakePort();
    attachHost(port, { llamaModule: fakeLlamaModule() });
    port.send({ type: HOST_MSG.LOAD, modelPath: 'x.gguf', gpu: 'auto' });
    await port.waitFor(HOST_MSG.LOADED);
    port.send({ type: HOST_MSG.STATUS });
    const st = await port.waitFor(HOST_MSG.STATUS_REPLY);
    expect(st.gpu).toBe('vulkan');
    expect(st.rssBytes).toBeGreaterThan(0);
    expect(st.peakRssBytes).toBeGreaterThanOrEqual(st.rssBytes * 0.5);
  });
});

describe('metrics (AC2)', () => {
  it('derives time to first token and decode tokens/s from timestamps', () => {
    const m = summariseGeneration({ startMs: 1000, firstTokenMs: 3000, endMs: 5000, genTokens: 41, promptTokens: 3000 });
    expect(m.ttftMs).toBe(2000);
    // 40 tokens after the first one, in 2 s.
    expect(m.tokensPerSec).toBeCloseTo(20, 5);
    expect(m.promptTokensPerSec).toBeCloseTo(1500, 5);
    expect(m.totalMs).toBe(4000);
  });

  it('reports null rates when no token was produced', () => {
    const m = summariseGeneration({ startMs: 0, firstTokenMs: null, endMs: 10, genTokens: 0, promptTokens: 5 });
    expect(m.ttftMs).toBeNull();
    expect(m.tokensPerSec).toBeNull();
  });

  it('the peak sampler keeps the maximum reading', () => {
    const readings = [10, 50, 20];
    const s = createPeakSampler(() => readings.shift() ?? 5);
    s.sample();
    s.sample();
    s.sample();
    expect(s.peak()).toBe(50);
  });
});

describe('spike prompt (AC2)', () => {
  it('builds numbered repo snippets near the requested size, deterministically', () => {
    const a = buildSpikePrompt({ root, targetChars: 12000 });
    const b = buildSpikePrompt({ root, targetChars: 12000 });
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThan(11000);
    expect(a.length).toBeLessThan(13500);
    expect(a).toMatch(/\[1\] src\//);
    expect(a).toMatch(/Question:/);
  });
});

describe('LangGraph toy graph (AC5)', () => {
  it('streams one update event per node, in order, plus custom token events', async () => {
    expect(TOY_NODES).toEqual(['retrieve', 'buildPrompt', 'generate']);
    const { nodeEvents, tokens, final } = await runToyGraph('where is the pipeline worker?');
    expect(nodeEvents).toEqual(TOY_NODES);
    expect(tokens.length).toBeGreaterThan(1);
    expect(final.answer).toBe(tokens.join(''));
  });
});
