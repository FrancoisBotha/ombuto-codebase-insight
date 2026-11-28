// NPX-005: the inference host without the local AI runtime. When the
// resolver reports node-llama-cpp missing, load and embed answer with the
// typed 'runtime_missing' error instead of crashing the host, and once the
// runtime is installed the next request loads it (no host restart needed).
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { attachHost } from '../../../src/inference/host.js';
import { createLlamaModuleLoader } from '../../../src/inference/llamaRuntime.js';
import { INFERENCE_ERROR, INFERENCE_MSG, INFERENCE_OP } from '../../../src/shared/inferenceProtocol.js';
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
    this.emit('message', data);
  }
  reply(id) {
    const done = (m) => m.id === id && (m.type === INFERENCE_MSG.RESULT || m.type === INFERENCE_MSG.ERROR);
    const hit = this.posted.find(done);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const on = (m) => {
        if (done(m)) {
          this.off('posted', on);
          resolve(m);
        }
      };
      this.on('posted', on);
    });
  }
}

const MISSING = { status: 'missing', version: null, path: null, entry: null };

function setup(loadLlamaModule) {
  const port = new FakePort();
  attachHost(port, {
    loadLlamaModule,
    system: { freeMemBytes: () => 16 * GiB, physicalCores: () => 8, pid: () => 7 },
    statSize: () => 2 * GiB,
  });
  return port;
}

const loadReq = (id) => ({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.LOAD, id, modelPath: 'C:/m/a.gguf', options: {} });
const embedReq = (id) => ({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.EMBED, id, modelPath: 'C:/m/e.gguf', texts: ['hello'] });

describe("inference host with the runtime missing (NPX-005)", () => {
  it("answers load with a typed 'runtime_missing' error", async () => {
    const port = setup(createLlamaModuleLoader({ resolve: () => MISSING }));
    port.send(loadReq('l1'));
    const res = await port.reply('l1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.ERROR, id: 'l1', op: INFERENCE_OP.LOAD, code: INFERENCE_ERROR.RUNTIME_MISSING });
    expect(res.code).toBe('runtime_missing');
    expect(res.message).toMatch(/runtime/i);
  });

  it("answers embed with a typed 'runtime_missing' error", async () => {
    const port = setup(createLlamaModuleLoader({ resolve: () => MISSING }));
    port.send(embedReq('e1'));
    const res = await port.reply('e1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.ERROR, id: 'e1', op: INFERENCE_OP.EMBED, code: 'runtime_missing' });
  });

  it('keeps serving: status still answers after a runtime_missing load', async () => {
    const port = setup(createLlamaModuleLoader({ resolve: () => MISSING }));
    port.send(loadReq('l1'));
    await port.reply('l1');
    port.send({ type: INFERENCE_MSG.REQUEST, op: INFERENCE_OP.STATUS, id: 's1' });
    const res = await port.reply('s1');
    expect(res).toMatchObject({ type: INFERENCE_MSG.RESULT, result: { loaded: false, pid: 7 } });
  });

  it('loads the runtime on the next request once it is installed', async () => {
    const llama = createFakeLlama();
    let status = MISSING;
    const port = setup(
      createLlamaModuleLoader({
        resolve: () => status,
        importModule: async () => llama.module,
      }),
    );
    port.send(loadReq('l1'));
    expect((await port.reply('l1')).code).toBe('runtime_missing');
    status = { status: 'installed', version: '3.22.3', path: 'C:/u/runtime/node_modules/node-llama-cpp', entry: 'C:/u/runtime/node_modules/node-llama-cpp/dist/index.js' };
    port.send(loadReq('l2'));
    const res = await port.reply('l2');
    expect(res).toMatchObject({ type: INFERENCE_MSG.RESULT, id: 'l2', op: INFERENCE_OP.LOAD });
    expect(res.result.modelPath).toBe('C:/m/a.gguf');
  });

  it('still reports other load failures as load_failed', async () => {
    const port = setup(async () => {
      throw new Error('no prebuilt binary for this platform');
    });
    port.send(loadReq('l1'));
    expect((await port.reply('l1')).code).toBe(INFERENCE_ERROR.LOAD_FAILED);
  });
});
