// SEMRET-002: inferenceClient.embed(texts) returns one Float32Array of the
// model's dimension per text. The host runs in-process over fake ports
// (FakeHostChild) with a stubbed node-llama-cpp.
import { describe, it, expect, afterEach } from 'vitest';
import { createInferenceClient, InferenceError } from '../../../../src/main/ai/inferenceClient.js';
import { INFERENCE_ERROR, INFERENCE_OP } from '../../../../src/shared/inferenceProtocol.js';
import { createFakeFork } from '../../inference/fakeHostChild.js';
import { createFakeLlama } from '../../inference/fakeLlama.js';

const EMBED_MODEL = { modelPath: 'C:/m/jina-embeddings-v2-base-code-q8_0.gguf', dimensions: 768 };
const ask = [{ role: 'user', content: 'Say hello.' }];
const norm = (v) => Math.sqrt(v.reduce((s, x) => s + x * x, 0));

let client;
afterEach(() => client?.dispose());

describe('inference client: embed (SEMRET-002 AC6)', () => {
  it('embed(texts) returns one Float32Array of the model dimension per text', async () => {
    const { fork } = createFakeFork();
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => EMBED_MODEL });
    const vectors = await client.embed(['function add(a, b)', 'class Cache', 'retry with backoff']);
    expect(vectors).toHaveLength(3);
    for (const v of vectors) {
      expect(v).toBeInstanceOf(Float32Array);
      expect(v.length).toBe(768);
      expect(norm(v)).toBeCloseTo(1, 4);
    }
  });

  it('sends one embed request with the batch and the resolved model path', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork, resolveEmbeddingModel: async () => ({ ...EMBED_MODEL, options: { cpuOnly: true } }) });
    await client.embed(['a', 'b'], { maxTokens: 256 });
    const sent = children[0].posted.filter((m) => m.op === INFERENCE_OP.EMBED);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ texts: ['a', 'b'], modelPath: EMBED_MODEL.modelPath, maxTokens: 256, options: { cpuOnly: true } });
  });

  it('uses the dimension of the model actually loaded', async () => {
    const { fork } = createFakeFork({ llama: createFakeLlama({ embeddingDims: 16 }) });
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => ({ modelPath: EMBED_MODEL.modelPath }) });
    const [v] = await client.embed(['a']);
    expect(v).toBeInstanceOf(Float32Array);
    expect(v.length).toBe(16);
  });

  it('rejects when the vectors do not match the registry dimension', async () => {
    const { fork } = createFakeFork({ llama: createFakeLlama({ embeddingDims: 16 }) });
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => EMBED_MODEL });
    const err = await client.embed(['a']).catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe(INFERENCE_ERROR.EMBED_FAILED);
    expect(err.message).toMatch(/768/);
  });

  it('a per-call model overrides the resolver', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork });
    const vectors = await client.embed(['a'], { modelPath: 'C:/m/other.gguf', dimensions: 768 });
    expect(vectors[0].length).toBe(768);
    expect(children[0].posted.find((m) => m.op === INFERENCE_OP.EMBED).modelPath).toBe('C:/m/other.gguf');
  });

  it('rejects with no_model when no embedding model is available, without forking a host', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => null });
    const err = await client.embed(['a']).catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe(INFERENCE_ERROR.NO_MODEL);
    expect(children).toHaveLength(0);
  });

  it('returns [] for an empty batch and rejects texts that are not strings', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => EMBED_MODEL });
    expect(await client.embed([])).toEqual([]);
    expect(children).toHaveLength(0);
    const err = await client.embed(['a', 2]).catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe(INFERENCE_ERROR.BAD_REQUEST);
  });

  it('rejects in-flight embeds with a readable error when the host crashes', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ embedMs: 30 }) });
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => EMBED_MODEL });
    const pending = client.embed(['a', 'b', 'c']);
    await new Promise((r) => setTimeout(r, 10));
    children[0].crash(1);
    const err = await pending.catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe(INFERENCE_ERROR.HOST_EXITED);
  });
});

describe('inference client: generate over embed (SEMRET-002 AC5)', () => {
  it('a generate started during a long embed batch finishes first', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ embedMs: 10, tickMs: 1 }) });
    client = createInferenceClient({ fork, resolveEmbeddingModel: () => EMBED_MODEL });
    await client.load('C:/m/qwen.gguf');
    const finished = [];
    const batch = client.embed(Array.from({ length: 8 }, (_, i) => `chunk ${i}`)).then(() => finished.push('embed'));
    await new Promise((r) => setTimeout(r, 15));
    const gen = client.generate(ask).result.then(() => finished.push('generate'));
    await Promise.all([batch, gen]);
    expect(finished).toEqual(['generate', 'embed']);
    const log = children[0].llama.calls.log;
    const start = log.indexOf('prompt:start');
    const end = log.indexOf('prompt:end');
    expect(log.slice(start, end).some((e) => e.startsWith('embed:'))).toBe(false);
  });
});
