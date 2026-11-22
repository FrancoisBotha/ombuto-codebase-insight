// The AI provider interface (epic 10 ASK-003). Every provider (Embedded now,
// Ollama in ASK-004, the remote providers in Epic 11, the CLI providers in
// Epic 13) is a thin object with these methods. We don't use LangChain model
// wrappers; the Ask graph (ASK-006) talks to this interface only.
//
//   generate({ messages, stream = true, signal, format, maxTokens, temperature })
//     messages  [{ role: 'system' | 'user' | 'assistant', content: string }]
//     stream    true: tokens are yielded as they arrive; false: the whole
//               answer is yielded once at the end
//     signal    AbortSignal; aborting ends generation (within 1 s for
//               Embedded) and the result resolves with cancelled: true
//     format    'text' (default), 'json' or a JSON schema object
//   → a GenerationStream: an async iterator of token strings, plus
//     `result`, a promise for { text, cancelled, provider, model, ... }.
//     A failure rejects both the iterator and `result`.
//
//   Tool calls (epic 36 TOOLS-006, FR-203; details in ./tools.js):
//     generate({ ..., tools }) also takes tool definitions
//     [{ name, description, parameters }]; the result then carries
//     toolCalls: [{ id, name, arguments }] next to the text. Messages may
//     include assistant turns with toolCalls and { role: 'tool' } results.
//     supportsTools() → Promise<{ supported, reason }> says whether the
//     active provider and model take tools, and why not.
//
//   describe() → { provider, model, badge, remote? }
//     provider  a PROVIDER_IDS value, stored as ai_answer.provider
//     model     the model id (registry id or server model name)
//     badge     the privacy badge text, e.g. 'Local · Embedded' (FR-067, FR-075)
//     remote    true when requests leave this machine (the remote clients, the
//               local CLI providers — the CLI sends the prompt to its own
//               provider — and a non-loopback Ollama endpoint); such providers are only
//               called through the guarded send path (Epic 11, NFR-019)

export const PROVIDER_IDS = Object.freeze({
  EMBEDDED: 'embedded',
  OLLAMA: 'ollama',
  OPENROUTER: 'openrouter',
  ANTHROPIC: 'anthropic',
  OPENAI: 'openai',
  CLI_CLAUDE: 'cli:claude',
  CLI_CODEX: 'cli:codex',
  CLI_GEMINI: 'cli:gemini',
});

export const PROVIDER_BADGES = Object.freeze({
  [PROVIDER_IDS.EMBEDDED]: 'Local · Embedded',
  [PROVIDER_IDS.OLLAMA]: 'Local · Ollama',
  [PROVIDER_IDS.OPENROUTER]: 'OpenRouter',
  [PROVIDER_IDS.ANTHROPIC]: 'Direct API',
  [PROVIDER_IDS.OPENAI]: 'Direct API',
  [PROVIDER_IDS.CLI_CLAUDE]: 'Local CLI · Claude Code',
  [PROVIDER_IDS.CLI_CODEX]: 'Local CLI · Codex',
  [PROVIDER_IDS.CLI_GEMINI]: 'Local CLI · Gemini CLI',
});

/** The badge for an Ollama provider on a non-loopback (remote, guarded) endpoint. */
export const REMOTE_OLLAMA_BADGE = 'Remote · Ollama';

export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{code?: string, provider?: string, cause?: unknown, [key: string]: unknown}} [details]
   */
  constructor(message, { code = 'provider_error', provider, cause, ...rest } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ProviderError';
    this.code = code;
    if (provider) this.provider = provider;
    Object.assign(this, rest);
  }
}

/** Throws a TypeError unless `provider` implements generate() and describe(). */
export function assertProvider(provider) {
  if (!provider || typeof provider.generate !== 'function' || typeof provider.describe !== 'function') {
    throw new TypeError('A provider needs generate({messages, stream, signal, format}) and describe()');
  }
  return provider;
}

/**
 * Builds a GenerationStream from `run(push)`: `run` calls `push(token)` for
 * each token and resolves with the final result. Tokens are buffered until
 * the consumer reads them; the iterator ends when `run` settles.
 *
 * @param {(push: (token: string) => void) => Promise<object>} run
 * @returns {AsyncIterable<string> & {result: Promise<object>}}
 */
export function createGenerationStream(run) {
  const queue = [];
  let waiter = null;
  let finished = false;
  let failure = null;

  const wake = () => {
    if (!waiter) return;
    const w = waiter;
    waiter = null;
    w();
  };
  const push = (token) => {
    if (finished || typeof token !== 'string' || token === '') return;
    queue.push(token);
    wake();
  };

  const result = Promise.resolve()
    .then(() => run(push))
    .then(
      (value) => {
        finished = true;
        wake();
        return value;
      },
      (err) => {
        finished = true;
        failure = err;
        wake();
        throw err;
      },
    );
  // Consumers that only iterate still see the error there; don't also report it as unhandled.
  result.catch(() => {});

  async function* iterate() {
    for (;;) {
      if (queue.length > 0) {
        yield queue.shift();
        continue;
      }
      if (finished) {
        if (failure) throw failure;
        return;
      }
      await new Promise((resolve) => (waiter = resolve));
    }
  }

  const iterator = iterate();
  return {
    result,
    [Symbol.asyncIterator]() {
      return iterator;
    },
  };
}
