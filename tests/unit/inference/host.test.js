// ASK-003 inference host (src/inference/host.js), driven over its message
// protocol with a fake port and a stubbed node-llama-cpp.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { attachHost } from '../../../src/inference/host.js';
import { INFERENCE_MSG, INFERENCE_OP } from '../../../src/shared/inferenceProtocol.js';
import { createFakeLlama } from './fakeLlama.js';

const GiB = 2 ** 30;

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

function setup(llamaOptions, { freeMemBytes = 16 * GiB, physicalCores = 8 } = {}) {
  const port = new FakePort();
  const llama = createFakeLlama(llamaOptions);
  attachHost(port, {
    loadLlamaModule: async () => llama.module,
    system: { freeMemBytes: () => freeMemBytes, physicalCores: () => physicalCores, pid: () => 42 },
    statSize: () => 2 * GiB,
  });
  return { port, llama };
}

const load = async (port, id, modelPath = 'C:/m/a.gguf', options = {}) => {
  port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.LOAD, id, modelPath, options });
  return port.reply(id);
};

const userAsk = [
  { role: 'system', content: 'You are terse.' },
  { role: 'user', content: 'Say hello.' },
];

describe('inference host protocol (AC1)', () => {
  it('announces ready on attach', async () => {
    const { port } = setup();
    const ready = await port.waitFor((m) => m.type === INFERENCE_MSG.READY);
    expect(ready.pid).toBe(42);
  });

  it('loads a model and answers with the request id', async () => {
    const { port } = setup();
    const res = await load(port, 'r1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.RESULT, id: 'r1', op: INFERENCE_OP.LOAD });
    expect(res.result).toMatchObject({ modelPath: 'C:/m/a.gguf', gpu: 'vulkan' });
    expect(res.result.contextSize).toBeGreaterThan(0);
    expect(res.result.threads).toBeGreaterThan(0);
  });

  it('streams tokens for generate(messages) tagged with the request id, then a final result', async () => {
    const { port, llama } = setup();
    await load(port, 'r1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g1', messages: userAsk });
    const res = await port.reply('g1');
    const tokens = port.posted.filter((m) => m.type === INFERENCE_MSG.TOKEN && m.id === 'g1').map((m) => m.text);
    expect(tokens).toEqual(['Hello', ',', ' world', '.']);
    expect(res.type).toBe(INFERENCE_MSG.RESULT);
    expect(res.result).toMatchObject({ text: 'Hello, world.', cancelled: false, tokenCount: 4 });
    // The last user message is the prompt; earlier messages become the chat history.
    const call = llama.calls.prompt[0];
    expect(call.text).toBe('Say hello.');
    expect(call.history).toEqual([{ type: 'system', text: 'You are terse.' }]);
  });

  it('maps assistant turns to model history items', async () => {
    const { port, llama } = setup();
    await load(port, 'r1');
    const messages = [
      { role: 'user', content: 'Q1' },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ];
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g1', messages });
    await port.reply('g1');
    expect(llama.calls.prompt[0].history).toEqual([
      { type: 'user', text: 'Q1' },
      { type: 'model', response: ['A1'] },
    ]);
    expect(llama.calls.prompt[0].text).toBe('Q2');
  });

  it("format 'json' constrains output with the JSON grammar; a schema object uses a schema grammar", async () => {
    const { port, llama } = setup();
    await load(port, 'r1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g1', messages: userAsk, format: 'json' });
    await port.reply('g1');
    expect(llama.calls.prompt[0].options.grammar).toEqual({ kind: 'builtin', name: 'json' });
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g2', messages: userAsk, format: schema });
    await port.reply('g2');
    expect(llama.calls.prompt[1].options.grammar).toEqual({ kind: 'schema', schema });
  });

  it('generate without a loaded model fails with no_model', async () => {
    const { port } = setup();
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g1', messages: userAsk });
    const res = await port.reply('g1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.ERROR, id: 'g1', code: 'no_model' });
  });

  it('rejects malformed requests and unknown ops with bad_request', async () => {
    const { port } = setup();
    port.send({ type: INFERENCE_MSG.REQUEST, op: 'explode', id: 'x1' });
    expect(await port.reply('x1')).toMatchObject({ type: INFERENCE_MSG.ERROR, code: 'bad_request' });
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'x2', messages: [] });
    expect(await port.reply('x2')).toMatchObject({ type: INFERENCE_MSG.ERROR, code: 'bad_request' });
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.STATUS });
    const noId = await port.waitFor((m) => m.type === INFERENCE_MSG.ERROR && m.id === null);
    expect(noId.code).toBe('bad_request');
  });

  it('cancel aborts the running generation and the generate result says cancelled', async () => {
    const { port } = setup({ tokens: Array.from({ length: 500 }, () => 't'), tickMs: 2 });
    await load(port, 'r1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.GENERATE, id: 'g1', messages: userAsk });
    await port.waitFor((m) => m.type === INFERENCE_MSG.TOKEN && m.id === 'g1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.CANCEL, id: 'c1', targetId: 'g1' });
    const [cancel, gen] = await Promise.all([port.reply('c1'), port.reply('g1')]);
    expect(cancel.result).toEqual({ cancelled: true });
    expect(gen.type).toBe(INFERENCE_MSG.RESULT);
    expect(gen.result.cancelled).toBe(true);
    expect(gen.result.tokenCount).toBeLessThan(500);
  });

  it('only one model is loaded at a time: loading another disposes the first', async () => {
    const { port, llama } = setup();
    await load(port, 'r1', 'C:/m/a.gguf');
    const second = await load(port, 'r2', 'C:/m/b.gguf');
    expect(second.result.modelPath).toBe('C:/m/b.gguf');
    expect(llama.calls.dispose).toEqual(expect.arrayContaining(['context', 'model']));
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.STATUS, id: 's1' });
    const status = await port.reply('s1');
    expect(status.result).toMatchObject({ loaded: true, modelPath: 'C:/m/b.gguf' });
  });

  it('re-loading the same model with the same options reuses it', async () => {
    const { port, llama } = setup();
    await load(port, 'r1');
    const again = await load(port, 'r2');
    expect(again.result.reused).toBe(true);
    expect(llama.calls.loadModel).toHaveLength(1);
  });

  it('unload frees the model and status reports it', async () => {
    const { port, llama } = setup();
    await load(port, 'r1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.UNLOAD, id: 'u1' });
    expect((await port.reply('u1')).result).toEqual({ unloaded: true });
    expect(llama.calls.dispose).toEqual(expect.arrayContaining(['context', 'model']));
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.STATUS, id: 's1' });
    const status = await port.reply('s1');
    expect(status.result).toMatchObject({ loaded: false, modelPath: null, generating: false, pid: 42 });
  });

  it('a load failure that mentions memory is reported with code oom', async () => {
    const { port } = setup({ loadError: 'ggml: failed to allocate buffer (out of memory)' });
    const res = await load(port, 'r1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.ERROR, id: 'r1', code: 'oom' });
    expect(res.message).toMatch(/memory/i);
  });
});

describe('backend and resource limits (AC2, FR-099)', () => {
  it("uses node-llama-cpp's GPU auto-detection and never builds from source", async () => {
    const { port, llama } = setup({ gpu: 'cuda' });
    const res = await load(port, 'r1');
    expect(llama.calls.getLlama[0]).toMatchObject({ gpu: 'auto', build: 'never' });
    expect(res.result.gpu).toBe('cuda');
  });

  it('falls back to CPU when no GPU is detected', async () => {
    const { port } = setup({ gpu: false });
    const res = await load(port, 'r1');
    expect(res.result.gpu).toBe(false);
  });

  it('cpuOnly forces CPU even when a GPU is present', async () => {
    const { port, llama } = setup({ gpu: 'vulkan' });
    const res = await load(port, 'r1', 'C:/m/a.gguf', { cpuOnly: true });
    expect(llama.calls.getLlama[0]).toMatchObject({ gpu: false, build: 'never' });
    expect(res.result).toMatchObject({ gpu: false, cpuOnly: true });
  });

  it('switching cpuOnly reloads the runtime with the new backend', async () => {
    const { port, llama } = setup({ gpu: 'vulkan' });
    await load(port, 'r1');
    const res = await load(port, 'r2', 'C:/m/a.gguf', { cpuOnly: true });
    expect(res.result.reused).toBe(false);
    expect(llama.calls.getLlama.map((o) => o.gpu)).toEqual(['auto', false]);
  });

  it('passes context size and threads derived from free RAM and physical cores to the context', async () => {
    const roomy = setup({ cpuMathCores: 8 }, { freeMemBytes: 16 * GiB });
    const big = await load(roomy.port, 'r1');
    const tight = setup({ cpuMathCores: 4 }, { freeMemBytes: 3.2 * GiB });
    const small = await load(tight.port, 'r1');
    expect(big.result.contextSize).toBeGreaterThan(small.result.contextSize);
    expect(big.result.threads).toBeGreaterThan(small.result.threads);
    expect(roomy.llama.calls.createContext[0]).toMatchObject({
      contextSize: big.result.contextSize,
      threads: big.result.threads,
    });
  });
});
