// ASK-011: the Ask snippet budget is sized to the active provider's context
// (FR-062) and, for the embedded provider, to its measured prompt throughput so
// that budgetTokens / promptTokensPerSec stays under the NFR-028 target
// (20 s CPU, 8 s GPU). Every provider here is a stub.
import { describe, it, expect, vi } from 'vitest';
import {
  ANSWER_RESERVE_TOKENS,
  DEFAULT_SNIPPET_BUDGET,
  NFR028_TARGET_SECONDS,
  createSnippetBudgeter,
  estimatePromptTokens,
  promptOverheadTokens,
  sizeSnippetBudget,
} from '../../../../src/main/ai/snippetBudget.js';
import { createEmbeddedProvider } from '../../../../src/main/ai/providers/embeddedProvider.js';
import { OLLAMA_CONTEXT_SIZE } from '../../../../src/main/ai/providers/ollamaProvider.js';

const QUESTION = 'Where is the inference host started, and how does main restart it after a crash?';
const overhead = promptOverheadTokens(QUESTION);
const secondsFor = (budget, tps) => (budget + overhead) / tps;

/** A stubbed provider: describe() plus budgetInfo() as the embedded / Ollama providers expose it. */
const stubProvider = (info, id = 'embedded') => ({
  describe: () => ({ provider: id, model: 'm' }),
  generate: vi.fn(),
  budgetInfo: vi.fn(async () => info),
});

describe('context limit (AC1)', () => {
  it('a 2,048-token context gets a budget that leaves room for the system prompt, question and answer', async () => {
    const budgetFor = createSnippetBudgeter();
    const budget = await budgetFor(stubProvider({ contextSize: 2048, backend: 'gpu', promptTokensPerSec: 5000 }), { question: QUESTION });
    expect(budget).toBeGreaterThan(0);
    expect(budget).toBeLessThan(DEFAULT_SNIPPET_BUDGET);
    expect(budget + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(2048);
  });

  it('an 8,192-token context on a fast GPU keeps the default 3,000-token budget', async () => {
    const budgetFor = createSnippetBudgeter();
    const budget = await budgetFor(stubProvider({ contextSize: 8192, backend: 'gpu', promptTokensPerSec: 2000 }), { question: QUESTION });
    expect(budget).toBe(DEFAULT_SNIPPET_BUDGET);
    expect(budget + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(8192);
  });

  it('never exceeds context minus system prompt, question and answer reserve, for any context', () => {
    for (const contextSize of [1024, 1536, 2048, 3000, 4096, 6144, 8192, 16384, 32768]) {
      const { tokenBudget } = sizeSnippetBudget({ contextSize, question: QUESTION });
      expect(tokenBudget).toBeGreaterThan(0);
      expect(tokenBudget).toBeLessThanOrEqual(Math.max(1, contextSize - overhead - ANSWER_RESERVE_TOKENS));
    }
  });

  it("sizes Ollama to the context it runs with (num_ctx), also when it is reached through the guard", async () => {
    const budgetFor = createSnippetBudgeter();
    const local = await budgetFor(stubProvider({ contextSize: OLLAMA_CONTEXT_SIZE }, 'ollama'), { question: QUESTION });
    expect(local + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(OLLAMA_CONTEXT_SIZE);
    const guarded = { describe: () => ({ provider: 'ollama', model: 'm', remote: true, guarded: true }), generate: vi.fn() };
    const viaGuard = await budgetFor(guarded, { question: QUESTION });
    expect(viaGuard).toBe(local);
  });

  it('keeps the default budget for a provider with no known context (remote APIs)', async () => {
    const budgetFor = createSnippetBudgeter();
    const remote = { describe: () => ({ provider: 'openrouter', model: 'x', remote: true }), generate: vi.fn() };
    expect(await budgetFor(remote, { question: QUESTION })).toBe(DEFAULT_SNIPPET_BUDGET);
  });

  it('falls back to a small, safe budget when the provider cannot report its context', async () => {
    const budgetFor = createSnippetBudgeter();
    const broken = { describe: () => ({ provider: 'embedded' }), generate: vi.fn(), budgetInfo: vi.fn(async () => { throw new Error('load failed'); }) };
    const budget = await budgetFor(broken, { question: QUESTION });
    expect(budget).toBeGreaterThan(0);
    expect(budget + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(2048);
  });
});

describe('prompt throughput (AC2)', () => {
  it('a slow CPU gets fewer snippets so the prompt stays under the 20 s CPU target', async () => {
    const budgetFor = createSnippetBudgeter();
    const tps = 60; // about half the ASK-010 machine's CPU-only rate
    const budget = await budgetFor(stubProvider({ contextSize: 8192, backend: 'cpu', promptTokensPerSec: tps }), { question: QUESTION });
    expect(budget).toBeLessThan(DEFAULT_SNIPPET_BUDGET);
    expect(budget).toBeGreaterThan(0);
    expect(budget / tps).toBeLessThan(NFR028_TARGET_SECONDS.cpu);
    expect(secondsFor(budget, tps)).toBeLessThan(NFR028_TARGET_SECONDS.cpu);
  });

  it('the ASK-010 CPU case (25.8 s at 3,000 tokens) is sized under 20 s', () => {
    const tps = (DEFAULT_SNIPPET_BUDGET + overhead) / 25.8;
    const { tokenBudget } = sizeSnippetBudget({ contextSize: 8192, backend: 'cpu', promptTokensPerSec: tps, question: QUESTION });
    expect(secondsFor(tokenBudget, tps)).toBeLessThan(20);
  });

  it('a GPU is held to the 8 s target', () => {
    const tps = (DEFAULT_SNIPPET_BUDGET + overhead) / 8.1; // the slow Vulkan iGPU run in ASK-010
    const { tokenBudget, targetSeconds } = sizeSnippetBudget({ contextSize: 8192, backend: 'gpu', promptTokensPerSec: tps, question: QUESTION });
    expect(targetSeconds).toBe(NFR028_TARGET_SECONDS.gpu);
    expect(secondsFor(tokenBudget, tps)).toBeLessThan(8);
  });

  it('before any measurement the embedded budget uses a conservative estimate for the backend', () => {
    const cpu = sizeSnippetBudget({ contextSize: 8192, backend: 'cpu', question: QUESTION });
    const gpu = sizeSnippetBudget({ contextSize: 8192, backend: 'gpu', question: QUESTION });
    expect(cpu.tokenBudget).toBeLessThan(gpu.tokenBudget);
    expect(cpu.promptTokensPerSec).toBeGreaterThan(0);
    expect(secondsFor(cpu.tokenBudget, cpu.promptTokensPerSec)).toBeLessThan(20);
    expect(secondsFor(gpu.tokenBudget, gpu.promptTokensPerSec)).toBeLessThan(8);
  });

  it('the context limit still wins when it is lower than the throughput limit', () => {
    const { tokenBudget } = sizeSnippetBudget({ contextSize: 2048, backend: 'cpu', promptTokensPerSec: 60, question: QUESTION });
    expect(tokenBudget + overhead + ANSWER_RESERVE_TOKENS).toBeLessThanOrEqual(2048);
    expect(secondsFor(tokenBudget, 60)).toBeLessThan(20);
  });
});

describe('embedded provider measurements (AC2)', () => {
  const registry = { models: [{ id: 'big', name: 'Big', filename: 'big.gguf', sizeBytes: 2000, contextLength: 32768 }] };
  const modelStore = { registry, getActiveModelId: () => 'big', getState: () => 'ready' };

  /** A stubbed inference client: the host's load info and a generation that took `firstTokenMs`. */
  function stubClient({ contextSize = 8192, gpu = false, firstTokenMs = 20000 } = {}) {
    let loaded = null;
    const client = {
      firstTokenMs,
      load: vi.fn(async (modelPath, options) => {
        loaded = { modelPath, options, cpuOnly: options.cpuOnly, gpu, contextSize, threads: 7 };
        return { ...loaded };
      }),
      loadedModel: () => (loaded ? { ...loaded } : null),
      generate: vi.fn(() => ({ id: 'g1', result: Promise.resolve({ text: 'ok', cancelled: false, tokenCount: 1, firstTokenMs: client.firstTokenMs }) })),
      cancel: vi.fn(),
      unload: vi.fn(),
      status: vi.fn(),
    };
    return client;
  }

  const bigPrompt = (tokens) => [
    { role: 'system', content: 'x'.repeat(400) },
    { role: 'user', content: 'y'.repeat(tokens * 4 - 400) },
  ];

  it("reports the host's contextSize and backend at load, before any answer", async () => {
    const client = stubClient({ contextSize: 2048, gpu: 'vulkan' });
    const provider = createEmbeddedProvider({ client, modelStore, modelsDir: 'C:\\m' });
    await expect(provider.budgetInfo()).resolves.toMatchObject({ contextSize: 2048, backend: 'gpu', promptTokensPerSec: null });
    expect(client.load).toHaveBeenCalledTimes(1);
  });

  it('measures prompt throughput from the previous answer and the next budget follows it', async () => {
    const client = stubClient({ contextSize: 8192, gpu: false, firstTokenMs: 40000 });
    const provider = createEmbeddedProvider({ client, modelStore, modelsDir: 'C:\\m' });
    const messages = bigPrompt(2400);
    await provider.generate({ messages }).result;
    const info = await provider.budgetInfo();
    expect(info.backend).toBe('cpu');
    expect(info.promptTokensPerSec).toBeCloseTo(estimatePromptTokens(messages) / 40, 0);

    const budget = await createSnippetBudgeter()(provider, { question: QUESTION });
    expect(budget / info.promptTokensPerSec).toBeLessThan(20);
    expect(secondsFor(budget, info.promptTokensPerSec)).toBeLessThan(20);
  });

  it('ignores a retry (KV-cache reuse) and a cancelled-before-first-token generation', async () => {
    const client = stubClient({ firstTokenMs: 500 });
    const provider = createEmbeddedProvider({ client, modelStore, modelsDir: 'C:\\m' });
    const retry = [...bigPrompt(2400), { role: 'assistant', content: 'a' }, { role: 'user', content: 'again' }];
    await provider.generate({ messages: retry }).result;
    client.firstTokenMs = null;
    await provider.generate({ messages: bigPrompt(2400) }).result;
    expect((await provider.budgetInfo()).promptTokensPerSec).toBeNull();
  });
});
