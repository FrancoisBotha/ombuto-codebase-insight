// Shared plumbing for the remote provider clients (epic 11 GUARD-003): one
// streaming generate() over plain fetch, a Server-Sent Events reader, and the
// HTTP / API error → ProviderError code mapping. Each client module supplies
// only its request shape and its stream-event parser.
//
// INTERNAL: reached only through ./internal.js, which only the guarded send
// path (GUARD-004) imports. Never import this from the Ask graph.
//
// Secrets: the API key is read from the GUARD-002 key store inside generate(),
// at call time, and lives only in the request headers. It never appears in
// describe(), results or errors: every message built from server or network
// text is scrubbed of it, and network causes are replaced with scrubbed
// copies. Nothing here logs.
//
// Tool calls (TOOLS-006, FR-203): generate({ tools }) passes the normalised
// definitions to the client's buildRequest, the stream parser collects tool
// calls into acc.toolCalls, and the result then carries toolCalls.
// supportsTools() needs a selected model, then asks the client's own check.
import { createGenerationStream, PROVIDER_BADGES, ProviderError } from '../provider.js';
import { createToolCallAccumulator, normalizeTools, toolSupport } from '../tools.js';

/** ProviderError codes the remote clients use. */
export const REMOTE_ERROR_CODES = Object.freeze({
  NO_API_KEY: 'no_api_key',
  NO_MODEL: 'no_model',
  AUTH_FAILED: 'auth_failed',
  RATE_LIMITED: 'rate_limited',
  INSUFFICIENT_CREDITS: 'insufficient_credits',
  BAD_REQUEST: 'bad_request',
  TIMEOUT: 'timeout',
  PROVIDER_UNAVAILABLE: 'provider_unavailable',
  HTTP_ERROR: 'http_error',
  NETWORK: 'network',
  BAD_RESPONSE: 'bad_response',
});

const C = REMOTE_ERROR_CODES;

/** Maps an HTTP status to a ProviderError code. */
export function codeForStatus(status) {
  if (status === 401 || status === 403) return C.AUTH_FAILED;
  if (status === 402) return C.INSUFFICIENT_CREDITS;
  if (status === 408 || status === 504) return C.TIMEOUT;
  if (status === 429) return C.RATE_LIMITED;
  if (status >= 500) return C.PROVIDER_UNAVAILABLE; // includes Anthropic's 529 overloaded
  if (status >= 400) return C.BAD_REQUEST;
  return C.HTTP_ERROR;
}

/** Maps an API error type string (Anthropic / OpenAI envelopes) to a code, or null. */
export function codeForErrorType(type) {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
    case 'invalid_api_key':
      return C.AUTH_FAILED;
    case 'rate_limit_error':
    case 'rate_limit_exceeded':
    case 'insufficient_quota':
      return C.RATE_LIMITED;
    case 'overloaded_error':
    case 'api_error':
    case 'server_error':
      return C.PROVIDER_UNAVAILABLE;
    case 'invalid_request_error':
    case 'not_found_error':
    case 'request_too_large':
      return C.BAD_REQUEST;
    default:
      return null;
  }
}

/** Replaces every occurrence of `secret` in `text`. */
export function scrub(text, secret) {
  const s = String(text ?? '');
  return typeof secret === 'string' && secret !== '' ? s.split(secret).join('[redacted]') : s;
}

const isAbortError = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError';

/** The human-readable message in an error envelope: {error: {message}}, {error: '...'} or {message}. */
function envelopeMessage(body) {
  if (!body || typeof body !== 'object') return '';
  const e = body.error;
  if (typeof e === 'string') return e;
  if (e && typeof e.message === 'string') return e.message;
  return typeof body.message === 'string' ? body.message : '';
}

/** Builds a ProviderError for an error object received inside the stream. */
export function streamError({ provider, label, error, secret }) {
  const e = error && typeof error === 'object' ? error : { message: String(error ?? '') };
  const code =
    codeForErrorType(e.type) ??
    codeForErrorType(e.code) ??
    (Number.isInteger(e.code) ? codeForStatus(e.code) : null) ??
    C.PROVIDER_UNAVAILABLE;
  const detail = typeof e.message === 'string' && e.message !== '' ? `: ${e.message}` : '';
  return new ProviderError(scrub(`${label} stopped with an error${detail}`, secret), { code, provider });
}

async function httpError(response, { provider, label, secret }) {
  let detail = '';
  try {
    const text = await response.text();
    try {
      detail = envelopeMessage(JSON.parse(text)) || text;
    } catch {
      detail = text;
    }
  } catch {
    // keep the status alone
  }
  detail = String(detail).trim().slice(0, 500);
  const status = response.status;
  return new ProviderError(scrub(`${label} request failed with HTTP ${status}${detail ? `: ${detail}` : ''}`, secret), {
    code: codeForStatus(status),
    provider,
    status,
  });
}

function networkError(err, { provider, label, secret }) {
  const cause = new Error(scrub(err?.message ?? String(err), secret));
  cause.name = err?.name ?? 'Error';
  return new ProviderError(`Couldn't reach ${label}. Check the network connection.`, { code: C.NETWORK, provider, cause });
}

/**
 * Reads a Server-Sent Events body, calling `onEvent({event, data})` for each
 * dispatched event. Comment lines (": keep-alive") are skipped. Stops early
 * when `onEvent` returns true. Resolves true when the signal aborted the read.
 */
async function readSse(body, signal, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let event = '';
  let data = [];
  let stop = false;

  const dispatch = () => {
    if (data.length > 0) stop = onEvent({ event: event || 'message', data: data.join('\n') }) === true;
    event = '';
    data = [];
  };
  const handleLine = (line) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') data.push(value);
    else if (field === 'event') event = value;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffered = (buffered + decoder.decode(value, { stream: true })).replace(/\r\n?/g, '\n');
    let newline;
    while (!stop && (newline = buffered.indexOf('\n')) !== -1) {
      handleLine(buffered.slice(0, newline));
      buffered = buffered.slice(newline + 1);
    }
    if (stop || signal?.aborted) {
      await reader.cancel().catch(() => {});
      return signal?.aborted === true && !stop;
    }
  }
  buffered += decoder.decode();
  if (buffered !== '') handleLine(buffered);
  dispatch();
  return false;
}

/** JSON.parse for a stream event, as a bad_response ProviderError on failure. */
export function parseEventJson(data, { provider, label }) {
  try {
    return JSON.parse(data);
  } catch (cause) {
    throw new ProviderError(`${label} sent an unreadable response stream`, { code: C.BAD_RESPONSE, provider, cause });
  }
}

/** Maps the provider interface's `format` to an OpenAI-style response_format, or undefined. */
export function chatResponseFormat(format) {
  if (format === 'json') return { type: 'json_object' };
  if (format && typeof format === 'object') return { type: 'json_schema', json_schema: { name: 'response', schema: format } };
  return undefined;
}

/**
 * Parses one OpenAI-style chat completions stream event (OpenAI and
 * OpenRouter share the format). Returns true on the [DONE] sentinel.
 */
export function parseChatCompletionEvent({ data }, acc, ctx) {
  if (data.trim() === '[DONE]') return true;
  const chunk = parseEventJson(data, ctx);
  if (chunk?.error) throw streamError({ ...ctx, error: chunk.error });
  const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : undefined;
  const token = choice?.delta?.content;
  if (typeof token === 'string' && token !== '') acc.emit(token);
  const toolDeltas = choice?.delta?.tool_calls;
  if (Array.isArray(toolDeltas)) {
    for (const d of toolDeltas) {
      acc.toolCalls.add(d?.index, { id: d?.id, name: d?.function?.name, argumentsText: d?.function?.arguments });
    }
  }
  if (choice?.finish_reason) acc.doneReason = choice.finish_reason;
  if (chunk?.usage) {
    if (Number.isFinite(chunk.usage.completion_tokens)) acc.tokenCount = chunk.usage.completion_tokens;
    if (Number.isFinite(chunk.usage.prompt_tokens)) acc.promptTokenCount = chunk.usage.prompt_tokens;
  }
  return false;
}

/**
 * Builds a remote provider implementing the interface in ../provider.js.
 *
 * @param {object} spec
 * @param {string} spec.id           PROVIDER_IDS value; also the key store provider name
 * @param {string} spec.label        human name for messages, e.g. 'OpenRouter'
 * @param {(req: {config: object, key: string, messages: object[], format?: unknown, maxTokens?: number, temperature?: number, tools: object[]}) => {url: string, headers: object, body: object}} spec.buildRequest
 *   tools: the normalised definitions ([] when none; then the request must be as without tools)
 * @param {(event: {event: string, data: string}, acc: object, ctx: object) => boolean|void} spec.parseEvent  returns true at end of stream
 * @param {(req: {config: object, keyStore: object, fetch: typeof fetch, signal?: AbortSignal}) => Promise<{supported: boolean, reason: string|null}>} [spec.supportsTools]
 *   the client's tool-support check for a selected model (default: supported)
 * @param {object} deps
 * @param {{getKey: (provider: string) => string|null}} deps.keyStore  the GUARD-002 key store
 * @param {() => {model: string}} [deps.getConfig]  read on every call (e.g. the provider settings store)
 * @param {{model: string}} [deps.config]            a fixed config instead
 * @param {typeof fetch} [deps.fetch]
 */
export function createRemoteStreamingClient(spec, { keyStore, getConfig, config, fetch: fetchImpl = globalThis.fetch } = {}) {
  const { id, label, buildRequest, parseEvent, supportsTools: checkTools } = spec;
  if (!keyStore || typeof keyStore.getKey !== 'function') throw new TypeError(`The ${label} client needs the API key store`);
  if (typeof fetchImpl !== 'function') throw new TypeError(`The ${label} client needs fetch`);
  if (getConfig !== undefined && typeof getConfig !== 'function') throw new TypeError('getConfig must be a function');
  const readConfig = () => {
    const c = (getConfig ? getConfig() : config) ?? {};
    return { ...c, model: typeof c.model === 'string' ? c.model.trim() : '' };
  };

  return {
    describe() {
      return { provider: id, model: readConfig().model, badge: PROVIDER_BADGES[id], remote: true };
    },

    /** Whether the selected model takes tool definitions (TOOLS-006). Never throws. */
    async supportsTools({ signal } = {}) {
      const cfg = readConfig();
      if (!cfg.model) return toolSupport(false, `No ${label} model is selected. Choose one in Settings → LLM Provider.`);
      if (typeof checkTools !== 'function') return toolSupport(true);
      try {
        return await checkTools({ config: cfg, keyStore, fetch: fetchImpl, signal });
      } catch (err) {
        let secret = null;
        try {
          secret = keyStore.getKey(id);
        } catch {
          // nothing to scrub with
        }
        return toolSupport(false, scrub(err?.message ?? String(err), secret));
      }
    },

    /**
     * Always streams over HTTP; with stream: false the whole answer is yielded once at the end.
     * @param {{messages: object[], stream?: boolean, signal?: AbortSignal, format?: 'text'|'json'|object, maxTokens?: number, temperature?: number, tools?: object[]}} request
     */
    generate({ messages, stream = true, signal, format, maxTokens, temperature, tools } = {}) {
      return createGenerationStream(async (push) => {
        const cfg = readConfig();
        const base = { provider: id, model: cfg.model };
        const toolDefs = normalizeTools(tools);
        const acc = {
          text: '',
          chunks: 0,
          toolCalls: createToolCallAccumulator(),
          emit(token) {
            acc.text += token;
            acc.chunks += 1;
            if (stream !== false) push(token);
          },
        };
        const cancelled = () => ({ ...base, text: acc.text, cancelled: true, tokenCount: acc.chunks });

        if (signal?.aborted) return cancelled();
        if (!cfg.model) {
          throw new ProviderError(`No ${label} model is selected. Choose one in Settings → LLM Provider.`, { code: C.NO_MODEL, provider: id });
        }
        const key = keyStore.getKey(id);
        if (typeof key !== 'string' || key === '') {
          throw new ProviderError(`No ${label} API key is set. Add one in Settings → LLM Provider.`, { code: C.NO_API_KEY, provider: id });
        }
        const ctx = { provider: id, label, secret: key };
        const req = buildRequest({ config: cfg, key, messages, format, maxTokens, temperature, tools: toolDefs });

        let response;
        try {
          response = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal });
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) return cancelled();
          throw networkError(err, ctx);
        }
        if (!response.ok) throw await httpError(response, ctx);
        if (!response.body) throw new ProviderError(`${label} sent an empty response`, { code: C.BAD_RESPONSE, provider: id });

        try {
          const aborted = await readSse(response.body, signal, (event) => parseEvent(event, acc, ctx));
          if (aborted) return cancelled();
        } catch (err) {
          if (signal?.aborted || isAbortError(err)) return cancelled();
          if (err instanceof ProviderError) throw err;
          throw networkError(err, ctx);
        }

        if (stream === false && acc.text !== '') push(acc.text);
        return {
          ...base,
          text: acc.text,
          cancelled: false,
          tokenCount: Number.isFinite(acc.tokenCount) ? acc.tokenCount : acc.chunks,
          ...(Number.isFinite(acc.promptTokenCount) ? { promptTokenCount: acc.promptTokenCount } : {}),
          ...(acc.doneReason ? { doneReason: acc.doneReason } : {}),
          ...(toolDefs.length > 0 ? { toolCalls: acc.toolCalls.list() } : {}),
        };
      });
    },
  };
}
