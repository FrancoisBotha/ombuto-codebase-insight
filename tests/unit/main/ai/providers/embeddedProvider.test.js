// ASK-003 provider interface (src/main/ai/providers/provider.js) and the
// Embedded provider (src/main/ai/providers/embeddedProvider.js), run against
// the real inference client and an in-process host with a stubbed
// node-llama-cpp.
import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import { createInferenceClient } from '../../../../../src/main/ai/inferenceClient.js';
import { createEmbeddedProvider } from '../../../../../src/main/ai/providers/embeddedProvider.js';
import {
  assertProvider,
  createGenerationStream,
  ProviderError,
  PROVIDER_IDS,
} from '../../../../../src/main/ai/providers/provider.js';
import { createFakeFork } from '../../../inference/fakeHostChild.js';
import { createFakeLlama } from '../../../inference/fakeLlama.js';

const MODELS_DIR = path.join('C:', 'fake', 'models');
const registry = {
  schemaVersion: 1,
  models: [
    { id: 'small', name: 'Small', default: false, filename: 'small.gguf', sizeBytes: 1000, contextLength: 32768, minRamMb: 4096 },
    { id: 'big', name: 'Big', default: true, filename: 'big.gguf', sizeBytes: 2000, contextLength: 32768, minRamMb: 6144 },
  ],
};

function fakeModelStore({ active = 'big', states = { big: 'ready', small: 'ready' } } = {}) {
  return {
    registry,
    getActiveModelId: () => active,
    getState: (id) => {
      if (!states[id]) throw new TypeError(`Unknown model "${id}"`);
      return states[id];
    },
  };
}

const ask = [{ role: 'user', content: 'Say hello.' }];
let client;
afterEach(() => client?.dispose());

// `llama` is a fake node-llama-cpp, or a function (forkIndex) => fake so a
// restarted host can behave differently.
function setup({ llama, store = fakeModelStore(), settings = {} } = {}) {
  const llamaFor = typeof llama === 'function' ? llama : () => llama ?? createFakeLlama();
  const fake = createFakeFork((n) => ({ llama: llamaFor(n) }));
  client = createInferenceClient({ fork: fake.fork });
  const provider = createEmbeddedProvider({ client, modelStore: store, modelsDir: MODELS_DIR, getSettings: () => settings });
  return { provider, fake };
}

async function collect(gen) {
  const tokens = [];
  for await (const t of gen) tokens.push(t);
  return { tokens, result: await gen.result };
}

describe('provider interface (AC3)', () => {
  it('createGenerationStream yields pushed tokens and resolves the final result', async () => {
    const gen = createGenerationStream(async (push) => {
      push('a');
      await new Promise((r) => setTimeout(r, 1));
      push('b');
      return { text: 'ab' };
    });
    const { tokens, result } = await collect(gen);
    expect(tokens).toEqual(['a', 'b']);
    expect(result).toEqual({ text: 'ab' });
  });

  it('createGenerationStream surfaces a failure to both the iterator and the result', async () => {
    const gen = createGenerationStream(async (push) => {
      push('a');
      throw new Error('boom');
    });
    const seen = [];
    await expect(
      (async () => {
        for await (const t of gen) seen.push(t);
      })(),
    ).rejects.toThrow('boom');
    expect(seen).toEqual(['a']);
    await expect(gen.result).rejects.toThrow('boom');
  });

  it('assertProvider accepts the embedded provider and rejects an incomplete object', () => {
    const { provider } = setup();
    expect(() => assertProvider(provider)).not.toThrow();
    expect(() => assertProvider({ describe() {} })).toThrow(TypeError);
  });

  it('describe() returns {provider, model, badge}', () => {
    const { provider } = setup();
    expect(provider.describe()).toEqual({ provider: PROVIDER_IDS.EMBEDDED, model: 'big', badge: 'Local · Embedded' });
    expect(PROVIDER_IDS.EMBEDDED).toBe('embedded');
  });
});

describe('embedded provider (AC3)', () => {
  it('generate({messages, stream}) loads the active model, streams tokens and resolves a final result', async () => {
    const { provider, fake } = setup();
    const gen = provider.generate({ messages: ask, stream: true });
    const { tokens, result } = await collect(gen);
    expect(tokens).toEqual(['Hello', ',', ' world', '.']);
    expect(result).toMatchObject({
      text: 'Hello, world.',
      cancelled: false,
      provider: 'embedded',
      model: 'big',
    });
    expect(fake.children[0].llama.calls.loadModel[0].modelPath).toBe(path.join(MODELS_DIR, 'big.gguf'));
  });

  it('keeps the model resident between generations', async () => {
    const { provider, fake } = setup();
    await provider.generate({ messages: ask }).result;
    await provider.generate({ messages: ask }).result;
    expect(fake.children[0].llama.calls.loadModel).toHaveLength(1);
  });

  it('stream: false yields the whole answer once', async () => {
    const { provider } = setup();
    const { tokens, result } = await collect(provider.generate({ messages: ask, stream: false }));
    expect(tokens).toEqual(['Hello, world.']);
    expect(result.text).toBe('Hello, world.');
  });

  it('passes format to the runtime', async () => {
    const { provider, fake } = setup();
    await provider.generate({ messages: ask, format: 'json' }).result;
    expect(fake.children[0].llama.calls.prompt[0].options.grammar).toEqual({ kind: 'builtin', name: 'json' });
  });

  it('the cpuOnly setting is passed to the host and forces CPU', async () => {
    const { provider, fake } = setup({ settings: { cpuOnly: true } });
    const { result } = await collect(provider.generate({ messages: ask }));
    expect(fake.children[0].llama.calls.getLlama[0]).toMatchObject({ gpu: false });
    expect(result.gpu).toBe(false);
  });

  it('signal abort cancels the generation within 1 s and resolves cancelled', async () => {
    const { provider } = setup({ llama: createFakeLlama({ tokens: Array.from({ length: 5000 }, () => 't'), tickMs: 2 }) });
    const controller = new AbortController();
    const gen = provider.generate({ messages: ask, signal: controller.signal });
    let t0;
    const tokens = [];
    for await (const t of gen) {
      tokens.push(t);
      if (tokens.length === 3) {
        t0 = performance.now();
        controller.abort();
      }
    }
    const result = await gen.result;
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(tokens.length).toBeLessThan(5000);
  });

  it('an already-aborted signal resolves cancelled without generating', async () => {
    const { provider, fake } = setup();
    const controller = new AbortController();
    controller.abort();
    const { tokens, result } = await collect(provider.generate({ messages: ask, signal: controller.signal }));
    expect(tokens).toEqual([]);
    expect(result).toMatchObject({ cancelled: true, text: '' });
    expect(fake.children).toHaveLength(0);
  });

  it('a host crash rejects with a readable error and the next generate restarts the host and reloads', async () => {
    const { provider, fake } = setup({
      llama: (n) => (n === 0 ? createFakeLlama({ tokens: Array.from({ length: 5000 }, () => 't'), tickMs: 2 }) : createFakeLlama()),
    });
    const gen = provider.generate({ messages: ask });
    const iterate = (async () => {
      for await (const _ of gen) fake.children[0].crash(1);
    })();
    await expect(iterate).rejects.toThrow(/inference host stopped unexpectedly/i);
    await expect(gen.result).rejects.toThrow(/inference host stopped unexpectedly/i);
    const second = provider.generate({ messages: ask, stream: false });
    await expect(second.result).resolves.toMatchObject({ provider: 'embedded', text: 'Hello, world.' });
    expect(fake.children).toHaveLength(2);
    expect(fake.children[1].llama.calls.loadModel).toHaveLength(1);
  });
});

describe('needsLoad() (ASK-012)', () => {
  it('is true before the first load and false once the active model is resident', async () => {
    const { provider } = setup();
    expect(provider.needsLoad()).toBe(true);
    await provider.load();
    expect(provider.needsLoad()).toBe(false);
    await provider.generate({ messages: ask }).result;
    expect(provider.needsLoad()).toBe(false);
  });

  it('is true again after a host crash forgets the loaded model', async () => {
    const { provider, fake } = setup();
    await provider.load();
    fake.children[0].crash(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(provider.needsLoad()).toBe(true);
  });

  it('is true when the cpuOnly setting changed since the load', async () => {
    const settings = { cpuOnly: false };
    const { provider } = setup({ settings });
    await provider.load();
    expect(provider.needsLoad()).toBe(false);
    settings.cpuOnly = true;
    expect(provider.needsLoad()).toBe(true);
  });

  it("is false for a model that isn't ready (there is nothing to load) and starts no host", () => {
    const { provider, fake } = setup({ store: fakeModelStore({ states: { big: 'not_downloaded', small: 'ready' } }) });
    expect(provider.needsLoad()).toBe(false);
    expect(fake.children).toHaveLength(0);
  });
});

describe("model must be 'ready' (AC5)", () => {
  it.each(['not_downloaded', 'downloading', 'corrupt'])("loading a model in state '%s' fails with 'model not downloaded'", async (state) => {
    const { provider, fake } = setup({ store: fakeModelStore({ states: { big: state, small: 'ready' } }) });
    const err = await provider.load().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toBe('model not downloaded');
    expect(err.code).toBe('model_not_downloaded');
    expect(fake.children).toHaveLength(0);
  });

  it("generate on a model that isn't ready rejects with 'model not downloaded'", async () => {
    const { provider } = setup({ store: fakeModelStore({ states: { big: 'not_downloaded', small: 'ready' } }) });
    const gen = provider.generate({ messages: ask });
    await expect(gen.result).rejects.toThrow('model not downloaded');
  });

  it('load({modelId}) loads a specific ready model', async () => {
    const { provider, fake } = setup();
    const info = await provider.load({ modelId: 'small' });
    expect(info.modelPath).toBe(path.join(MODELS_DIR, 'small.gguf'));
    expect(fake.children[0].llama.calls.loadModel[0].modelPath).toBe(path.join(MODELS_DIR, 'small.gguf'));
  });
});
