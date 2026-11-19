// The Anthropic Direct API client (epic 11 GUARD-003, FR-069): a thin
// plain-HTTP client for the Messages API, streamed as SSE, with the model from
// settings (getDirectConfig) and the key from the key store at call time.
// System messages are joined into the top-level `system` field. INTERNAL:
// construct only via ./internal.js from the guarded send path.
import { PROVIDER_IDS } from '../provider.js';
import { createRemoteStreamingClient, parseEventJson, streamError } from './remoteClientCore.js';

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
/** The Messages API requires max_tokens; used when the caller gives none. */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;

function parseAnthropicEvent({ data }, acc, ctx) {
  const e = parseEventJson(data, ctx);
  switch (e?.type) {
    case 'message_start': {
      const usage = e.message?.usage;
      if (Number.isFinite(usage?.input_tokens)) acc.promptTokenCount = usage.input_tokens;
      return false;
    }
    case 'content_block_delta':
      if (e.delta?.type === 'text_delta' && typeof e.delta.text === 'string' && e.delta.text !== '') acc.emit(e.delta.text);
      return false;
    case 'message_delta':
      if (e.delta?.stop_reason) acc.doneReason = e.delta.stop_reason;
      if (Number.isFinite(e.usage?.output_tokens)) acc.tokenCount = e.usage.output_tokens;
      return false;
    case 'message_stop':
      return true;
    case 'error':
      throw streamError({ ...ctx, error: e.error });
    default:
      return false; // ping, content_block_start/stop, and future event types
  }
}

/**
 * @param {object} deps  see createRemoteStreamingClient; getConfig → { model }
 */
export function createAnthropicClient(deps) {
  return createRemoteStreamingClient(
    {
      id: PROVIDER_IDS.ANTHROPIC,
      label: 'Anthropic',
      buildRequest({ config, key, messages = [], format, maxTokens, temperature }) {
        const system = messages
          .filter((m) => m.role === 'system')
          .map((m) => m.content)
          .join('\n\n');
        return {
          url: ANTHROPIC_MESSAGES_URL,
          headers: {
            'x-api-key': key,
            'anthropic-version': ANTHROPIC_VERSION,
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: {
            model: config.model,
            ...(system ? { system } : {}),
            messages: messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content })),
            max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : DEFAULT_ANTHROPIC_MAX_TOKENS,
            ...(Number.isFinite(temperature) ? { temperature } : {}),
            ...(format && typeof format === 'object' ? { output_config: { format: { type: 'json_schema', schema: format } } } : {}),
            stream: true,
          },
        };
      },
      parseEvent: parseAnthropicEvent,
    },
    deps,
  );
}
