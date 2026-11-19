// The OpenRouter client (epic 11 GUARD-003, FR-068): a thin plain-HTTP client
// for OpenRouter's OpenAI-compatible chat completions endpoint, streamed as
// SSE. The model, routing preferences and allowed providers come from
// settings (getOpenRouterConfig) on every call; the key comes from the key
// store at call time. INTERNAL: construct only via ./internal.js from the
// guarded send path.
import { PROVIDER_IDS } from '../provider.js';
import { chatResponseFormat, createRemoteStreamingClient, parseChatCompletionEvent } from './remoteClientCore.js';

export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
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
      buildRequest({ config, key, messages, format, maxTokens, temperature }) {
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
            messages,
            stream: true,
            ...(Number.isFinite(maxTokens) ? { max_tokens: maxTokens } : {}),
            ...(Number.isFinite(temperature) ? { temperature } : {}),
            ...(responseFormat ? { response_format: responseFormat } : {}),
            ...(provider ? { provider } : {}),
          },
        };
      },
      parseEvent: parseChatCompletionEvent,
    },
    deps,
  );
}
