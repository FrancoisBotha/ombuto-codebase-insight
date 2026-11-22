// TOOLS-006 (FR-203): Embedded tool calls through node-llama-cpp functions.
// The provider forwards the tool definitions to the inference host, which
// runs LlamaChat.generateResponse with them as `functions` (no handlers: the
// calls come back to the caller as result.toolCalls instead of running in the
// host). Tool results are sent back as functionCall items in the chat
// history. supportsTools() is false for registry models flagged
// functionCalling: false. Runs the real inference client and host with a
// stubbed node-llama-cpp.
import { describe, it, expect, afterEach } from 'vitest';
import path from 'node:path';
import { createInferenceClient } from '../../../../../src/main/ai/inferenceClient.js';
import { createEmbeddedProvider } from '../../../../../src/main/ai/providers/embeddedProvider.js';
import { validateRegistry } from '../../../../../src/main/models/modelRegistry.js';
import { createFakeFork } from '../../../inference/fakeHostChild.js';
import { createFakeLlama } from '../../../inference/fakeLlama.js';

const MODELS_DIR = path.join('C:', 'fake', 'models');
const registry = {
  schemaVersion: 1,
  models: [
    { id: 'tooly', name: 'Tooly 7B', default: true, filename: 'tooly.gguf', sizeBytes: 2000, contextLength: 32768, minRamMb: 6144 },
    { id: 'plain', name: 'Plain 1B', default: false, filename: 'plain.gguf', sizeBytes: 1000, contextLength: 32768, minRamMb: 4096, functionCalling: false },
  ],
};

const TOOLS = [
  {
    name: 'get_hotspots',
    description: 'The riskiest files.',
    parameters: { type: 'object', properties: { limit: { type: 'integer' } } },
  },
];

/**
 * Adds a fake LlamaChat to the fake node-llama-cpp module: it streams
 * `tokens`, then returns `functionCalls` (stopReason 'functionCalls') when
 * given, and records each generateResponse call.
 */
function withFakeLlamaChat({ tokens = ['Checking.'], functionCalls = [] } = {}) {
  const fake = createFakeLlama();
  const chatCalls = [];
  fake.module.LlamaChat = class {
    constructor(options) {
      this.options = options;
    }
    async generateResponse(history, options) {
      chatCalls.push({ history: structuredClone(history), functions: structuredClone(options.functions), options });
      for (const t of tokens) options.onTextChunk?.(t);
      return {
        response: tokens.join(''),
        fullResponse: [tokens.join('')],
        ...(functionCalls.length ? { functionCalls: functionCalls.map((c) => ({ ...c, raw: [] })) } : {}),
        lastEvaluation: { cleanHistory: history, contextWindow: history, contextShiftMetadata: null },
        metadata: { stopReason: functionCalls.length ? 'functionCalls' : 'eogToken' },
      };
    }
    dispose() {}
  };
  return { fake, chatCalls };
}

let client;
afterEach(() => client?.dispose());

function setup({ llama, active = 'tooly' } = {}) {
  const fork = createFakeFork(() => ({ llama }));
  client = createInferenceClient({ fork: fork.fork });
  const modelStore = { registry, getActiveModelId: () => active, getState: () => 'ready' };
  return createEmbeddedProvider({ client, modelStore, modelsDir: MODELS_DIR });
}

const collect = async (gen) => {
  const tokens = [];
  for await (const t of gen) tokens.push(t);
  return { tokens, result: await gen.result };
};

describe('model registry functionCalling flag', () => {
  it('accepts a boolean functionCalling and rejects anything else', () => {
    const real = (id, extra) => ({
      id,
      name: id,
      url: `https://huggingface.co/x/${id}.gguf`,
      sizeBytes: 10,
      sha256: '3f786850e387550fdab836ed7e6dc881de23001b8a0b3c5e8f1d2a4b6c7d9e0f',
      licence: 'MIT',
      contextLength: 4096,
      minRamMb: 1024,
      default: true,
      ...extra,
    });
    expect(validateRegistry({ models: [real('a', { functionCalling: false })] }).ok).toBe(true);
    const bad = validateRegistry({ models: [real('a', { functionCalling: 'no' })] });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join()).toMatch(/functionCalling must be a boolean/);
  });
});

describe('Embedded supportsTools (AC4)', () => {
  it('is supported for a registry model not flagged otherwise', async () => {
    const provider = setup({ llama: createFakeLlama() });
    expect(await provider.supportsTools()).toEqual({ supported: true, reason: null });
  });

  it('is unsupported, with the reason, for a model flagged functionCalling: false', async () => {
    const provider = setup({ llama: createFakeLlama(), active: 'plain' });
    const r = await provider.supportsTools();
    expect(r.supported).toBe(false);
    expect(r.reason).toContain('Plain 1B');
  });
});

describe('Embedded generate with tools (AC1, AC4, AC6)', () => {
  it('passes the definitions as node-llama-cpp functions and returns the calls as toolCalls', async () => {
    const { fake, chatCalls } = withFakeLlamaChat({ functionCalls: [{ functionName: 'get_hotspots', params: { limit: 3 } }] });
    const provider = setup({ llama: fake });
    const { tokens, result } = await collect(
      provider.generate({ messages: [{ role: 'system', content: 'Use tools.' }, { role: 'user', content: 'Riskiest?' }], tools: TOOLS }),
    );
    expect(chatCalls).toHaveLength(1);
    expect(chatCalls[0].functions).toEqual({ get_hotspots: { description: 'The riskiest files.', params: TOOLS[0].parameters } });
    expect(chatCalls[0].history).toEqual([
      { type: 'system', text: 'Use tools.' },
      { type: 'user', text: 'Riskiest?' },
    ]);
    expect(fake.calls.prompt).toHaveLength(0); // the LlamaChatSession path is not used
    expect(tokens).toEqual(['Checking.']);
    expect(result.text).toBe('Checking.');
    expect(result.toolCalls).toEqual([{ id: expect.any(String), name: 'get_hotspots', arguments: { limit: 3 } }]);
  });

  it('sends tool results back as functionCall items on the model turn', async () => {
    const { fake, chatCalls } = withFakeLlamaChat({ tokens: ['a.js is riskiest.'] });
    const provider = setup({ llama: fake });
    const { result } = await collect(
      provider.generate({
        tools: TOOLS,
        messages: [
          { role: 'user', content: 'Riskiest?' },
          { role: 'assistant', content: 'Checking.', toolCalls: [{ id: 'c1', name: 'get_hotspots', arguments: { limit: 3 } }] },
          { role: 'tool', toolCallId: 'c1', name: 'get_hotspots', content: '{"rows":[{"path":"a.js"}]}' },
        ],
      }),
    );
    expect(chatCalls[0].history).toEqual([
      { type: 'user', text: 'Riskiest?' },
      {
        type: 'model',
        response: [
          'Checking.',
          {
            type: 'functionCall',
            name: 'get_hotspots',
            description: 'The riskiest files.',
            params: { limit: 3 },
            result: '{"rows":[{"path":"a.js"}]}',
            startsNewChunk: true,
          },
        ],
      },
    ]);
    expect(result.text).toBe('a.js is riskiest.');
    expect(result.toolCalls).toEqual([]);
  });

  it('without tools, uses the chat session as before and returns no toolCalls', async () => {
    const fake = createFakeLlama({ tokens: ['Hi'] });
    const provider = setup({ llama: fake });
    const { result } = await collect(provider.generate({ messages: [{ role: 'user', content: 'q' }] }));
    expect(fake.calls.prompt).toHaveLength(1);
    expect(result.text).toBe('Hi');
    expect(result).not.toHaveProperty('toolCalls');
  });
});
