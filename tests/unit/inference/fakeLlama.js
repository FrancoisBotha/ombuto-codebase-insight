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

export function createFakeLlama({
  gpu = 'vulkan',
  tokens = ['Hello', ',', ' world', '.'],
  tickMs = 2,
  firstTokenMs = 0,
  ignoreAbort = false,
  loadError = null,
  generateError = null,
  cpuMathCores = 8,
} = {}) {
  const calls = { getLlama: [], loadModel: [], createContext: [], prompt: [], setChatHistory: [], dispose: [] };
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
          return {
            path: opts.modelPath,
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
