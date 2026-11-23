// The Ollama provider (epic 10 ASK-004): an optional second local provider
// that talks to a user-run Ollama server over its HTTP API, implementing the
// provider interface in ./provider.js.
//
// - Models are listed from GET /api/tags; answers come from POST /api/chat,
//   streamed as NDJSON (one JSON object per line).
// - A loopback endpoint (localhost, 127.0.0.1, ::1) is local and unguarded.
//   Since Epic 11 (GUARD-003, lifting NFR-017) a non-loopback http(s)
//   endpoint is accepted too, and marked remote: describe().remote is true and
//   the badge reads 'Remote · Ollama'. A remote endpoint would send code off
//   the machine, so generate() refuses it (code remote_unguarded, no request)
//   unless the provider was built with allowRemote: true, which only the
//   guarded send path (GUARD-004) does. The check runs before every request.
//   Listing models and test() carry no repository content and work on either.
// - An AbortSignal aborts the HTTP request; generate() then resolves with
//   cancelled: true and the text received so far.
// - Every chat sets num_ctx to OLLAMA_CONTEXT_SIZE, and budgetInfo() reports
//   it, so the Ask snippet budget fits the context Ollama runs with (ASK-011).
// - test() reports ok / not reachable / no models with a readable message for
//   Settings → LLM Provider → Local · Ollama.
// - Tool calls (TOOLS-006, FR-203): tool definitions go in /api/chat as
//   `tools`; the reply's message.tool_calls come back as result.toolCalls,
//   and tool results are sent back as role 'tool' messages. supportsTools()
//   reads the model's capabilities from POST /api/show ('tools' listed).
import { createGenerationStream, PROVIDER_BADGES, PROVIDER_IDS, ProviderError, REMOTE_OLLAMA_BADGE } from './provider.js';
import { contentText, hasToolCalls, isToolResult, normalizeTools, parseToolArguments, toOpenAITools, toolSupport } from './tools.js';

export const LOOPBACK_HOSTS = Object.freeze(['localhost', '127.0.0.1', '::1']);

export const OLLAMA_TEST_STATUS = Object.freeze({
  OK: 'ok',
  NOT_REACHABLE: 'not_reachable',
  NO_MODELS: 'no_models',
  NOT_LOOPBACK: 'not_loopback',
  INVALID_ENDPOINT: 'invalid_endpoint',
});

/**
 * The context every chat runs with, sent as options.num_ctx (ASK-011). Ollama's
 * own default depends on its version and the server's OLLAMA_CONTEXT_LENGTH,
 * so it is set explicitly: the snippet budget is then sized to a context that
 * is known (FR-062). 4,096 is Ollama's current default, so a model already
 * loaded with the default is not reloaded.
 */
export const OLLAMA_CONTEXT_SIZE = 4096;

/**
 * The context a chat with tools runs with (Investigate, epic 36 TOOLS-008).
 * The Insight tool definitions alone are about 3,300 tokens, so at 4,096 Ollama
 * silently cut the start of the prompt (the system prompt) once a tool result
 * arrived. Only requests that carry tools use it; plain chats keep 4,096.
 */
export const OLLAMA_TOOLS_CONTEXT_SIZE = 16384;

/** How long test() and listModels() wait for /api/tags before giving up. */
export const DEFAULT_TAGS_TIMEOUT_MS = 5000;

// URL.hostname keeps the brackets on IPv6 literals.
const LOOPBACK_URL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const invalid = (input, reason) => ({
  ok: false,
  code: OLLAMA_TEST_STATUS.INVALID_ENDPOINT,
  message: `"${String(input ?? '').trim()}" isn't a valid Ollama endpoint: ${reason}. Use an address like http://127.0.0.1:11434.`,
});

/**
 * Checks that `input` is an http(s) server address and normalises it to its
 * origin (scheme, host and port; no trailing slash). A missing scheme defaults
 * to http. `remote` is false for a loopback host and true otherwise; a remote
 * endpoint must go through the outbound guard.
 *
 * @param {unknown} input
 * @returns {{ok: true, endpoint: string, remote: boolean} | {ok: false, code: string, message: string}}
 */
export function validateOllamaEndpoint(input) {
  if (typeof input !== 'string' || input.trim() === '') {
    return { ok: false, code: OLLAMA_TEST_STATUS.INVALID_ENDPOINT, message: 'Enter the Ollama endpoint, for example http://127.0.0.1:11434.' };
  }
  const text = input.trim();
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return invalid(text, 'it is not a URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return invalid(text, 'only http and https are supported');
  if (url.username || url.password) return invalid(text, "it can't contain a user name or password");
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    return invalid(text, 'give the server address only, without a path');
  }
  return { ok: true, endpoint: url.origin, remote: !LOOPBACK_URL_HOSTS.has(url.hostname) };
}

/** True when `input` is a valid endpoint on a non-loopback host. */
export function isRemoteOllamaEndpoint(input) {
  const checked = validateOllamaEndpoint(input);
  return checked.ok && checked.remote;
}

/** validateOllamaEndpoint, throwing a ProviderError (code invalid_endpoint) on failure. */
function requireChecked(input) {
  const checked = validateOllamaEndpoint(input);
  if (!checked.ok) throw new ProviderError(checked.message, { code: checked.code, provider: PROVIDER_IDS.OLLAMA });
  return checked;
}

const requireEndpoint = (input) => requireChecked(input).endpoint;

const isAbortError = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError';

const notReachable = (endpoint, cause) =>
  new ProviderError(`Ollama isn't responding at ${endpoint}. Check that Ollama is running.`, {
    code: OLLAMA_TEST_STATUS.NOT_REACHABLE,
    provider: PROVIDER_IDS.OLLAMA,
    endpoint,
    cause,
  });

async function httpError(response, what) {
  let detail = '';
  try {
    const text = await response.text();
    try {
      detail = JSON.parse(text)?.error ?? text;
    } catch {
      detail = text;
    }
  } catch {
    // keep the status alone
  }
  const suffix = detail ? `: ${String(detail).trim()}` : '';
  return new ProviderError(`Ollama ${what} failed with HTTP ${response.status}${suffix}`, {
    code: 'http_error',
    provider: PROVIDER_IDS.OLLAMA,
    status: response.status,
  });
}

const sameModel = (name, wanted) => name === wanted || name === `${wanted}:latest`;

/** How long supportsTools() waits for /api/show. */
export const DEFAULT_SHOW_TIMEOUT_MS = 5000;

/** Provider-neutral messages in Ollama's chat shape (tool calls and tool results); plain messages pass through. */
export function toOllamaMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => {
    if (hasToolCalls(m)) {
      return {
        role: 'assistant',
        content: contentText(m.content),
        tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: parseToolArguments(c.arguments) } })),
      };
    }
    if (isToolResult(m)) return { role: 'tool', ...(m.name ? { tool_name: m.name } : {}), content: contentText(m.content) };
    return m;
  });
}

/** message.tool_calls from an Ollama chat reply, as [{id, name, arguments}]. */
function readToolCalls(message, nextId) {
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  return calls
    .filter((c) => typeof c?.function?.name === 'string' && c.function.name !== '')
    .map((c) => ({
      id: typeof c.id === 'string' && c.id !== '' ? c.id : nextId(),
      name: c.function.name,
      arguments: parseToolArguments(c.function.arguments),
    }));
}

/**
 * @param {object} options
 * @param {string} [options.endpoint]  a fixed endpoint (validated now)
 * @param {string} [options.model]     a fixed model name
 * @param {() => {endpoint: string, model: string}} [options.getConfig]  read on every call instead (e.g. the provider settings store)
 * @param {typeof fetch} [options.fetch]
 * @param {number} [options.tagsTimeoutMs]
 * @param {number} [options.showTimeoutMs]  supportsTools()'s wait for /api/show
 * @param {boolean} [options.allowRemote]  let generate() use a non-loopback endpoint; ONLY the guarded send path sets this
 */
export function createOllamaProvider({
  endpoint,
  model = '',
  getConfig,
  fetch: fetchImpl = globalThis.fetch,
  tagsTimeoutMs = DEFAULT_TAGS_TIMEOUT_MS,
  showTimeoutMs = DEFAULT_SHOW_TIMEOUT_MS,
  allowRemote = false,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('createOllamaProvider needs fetch');
  if (getConfig !== undefined && typeof getConfig !== 'function') throw new TypeError('getConfig must be a function');
  if (!getConfig) {
    const fixed = { endpoint: requireEndpoint(endpoint), model: typeof model === 'string' ? model.trim() : '' };
    getConfig = () => fixed;
  }

  const config = () => {
    const c = getConfig() ?? {};
    return { endpoint: c.endpoint, model: typeof c.model === 'string' ? c.model.trim() : '' };
  };

  async function request(base, path, init) {
    try {
      return await fetchImpl(`${base}${path}`, init);
    } catch (err) {
      if (isAbortError(err)) throw err;
      throw notReachable(base, err);
    }
  }

  /** GET /api/tags on `base` (already validated). */
  async function fetchTags(base, signal) {
    const timeout = AbortSignal.timeout(tagsTimeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await request(base, '/api/tags', { method: 'GET', signal: combined });
    } catch (err) {
      if (timeout.aborted && !signal?.aborted) throw notReachable(base, err);
      throw err;
    }
    if (!response.ok) throw await httpError(response, 'model list');
    const body = await response.json().catch((cause) => {
      throw new ProviderError('Ollama returned an unreadable model list', { code: 'bad_response', provider: PROVIDER_IDS.OLLAMA, cause });
    });
    const models = Array.isArray(body?.models) ? body.models : [];
    return models
      .filter((m) => m && typeof m.name === 'string' && m.name !== '')
      .map((m) => ({
        name: m.name,
        ...(Number.isFinite(m.size) ? { sizeBytes: m.size } : {}),
        ...(m.details?.family ? { family: m.details.family } : {}),
        ...(m.details?.parameter_size ? { parameterSize: m.details.parameter_size } : {}),
      }));
  }

  return {
    describe() {
      const { endpoint: current, model: modelName } = config();
      const remote = isRemoteOllamaEndpoint(current);
      return {
        provider: PROVIDER_IDS.OLLAMA,
        model: modelName,
        badge: remote ? REMOTE_OLLAMA_BADGE : PROVIDER_BADGES[PROVIDER_IDS.OLLAMA],
        remote,
      };
    },

    /** For the snippet budget (ASK-011): the context chats run with. Not throughput-scaled (NFR-028 covers Embedded). */
    async budgetInfo() {
      return { contextSize: OLLAMA_CONTEXT_SIZE };
    },

    /**
     * Whether the selected model takes tool definitions: its /api/show
     * capabilities list 'tools'. Sends only the model name, so it works on a
     * remote endpoint too. Never throws.
     *
     * @returns {Promise<{supported: boolean, reason: string|null}>}
     */
    async supportsTools({ signal } = {}) {
      const { endpoint: raw, model: modelName } = config();
      const checked = validateOllamaEndpoint(raw);
      if (!checked.ok) return toolSupport(false, checked.message);
      if (!modelName) return toolSupport(false, 'No Ollama model is selected. Choose one in Settings → LLM Provider → Local · Ollama.');
      const timeout = AbortSignal.timeout(showTimeoutMs);
      try {
        const response = await request(checked.endpoint, '/api/show', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: modelName }),
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!response.ok) throw await httpError(response, 'model details');
        const body = await response.json();
        if (!Array.isArray(body?.capabilities)) {
          return toolSupport(false, `Ollama doesn't report what the model "${modelName}" can do. Update Ollama to use tools.`);
        }
        if (!body.capabilities.includes('tools')) {
          return toolSupport(false, `The Ollama model "${modelName}" doesn't support tool calls. Choose a model with tool support.`);
        }
        return toolSupport(true);
      } catch (err) {
        if (isAbortError(err)) return toolSupport(false, `Ollama isn't responding at ${checked.endpoint}. Check that Ollama is running.`);
        return toolSupport(false, err?.message ?? String(err));
      }
    },

    /** The server's models from /api/tags: [{name, sizeBytes?, family?, parameterSize?}]. */
    async listModels({ signal } = {}) {
      return fetchTags(requireEndpoint(config().endpoint), signal);
    },

    /**
     * Tests the connection: the configured endpoint, or a candidate `endpoint`
     * (and `model`) from the settings form before it is saved. Never throws.
     *
     * @returns {Promise<{ok: boolean, status: string, message: string, endpoint?: string, models?: string[], modelAvailable?: boolean|null}>}
     */
    async test({ endpoint: candidate, model: candidateModel, signal } = {}) {
      const current = config();
      const raw = candidate ?? current.endpoint;
      const wanted = typeof candidateModel === 'string' ? candidateModel.trim() : candidate === undefined ? current.model : '';
      const checked = validateOllamaEndpoint(raw);
      if (!checked.ok) return { ok: false, status: checked.code, message: checked.message };
      const base = checked.endpoint;
      const where = checked.remote ? { endpoint: base, remote: true } : { endpoint: base };

      let models;
      try {
        models = (await fetchTags(base, signal)).map((m) => m.name);
      } catch (err) {
        const detail = err?.code === 'http_error' ? ` (${err.message})` : '';
        return {
          ok: false,
          status: OLLAMA_TEST_STATUS.NOT_REACHABLE,
          ...where,
          message: `Ollama isn't responding at ${base}${detail}. Check that Ollama is running and the endpoint is right.`,
        };
      }

      if (models.length === 0) {
        return {
          ok: false,
          status: OLLAMA_TEST_STATUS.NO_MODELS,
          ...where,
          models: [],
          modelAvailable: wanted ? false : null,
          message: `Connected to Ollama at ${base}, but it has no models. Pull one first, for example "ollama pull qwen2.5-coder:3b".`,
        };
      }

      const modelAvailable = wanted ? models.some((name) => sameModel(name, wanted)) : null;
      const count = `${models.length} ${models.length === 1 ? 'model' : 'models'} available`;
      const note = modelAvailable === false ? ` The selected model "${wanted}" is not on the server; choose one from the list.` : '';
      return {
        ok: true,
        status: OLLAMA_TEST_STATUS.OK,
        ...where,
        models,
        modelAvailable,
        message: `Connected to Ollama at ${base}: ${count}.${note}`,
      };
    },

    /**
     * @param {{messages: object[], stream?: boolean, signal?: AbortSignal, format?: 'text'|'json'|object, maxTokens?: number, temperature?: number, tools?: object[]}} request
     */
    generate({ messages, stream = true, signal, format, maxTokens, temperature, tools } = {}) {
      return createGenerationStream(async (push) => {
        const toolDefs = normalizeTools(tools);
        const withTools = toolDefs.length > 0;
        const { endpoint: rawEndpoint, model: modelName } = config();
        const base = { provider: PROVIDER_IDS.OLLAMA, model: modelName };
        const checked = requireChecked(rawEndpoint);
        if (checked.remote && !allowRemote) {
          throw new ProviderError(
            `The Ollama endpoint ${checked.endpoint} is not on this machine, so requests to it must go through the outbound guard.`,
            { code: 'remote_unguarded', provider: PROVIDER_IDS.OLLAMA, endpoint: checked.endpoint },
          );
        }
        const endpointUrl = checked.endpoint;
        if (signal?.aborted) return { ...base, text: '', cancelled: true, tokenCount: 0 };
        if (!modelName) {
          throw new ProviderError('No Ollama model is selected. Choose one in Settings → LLM Provider → Local · Ollama.', {
            code: 'no_model',
            provider: PROVIDER_IDS.OLLAMA,
          });
        }

        const options = {
          num_ctx: withTools ? OLLAMA_TOOLS_CONTEXT_SIZE : OLLAMA_CONTEXT_SIZE,
          ...(Number.isFinite(maxTokens) ? { num_predict: maxTokens } : {}),
          ...(Number.isFinite(temperature) ? { temperature } : {}),
        };
        const body = {
          model: modelName,
          messages: withTools ? toOllamaMessages(messages) : messages,
          stream: stream !== false,
          ...(withTools ? { tools: toOpenAITools(toolDefs) } : {}),
          ...(format && format !== 'text' ? { format } : {}),
          options,
        };

        let text = '';
        let chunks = 0;
        let final = null;
        const toolCalls = [];
        let unnamed = 0;
        const nextId = () => `call_${(unnamed += 1)}`;
        const takeToolCalls = (message) => {
          if (!withTools) return;
          for (const call of readToolCalls(message, nextId)) toolCalls.push(call);
        };
        const cancelled = () => ({ ...base, text, cancelled: true, tokenCount: chunks });

        try {
          const response = await request(endpointUrl, '/api/chat', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal,
          });
          if (!response.ok) throw await httpError(response, 'chat');

          if (stream === false) {
            final = await response.json();
            if (final?.error) throw new ProviderError(`Ollama chat failed: ${final.error}`, { code: 'http_error', provider: PROVIDER_IDS.OLLAMA });
            text = final?.message?.content ?? '';
            takeToolCalls(final?.message);
            if (text) push(text);
          } else {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffered = '';
            const handleLine = (line) => {
              if (line.trim() === '') return;
              let chunk;
              try {
                chunk = JSON.parse(line);
              } catch (cause) {
                throw new ProviderError('Ollama sent an unreadable chat stream', { code: 'bad_response', provider: PROVIDER_IDS.OLLAMA, cause });
              }
              if (chunk.error) throw new ProviderError(`Ollama chat failed: ${chunk.error}`, { code: 'http_error', provider: PROVIDER_IDS.OLLAMA });
              const token = chunk.message?.content;
              if (typeof token === 'string' && token !== '') {
                text += token;
                chunks += 1;
                push(token);
              }
              takeToolCalls(chunk.message);
              if (chunk.done) final = chunk;
            };
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buffered += decoder.decode(value, { stream: true });
              let newline;
              while ((newline = buffered.indexOf('\n')) !== -1) {
                handleLine(buffered.slice(0, newline));
                buffered = buffered.slice(newline + 1);
              }
              if (signal?.aborted) {
                await reader.cancel().catch(() => {});
                return cancelled();
              }
            }
            handleLine(buffered + decoder.decode());
          }
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) return cancelled();
          throw err;
        }

        return {
          ...base,
          text,
          cancelled: false,
          tokenCount: Number.isFinite(final?.eval_count) ? final.eval_count : chunks,
          ...(Number.isFinite(final?.prompt_eval_count) ? { promptTokenCount: final.prompt_eval_count } : {}),
          ...(final?.done_reason ? { doneReason: final.done_reason } : {}),
          ...(withTools ? { toolCalls } : {}),
        };
      });
    },
  };
}
