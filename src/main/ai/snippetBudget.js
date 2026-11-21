// The Ask snippet budget (epic 10 ASK-011, FR-062, NFR-028): how many
// estimated tokens of repository snippets the Ask graph may put in the prompt.
//
// The budget is the smallest of three limits:
//   1. The default, 3,000 prompt tokens (NFR-028, revised by ASK-001).
//   2. The context limit: the active provider's context (embedded: the host's
//      contextSize; Ollama: the num_ctx it runs with) minus the answer reserve
//      (the host's 1,024-token answer limit), scaled down for the error in the
//      chars/4 estimate, minus the system prompt, the question and the prompt
//      framing. A 2,048-token context can then never be overrun (ASK-010).
//   3. The throughput limit (embedded only): budgetTokens / promptTokensPerSec
//      must stay under the NFR-028 target for the backend in use (20 s CPU,
//      8 s GPU), with a margin for retrieval and the first token. Throughput is
//      measured by the embedded provider from the previous answer (or reported
//      at host load); before any measurement a conservative estimate for the
//      backend is used. A slower CPU gets fewer snippets, not a slower answer.
//
// Every count here is in the estimated tokens retrieval.js packs snippets by
// (chars / 4), and throughput is measured in the same unit, so the ratio holds.
import { estimateTokens } from './retrieval.js';
import { askSystemPrompt } from './askNodes/buildPrompt.js';
import { OLLAMA_CONTEXT_SIZE } from './providers/ollamaProvider.js';
import { PROVIDER_IDS } from './providers/provider.js';

/** The default snippet budget in prompt tokens (NFR-028, revised by ASK-001), and its ceiling. */
export const DEFAULT_SNIPPET_BUDGET = 3000;

/** Tokens kept free for the answer: the inference host's default maxTokens. */
export const ANSWER_RESERVE_TOKENS = 1024;

/** The user message's fixed text ("Snippets:", "Question:", the citation reminder) and the chat template. */
export const PROMPT_FRAMING_TOKENS = 64;

/** Share of the context the estimate may use: code often tokenizes denser than chars / 4. */
export const CONTEXT_ESTIMATE_SAFETY = 0.85;

/** Share of the NFR-028 target the prompt may take: the rest covers retrieval and the first token. */
export const TIME_SAFETY = 0.85;

/** NFR-028: send → first token, model already loaded. */
export const NFR028_TARGET_SECONDS = Object.freeze({ cpu: 20, gpu: 8 });

/**
 * Prompt throughput (estimated tokens per second) assumed before the first
 * measurement. Below what ASK-010 measured on its machine (CPU only about 125,
 * Vulkan iGPU about 400), so the first answer errs towards fewer snippets.
 */
export const PRIOR_PROMPT_TOKENS_PER_SEC = Object.freeze({ cpu: 100, gpu: 350 });

/** The context assumed when the provider can't report one (runtimeConfig's minimum). */
export const FALLBACK_CONTEXT_SIZE = 2048;

/** Never pack fewer than this many tokens, unless the context leaves less. */
export const MIN_SNIPPET_BUDGET = 256;

/** Chat-template tokens per message (role markers). */
const MESSAGE_OVERHEAD_TOKENS = 4;

const positive = (n) => Number.isFinite(n) && n > 0;

/** The backend class for a host's gpu value: false → 'cpu', 'vulkan'/'cuda'/'metal' → 'gpu'. */
export function backendClass(gpu) {
  return typeof gpu === 'string' && gpu !== '' ? 'gpu' : 'cpu';
}

/** Estimated prompt tokens of a chat message list, in the snippet budget's unit. */
export function estimatePromptTokens(messages) {
  if (!Array.isArray(messages)) return 0;
  return messages.reduce((n, m) => n + MESSAGE_OVERHEAD_TOKENS + estimateTokens(m?.content), 0);
}

/** Prompt tokens that are not snippets: the system prompt, the question and the framing. */
export function promptOverheadTokens(question) {
  return estimateTokens(askSystemPrompt()) + estimateTokens(String(question ?? '')) + PROMPT_FRAMING_TOKENS;
}

/**
 * Sizes the budget for one question.
 *
 * @param {object} opts
 * @param {number} [opts.contextSize]          the context the model runs with; omitted: no context limit
 * @param {'cpu'|'gpu'} [opts.backend]         the embedded backend; omitted: no throughput limit (not NFR-028)
 * @param {number|null} [opts.promptTokensPerSec]  measured; null: the backend's prior
 * @param {string} [opts.question]
 * @returns {{tokenBudget: number, contextLimit: number|null, throughputLimit: number|null,
 *            targetSeconds: number|null, promptTokensPerSec: number|null, overheadTokens: number}}
 */
export function sizeSnippetBudget({ contextSize, backend, promptTokensPerSec = null, question = '' } = {}) {
  const overheadTokens = promptOverheadTokens(question);
  let budget = DEFAULT_SNIPPET_BUDGET;

  let contextLimit = null;
  if (positive(contextSize)) {
    contextLimit = Math.floor((contextSize - ANSWER_RESERVE_TOKENS) * CONTEXT_ESTIMATE_SAFETY) - overheadTokens;
    budget = Math.min(budget, contextLimit);
  }

  let throughputLimit = null;
  let targetSeconds = null;
  let tps = null;
  if (backend === 'cpu' || backend === 'gpu') {
    targetSeconds = NFR028_TARGET_SECONDS[backend];
    tps = positive(promptTokensPerSec) ? promptTokensPerSec : PRIOR_PROMPT_TOKENS_PER_SEC[backend];
    // The whole prompt is evaluated before the first token, overhead included.
    throughputLimit = Math.floor(tps * targetSeconds * TIME_SAFETY) - overheadTokens;
    budget = Math.min(budget, throughputLimit);
  }

  // A floor so a very slow machine still gets a snippet or two, but never past the context.
  budget = Math.max(budget, Math.min(MIN_SNIPPET_BUDGET, contextLimit ?? MIN_SNIPPET_BUDGET));
  return {
    tokenBudget: Math.max(1, Math.floor(budget)),
    contextLimit,
    throughputLimit,
    targetSeconds,
    promptTokensPerSec: tps,
    overheadTokens,
  };
}

/**
 * The budget function aiIpc calls for each Ask: (provider, { question }) →
 * tokens. A provider with budgetInfo() (the embedded and Ollama providers)
 * reports { contextSize, backend?, promptTokensPerSec? }; the guarded wrapper
 * around a remote Ollama has none but runs with the same num_ctx; any other
 * remote provider keeps the default. Returns a number synchronously when the
 * provider has no budgetInfo(), and a promise otherwise.
 */
export function createSnippetBudgeter({ fallbackContextSize = FALLBACK_CONTEXT_SIZE } = {}) {
  return function budgetFor(provider, { question = '' } = {}) {
    if (typeof provider?.budgetInfo !== 'function') {
      let id = null;
      try {
        id = provider?.describe?.()?.provider ?? null;
      } catch {
        id = null;
      }
      const contextSize = id === PROVIDER_IDS.OLLAMA ? OLLAMA_CONTEXT_SIZE : undefined;
      return sizeSnippetBudget({ contextSize, question }).tokenBudget;
    }
    return Promise.resolve()
      .then(() => provider.budgetInfo())
      .then(
        (info) => info ?? {},
        // e.g. the model failed to load: size for the smallest context; generate reports the error.
        () => ({ contextSize: fallbackContextSize, backend: 'cpu' }),
      )
      .then((info) =>
        sizeSnippetBudget({
          contextSize: positive(info.contextSize) ? info.contextSize : fallbackContextSize,
          backend: info.backend,
          promptTokensPerSec: info.promptTokensPerSec ?? null,
          question,
        }).tokenBudget,
      );
  };
}
