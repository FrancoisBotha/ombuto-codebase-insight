// The OpenRouter client (epic 11 GUARD-003, FR-068): a thin plain-HTTP client
// for OpenRouter's OpenAI-compatible chat completions endpoint, streamed as
// SSE. The model, routing preferences and allowed providers come from
// settings (getOpenRouterConfig) on every call; the key comes from the key
// store at call time. INTERNAL: construct only via ./internal.js from the
// guarded send path.
//
// Tool calls (TOOLS-006) use the OpenAI-compatible function tools.
// supportsTools() looks the model up in OpenRouter's model list: it must list
// 'tools' in its supported_parameters.
import { PROVIDER_IDS, ProviderError } from '../provider.js';
import { chatResponseFormat, codeForStatus, createRemoteStreamingClient, parseChatCompletionEvent, REMOTE_ERROR_CODES, scrub } from './remoteClientCore.js';
import { toOpenAIChatMessages, toOpenAITools, toolSupport } from '../tools.js';

export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
/** The model list for the model picker (GUARD-005). It carries no code or question, only the key. */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const OPENROUTER_MODELS_TIMEOUT_MS = 15_000;
const APP_TITLE = 'Ombuto Codebase Insight';

/** OpenRouter's provider preferences object from settings, or undefined when nothing is set. */
export function openRouterProviderPreferences({ routing, allowedProviders } = {}) {
  const prefs = {};
  if (routing && typeof routing === 'object') {
    if (typeof routing.sort === 'string' && routing.sort !== '') prefs.sort = routing.sort;
    if (typeof routing.allowFallbacks === 'boolean') prefs.allow_fallbacks = routing.allowFallbacks;
    if (routing.dataCollection === 'allow' || routing.dataCollection === 'deny') prefs.data_collection = routing.dataCollection;
  }
  if (Array.isArray(allowedProviders) && allowedProviders.length > 0) prefs.only = [...allowedProviders];
  return Object.keys(prefs).length > 0 ? prefs : undefined;
}

/**
 * @param {object} deps  see createRemoteStreamingClient; getConfig → { model, routing, allowedProviders }
 */
export function createOpenRouterClient(deps) {
  return createRemoteStreamingClient(
    {
      id: PROVIDER_IDS.OPENROUTER,
      label: 'OpenRouter',
      buildRequest({ config, key, messages, format, maxTokens, temperature, tools = [] }) {
        const responseFormat = chatResponseFormat(format);
        const provider = openRouterProviderPreferences(config);
        return {
          url: OPENROUTER_CHAT_URL,
          headers: {
            authorization: `Bearer ${key}`,
            'content-type': 'application/json',
            accept: 'text/event-stream',
            'x-title': APP_TITLE,
          },
          body: {
            model: config.model,
            messages: toOpenAIChatMessages(messages),
            ...(tools.length > 0 ? { tools: toOpenAITools(tools) } : {}),
            stream: true,
            ...(Number.isFinite(maxTokens) ? { max_tokens: maxTokens } : {}),
            ...(Number.isFinite(temperature) ? { temperature } : {}),
            ...(responseFormat ? { response_format: responseFormat } : {}),
            ...(provider ? { provider } : {}),
          },
        };
      },
      parseEvent: parseChatCompletionEvent,
      async supportsTools({ config, keyStore, fetch, signal }) {
        const { data: models } = await fetchOpenRouterModelData({ keyStore, fetch, signal });
        const model = models.find((m) => m && typeof m.id === 'string' && m.id.trim() === config.model);
        if (!model) return toolSupport(false, `OpenRouter doesn't list the model "${config.model}", so tool support can't be checked.`);
        const params = Array.isArray(model.supported_parameters) ? model.supported_parameters : [];
        if (!params.includes('tools')) {
          return toolSupport(false, `The OpenRouter model "${config.model}" doesn't support tool calls. Choose a model with tool support.`);
        }
        return toolSupport(true);
      },
    },
    deps,
  );
}

/** A per-token USD price string as USD per million tokens, or null. */
function perMillion(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : null;
}

/** Every string in `value` scrubbed of `secret` (the response is server text). */
function scrubDeep(value, secret) {
  if (typeof value === 'string') return scrub(value, secret);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, secret));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubDeep(v, secret)]));
  return value;
}

/**
 * Lists OpenRouter's models for the model picker (GUARD-005, FR-068), using
 * the stored key when there is one. Rows: { id, name, description,
 * contextLength, pricing: { promptPerMillion, completionPerMillion } }. Throws
 * a ProviderError (key scrubbed) on failure. INTERNAL: reached only through
 * the guarded send path module.
 *
 * @param {object} deps
 * @param {{getKey: (provider: string) => string|null}} deps.keyStore
 * @param {typeof fetch} [deps.fetch]
 * @param {AbortSignal} [deps.signal]
 * @param {number} [deps.timeoutMs]
 */
export async function listOpenRouterModels(deps = {}) {
  const { data, secret } = await fetchOpenRouterModelData(deps);
  const models = data
    .filter((m) => m && typeof m.id === 'string' && m.id.trim() !== '')
    .map((m) => ({
      id: m.id.trim(),
      name: typeof m.name === 'string' && m.name.trim() !== '' ? m.name.trim() : m.id.trim(),
      description: typeof m.description === 'string' ? m.description : '',
      contextLength: Number.isFinite(m.context_length) ? m.context_length : null,
      pricing: { promptPerMillion: perMillion(m.pricing?.prompt), completionPerMillion: perMillion(m.pricing?.completion) },
    }));
  return scrubDeep(models, secret);
}

/** OpenRouter's raw model list (body.data) and the key it was fetched with. Throws a ProviderError with the key scrubbed. */
async function fetchOpenRouterModelData({ keyStore, fetch: fetchImpl = globalThis.fetch, signal, timeoutMs = OPENROUTER_MODELS_TIMEOUT_MS } = {}) {
  if (!keyStore || typeof keyStore.getKey !== 'function') throw new TypeError('listOpenRouterModels needs the API key store');
  if (typeof fetchImpl !== 'function') throw new TypeError('listOpenRouterModels needs fetch');
  const provider = PROVIDER_IDS.OPENROUTER;
  const key = keyStore.getKey(provider);
  const secret = typeof key === 'string' && key !== '' ? key : null;
  const headers = { accept: 'application/json', 'x-title': APP_TITLE, ...(secret ? { authorization: `Bearer ${secret}` } : {}) };
  const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];

  let response;
  try {
    response = await fetchImpl(OPENROUTER_MODELS_URL, { method: 'GET', headers, signal: AbortSignal.any(signals) });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new ProviderError(timedOut ? 'OpenRouter did not answer in time.' : "Couldn't reach OpenRouter. Check the network connection.", {
      code: timedOut ? REMOTE_ERROR_CODES.TIMEOUT : REMOTE_ERROR_CODES.NETWORK,
      provider,
    });
  }
  let body = null;
  let text = '';
  try {
    text = await response.text();
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = String(body?.error?.message ?? body?.message ?? text ?? '').trim().slice(0, 300);
    throw new ProviderError(scrub(`OpenRouter's model list failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`, secret), {
      code: codeForStatus(response.status),
      provider,
      status: response.status,
    });
  }
  if (!body || !Array.isArray(body.data)) {
    throw new ProviderError('OpenRouter sent an unreadable model list.', { code: REMOTE_ERROR_CODES.BAD_RESPONSE, provider });
  }
  return { data: body.data, secret };
}
