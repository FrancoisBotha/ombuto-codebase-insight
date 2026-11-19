// Test double for node-llama-cpp (ASK-003). Unit tests never load the real
// runtime: this mirrors the slice of the v3 API the inference host uses
// (getLlama, loadModel, createContext, getSequence, LlamaChatSession,
// getGrammarFor, createGrammarForJsonSchema) and records every call.
//
// The chat session emits one token per tick. Options:
//   gpu            what auto-detection "finds" ('vulkan' | 'cuda' | 'metal' | false)
//   tokens         the reply, one entry per token
//   tickMs         delay between tokens
//   firstTokenMs   delay before the first token (prompt processing)
//   ignoreAbort    keep generating after the signal fires (a hung generation)
//   loadError      message thrown by loadModel
//   generateError  message thrown by prompt()
//   cpuMathCores   physical cores reported by the runtime
//   embeddingDims  length of the vectors an embedding context returns (SEMRET-002)
//   embedMs        delay per getEmbeddingFor call
//   embedError     message thrown by getEmbeddingFor
//
// calls.log records 'prompt:start' / 'prompt:end' / 'embed:<text>' in the
// order they happen, so tests can check that generate runs before queued
// embed batches.

export function createFakeLlama({
  gpu = 'vulkan',
  tokens = ['Hello', ',', ' world', '.'],
  tickMs = 2,
  firstTokenMs = 0,
  ignoreAbort = false,
  loadError = null,
  generateError = null,
  cpuMathCores = 8,
  embeddingDims = 768,
  embedMs = 0,
  embedError = null,
} = {}) {
  const calls = {
    getLlama: [],
    loadModel: [],
    createContext: [],
    createEmbeddingContext: [],
    embed: [],
    prompt: [],
    setChatHistory: [],
    dispose: [],
    log: [],
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  class LlamaChatSession {
    constructor(options) {
      this.options = options;
      this.history = null;
    }
    setChatHistory(history) {
      this.history = history;
      calls.setChatHistory.push(history);
    }
    async prompt(text, options) {
      calls.prompt.push({ text, options, history: this.history });
      calls.log.push('prompt:start');
      try {
        return await this.#run(options);
      } finally {
        calls.log.push('prompt:end');
      }
    }
    async #run(options) {
      if (generateError) throw new Error(generateError);
      const { signal, onTextChunk, maxTokens = Infinity } = options;
      if (firstTokenMs) await sleep(firstTokenMs);
      let out = '';
      for (let i = 0; i < tokens.length && i < maxTokens; i += 1) {
        if (signal?.aborted && !ignoreAbort) {
          const err = new Error('This operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        await sleep(tickMs);
        if (signal?.aborted && !ignoreAbort) {
          const err = new Error('This operation was aborted');
          err.name = 'AbortError';
          throw err;
        }
        onTextChunk?.(tokens[i]);
        out += tokens[i];
      }
      return out;
    }
    dispose() {}
  }

  let llamaCount = 0;
  const module = {
    LlamaChatSession,
    async getLlama(options) {
      calls.getLlama.push(options);
      llamaCount += 1;
      const n = llamaCount;
      return {
        id: n,
        gpu: options?.gpu === false ? false : gpu,
        cpuMathCores,
        async getGpuDeviceNames() {
          return this.gpu ? ['Fake GPU'] : [];
        },
        async getGrammarFor(name) {
          return { kind: 'builtin', name };
        },
        async createGrammarForJsonSchema(schema) {
          return { kind: 'schema', schema };
        },
        async loadModel(opts) {
          calls.loadModel.push(opts);
          if (loadError) throw new Error(loadError);
          const modelPath = opts.modelPath;
          return {
            path: modelPath,
            embeddingVectorSize: embeddingDims,
            trainContextSize: 8192,
            // One token per whitespace-separated word.
            tokenize: (text) => text.split(/\s+/).filter(Boolean),
            detokenize: (tokens) => tokens.join(' '),
            async createEmbeddingContext(ctxOpts) {
              calls.createEmbeddingContext.push({ modelPath, ...ctxOpts });
              return {
                async getEmbeddingFor(input) {
                  const text = Array.isArray(input) ? input.join(' ') : input;
                  calls.embed.push({ modelPath, input });
                  calls.log.push(`embed:${text}`);
                  if (embedMs) await sleep(embedMs);
                  if (embedError) throw new Error(embedError);
                  // A deterministic, not-normalised vector: the host must normalise it.
                  const seed = [...text].reduce((a, c) => a + c.charCodeAt(0), 1);
                  return { vector: Array.from({ length: embeddingDims }, (_, i) => ((seed * (i + 1)) % 17) + 1) };
                },
                async dispose() {
                  calls.dispose.push('embeddingContext');
                },
              };
            },
            async createContext(ctxOpts) {
              calls.createContext.push(ctxOpts);
              return {
                contextSize: ctxOpts.contextSize,
                getSequence: () => ({ clearHistory: async () => {} }),
                async dispose() {
                  calls.dispose.push('context');
                },
              };
            },
            async dispose() {
              calls.dispose.push('model');
            },
          };
        },
        async dispose() {
          calls.dispose.push('llama');
        },
      };
    },
  };
  return { module, calls };
}
