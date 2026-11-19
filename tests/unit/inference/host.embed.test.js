// SEMRET-002: the inference host's `embed` op. The embedding model loads on
// demand beside the chat model, batches are served in order, and generate
// requests take priority over queued embed batches (embedding yields to Ask).
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachHost } from '../../../src/inference/host.js';
import { INFERENCE_ERROR, INFERENCE_MSG, INFERENCE_OP } from '../../../src/shared/inferenceProtocol.js';
import { createFakeLlama } from './fakeLlama.js';

const GiB = 2 ** 30;
const EMBED_PATH = 'C:/m/jina-embeddings-v2-base-code-q8_0.gguf';
const CHAT_PATH = 'C:/m/qwen.gguf';

class FakePort extends EventEmitter {
  constructor() {
    super();
    this.posted = [];
  }
  postMessage(msg) {
    this.posted.push(msg);
    this.emit('posted', msg);
  }
  send(data) {
    this.emit('message', { data });
  }
  waitFor(pred) {
    const hit = this.posted.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const on = (m) => {
        if (pred(m)) {
          this.off('posted', on);
          resolve(m);
        }
      };
      this.on('posted', on);
    });
  }
  reply(id) {
    return this.waitFor((m) => m.id === id && (m.type === INFERENCE_MSG.RESULT || m.type === INFERENCE_MSG.ERROR));
  }
}

function setup(llamaOptions) {
  const port = new FakePort();
  const llama = createFakeLlama(llamaOptions);
  attachHost(port, {
    loadLlamaModule: async () => llama.module,
    system: { freeMemBytes: () => 16 * GiB, physicalCores: () => 8, pid: () => 42 },
    statSize: () => 2 * GiB,
  });
  return { port, llama };
}

const request = (port, op, id, payload = {}) => {
  port.send({ type: INFERENCE_MSG.REQUEST, op, id, ...payload });
  return port.reply(id);
};
const embed = (port, id, texts, extra = {}) => request(port, INFERENCE_OP.EMBED, id, { texts, modelPath: EMBED_PATH, ...extra });
const norm = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));
const ask = [{ role: 'user', content: 'Say hello.' }];

describe('inference host: embed (SEMRET-002 AC5)', () => {
  it('loads the embedding model on demand and returns one unit vector of the model dimension per text', async () => {
    const { port, llama } = setup();
    expect(llama.calls.loadModel).toHaveLength(0);
    const res = await embed(port, 'e1', ['function add(a, b)', 'class Cache']);
    expect(res).toMatchObject({ type: INFERENCE_MSG.RESULT, id: 'e1', op: INFERENCE_OP.EMBED });
    expect(res.result.dimensions).toBe(768);
    expect(res.result.modelPath).toBe(EMBED_PATH);
    expect(res.result.vectors).toHaveLength(2);
    for (const v of res.result.vectors) {
      expect(v).toHaveLength(768);
      expect(norm(v)).toBeCloseTo(1, 5);
    }
    expect(llama.calls.loadModel).toEqual([{ modelPath: EMBED_PATH }]);
    expect(llama.calls.createEmbeddingContext).toHaveLength(1);
  });

  it('keeps the embedding model resident between batches', async () => {
    const { port, llama } = setup();
    await embed(port, 'e1', ['a']);
    await embed(port, 'e2', ['b']);
    expect(llama.calls.loadModel).toHaveLength(1);
    expect(llama.calls.createEmbeddingContext).toHaveLength(1);
  });

  it('loads the embedding model beside the chat model without evicting it', async () => {
    const { port, llama } = setup();
    await request(port, INFERENCE_OP.LOAD, 'l1', { modelPath: CHAT_PATH, options: {} });
    await embed(port, 'e1', ['a b c']);
    const status = await request(port, INFERENCE_OP.STATUS, 's1');
    expect(status.result).toMatchObject({ loaded: true, modelPath: CHAT_PATH, embeddingModelPath: EMBED_PATH });
    expect(llama.calls.dispose).not.toContain('model');
    const gen = await request(port, INFERENCE_OP.GENERATE, 'g1', { messages: ask });
    expect(gen.result.text).toBe('Hello, world.');
  });

  it('caps each text at maxTokens and reports the token counts', async () => {
    const { port, llama } = setup();
    const res = await embed(port, 'e1', ['one two three four five', 'six'], { maxTokens: 3 });
    expect(res.result.tokens).toEqual([3, 1]);
    expect(res.result.truncated).toBe(1);
    expect(llama.calls.embed[0].input).toEqual(['one', 'two', 'three']);
  });

  it('answers an empty batch without loading the model', async () => {
    const { port, llama } = setup();
    const res = await embed(port, 'e1', []);
    expect(res.result.vectors).toEqual([]);
    expect(llama.calls.loadModel).toHaveLength(0);
  });

  it('refuses malformed embed requests', async () => {
    const { port } = setup();
    const noTexts = await request(port, INFERENCE_OP.EMBED, 'b1', { modelPath: EMBED_PATH });
    expect(noTexts).toMatchObject({ type: INFERENCE_MSG.ERROR, code: INFERENCE_ERROR.BAD_REQUEST });
    const noPath = await request(port, INFERENCE_OP.EMBED, 'b2', { texts: ['a'] });
    expect(noPath).toMatchObject({ type: INFERENCE_MSG.ERROR, code: INFERENCE_ERROR.BAD_REQUEST });
  });

  it('reports a load failure and an embed failure as errors', async () => {
    const bad = setup({ loadError: 'no such file' });
    const loadFail = await embed(bad.port, 'e1', ['a']);
    expect(loadFail).toMatchObject({ type: INFERENCE_MSG.ERROR, code: INFERENCE_ERROR.LOAD_FAILED });

    const broken = setup({ embedError: 'decode failed' });
    const embedFail = await embed(broken.port, 'e2', ['a']);
    expect(embedFail).toMatchObject({ type: INFERENCE_MSG.ERROR, code: INFERENCE_ERROR.EMBED_FAILED });
    expect(embedFail.message).toContain('decode failed');
  });

  it('unload frees the embedding model too', async () => {
    const { port, llama } = setup();
    await embed(port, 'e1', ['a']);
    await request(port, INFERENCE_OP.UNLOAD, 'u1');
    expect(llama.calls.dispose).toContain('embeddingContext');
    const status = await request(port, INFERENCE_OP.STATUS, 's1');
    expect(status.result.embeddingModelPath).toBeNull();
  });
});

describe('inference host: generate takes priority over embed (SEMRET-002 AC5)', () => {
  it('a generate that arrives mid-batch runs before the rest of the batch', async () => {
    const { port, llama } = setup({ embedMs: 15, tickMs: 2 });
    await request(port, INFERENCE_OP.LOAD, 'l1', { modelPath: CHAT_PATH, options: {} });
    const texts = ['t0', 't1', 't2', 't3', 't4'];
    const batch = embed(port, 'e1', texts);
    // Wait until the batch is under way, then ask.
    while (!llama.calls.log.includes('embed:t0')) await new Promise((r) => setTimeout(r, 1));
    const gen = request(port, INFERENCE_OP.GENERATE, 'g1', { messages: ask });
    const [embedRes, genRes] = await Promise.all([batch, gen]);
    expect(genRes.type).toBe(INFERENCE_MSG.RESULT);
    expect(embedRes.result.vectors).toHaveLength(5);

    const log = llama.calls.log;
    const start = log.indexOf('prompt:start');
    const end = log.indexOf('prompt:end');
    expect(start).toBeGreaterThan(-1);
    // No embedding starts while the generation runs, and the batch is not finished before it.
    expect(log.slice(start, end).some((e) => e.startsWith('embed:'))).toBe(false);
    expect(log.slice(end).filter((e) => e.startsWith('embed:')).length).toBeGreaterThan(0);
    // The generate result is posted before the embed result.
    const order = port.posted.filter((m) => m.type === INFERENCE_MSG.RESULT).map((m) => m.id);
    expect(order.indexOf('g1')).toBeLessThan(order.indexOf('e1'));
  });

  it('queued embed batches wait for a generate that is already running', async () => {
    const { port, llama } = setup({ tickMs: 10 });
    await request(port, INFERENCE_OP.LOAD, 'l1', { modelPath: CHAT_PATH, options: {} });
    const gen = request(port, INFERENCE_OP.GENERATE, 'g1', { messages: ask });
    await port.waitFor((m) => m.type === INFERENCE_MSG.TOKEN && m.id === 'g1');
    const b1 = embed(port, 'e1', ['a']);
    const b2 = embed(port, 'e2', ['b']);
    await Promise.all([gen, b1, b2]);
    const log = llama.calls.log;
    expect(log.indexOf('prompt:end')).toBeLessThan(log.indexOf('embed:a'));
    expect(log.indexOf('embed:a')).toBeLessThan(log.indexOf('embed:b'));
  });

  it('a generate waiting for a model load still goes ahead of queued embed batches', async () => {
    const { port, llama } = setup({ tickMs: 2 });
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.LOAD, id: 'l1', modelPath: CHAT_PATH, options: {} });
    const gen = request(port, INFERENCE_OP.GENERATE, 'g1', { messages: ask });
    const batch = embed(port, 'e1', ['x']);
    await Promise.all([gen, batch]);
    const log = llama.calls.log;
    expect(log.indexOf('prompt:end')).toBeLessThan(log.indexOf('embed:x'));
  });
});

describe('inference host: no network (SEMRET-002 AC7, NFR-030)', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const NETWORK = /\bfrom\s+['"](node:)?(http|https|net|dgram|tls|dns|undici)['"]|\bimport\(\s*['"](node:)?(http|https|net|dgram|tls|dns|undici)['"]|\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b/;

  it.each(['src/inference/host.js', 'src/inference/runtimeConfig.js', 'src/shared/inferenceProtocol.js', 'src/main/ai/inferenceClient.js'])(
    '%s uses no network API',
    (file) => {
      const source = fs.readFileSync(path.join(repoRoot, file), 'utf8');
      expect(source).not.toMatch(NETWORK);
    },
  );

  it('never lets node-llama-cpp download or build anything when loading the embedding model', async () => {
    const { port, llama } = setup();
    await embed(port, 'e1', ['a']);
    expect(llama.calls.getLlama.length).toBeGreaterThan(0);
    for (const opts of llama.calls.getLlama) expect(opts.build).toBe('never');
    // A local path, never a URL.
    for (const { modelPath } of llama.calls.loadModel) expect(modelPath).not.toMatch(/^[a-z]+:\/\//i);
  });

  it('refuses a model URL instead of a local path', async () => {
    const { port, llama } = setup();
    const res = await request(port, INFERENCE_OP.EMBED, 'e1', { texts: ['a'], modelPath: 'https://huggingface.co/x/e.gguf' });
    expect(res).toMatchObject({ type: INFERENCE_MSG.ERROR, code: INFERENCE_ERROR.BAD_REQUEST });
    expect(llama.calls.loadModel).toHaveLength(0);
  });
});
