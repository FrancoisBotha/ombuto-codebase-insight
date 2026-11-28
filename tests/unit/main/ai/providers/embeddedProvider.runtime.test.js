// NPX-005: the Embedded provider without the local AI runtime. When
// node-llama-cpp is missing, load and generate fail with code
// 'runtime_missing' (before any host starts), so the renderer can offer
// "Install local AI runtime"; the host's own runtime_missing answer surfaces
// with the same code.
import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import { createInferenceClient } from '../../../../../src/main/ai/inferenceClient.js';
import { createEmbeddedProvider, RUNTIME_NOT_INSTALLED } from '../../../../../src/main/ai/providers/embeddedProvider.js';
import { ProviderError } from '../../../../../src/main/ai/providers/provider.js';
import { runtimeMissingError } from '../../../../../src/inference/llamaRuntime.js';
import { createFakeFork } from '../../../inference/fakeHostChild.js';
import { createFakeLlama } from '../../../inference/fakeLlama.js';

const MODELS_DIR = path.join('C:', 'fake', 'models');
const registry = {
  schemaVersion: 1,
  models: [{ id: 'big', name: 'Big', default: true, filename: 'big.gguf', sizeBytes: 2000, contextLength: 32768, minRamMb: 6144 }],
};
const store = { registry, getActiveModelId: () => 'big', getState: () => 'ready' };
const MISSING = { status: 'missing', version: null, path: null, entry: null };
const INSTALLED = { status: 'installed', version: '3.22.3', path: 'p', entry: 'e' };

let client;
afterEach(() => client?.dispose());

function setup({ runtime, llama = createFakeLlama() } = {}) {
  const fake = createFakeFork(() => ({ llama }));
  client = createInferenceClient({ fork: fake.fork });
  const provider = createEmbeddedProvider({
    client,
    modelStore: store,
    modelsDir: MODELS_DIR,
    ...(runtime ? { resolveRuntime: () => runtime } : {}),
  });
  return { provider, fake };
}

describe("embedded provider with the runtime missing (NPX-005)", () => {
  it("load fails with code 'runtime_missing' and starts no host", async () => {
    const { provider, fake } = setup({ runtime: MISSING });
    const err = await provider.load().catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('runtime_missing');
    expect(err.message).toBe(RUNTIME_NOT_INSTALLED);
    expect(fake.children).toHaveLength(0);
  });

  it("generate rejects with code 'runtime_missing'", async () => {
    const { provider } = setup({ runtime: MISSING });
    const err = await provider.generate({ messages: [{ role: 'user', content: 'hi' }] }).result.catch((e) => e);
    expect(err.code).toBe('runtime_missing');
  });

  it('needsLoad is false: there is nothing to load yet', () => {
    const { provider } = setup({ runtime: MISSING });
    expect(provider.needsLoad()).toBe(false);
  });

  it("surfaces the host's runtime_missing answer with the same code", async () => {
    const llama = {
      get module() {
        throw runtimeMissingError();
      },
    };
    const { provider } = setup({ llama });
    const err = await provider.load().catch((e) => e);
    expect(err.code).toBe('runtime_missing');
  });

  it('loads normally once the runtime is installed', async () => {
    const { provider } = setup({ runtime: INSTALLED });
    const info = await provider.load();
    expect(info.modelPath).toBe(path.join(MODELS_DIR, 'big.gguf'));
  });
});
