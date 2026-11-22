// The OpenAI Direct API client (epic 11 GUARD-003, FR-069): a thin plain-HTTP
// client for Chat Completions, streamed as SSE, with the model from settings
// (getDirectConfig) and the key from the key store at call time. INTERNAL:
// construct only via ./internal.js from the guarded send path. Tool calls
// (TOOLS-006) use the native function tools, tool_calls and role 'tool'.
import { PROVIDER_IDS } from '../provider.js';
import { chatResponseFormat, createRemoteStreamingClient, parseChatCompletionEvent } from './remoteClientCore.js';
import { toOpenAIChatMessages, toOpenAITools } from '../tools.js';

export const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';

/**
 * @param {object} deps  see createRemoteStreamingClient; getConfig → { model }
 */
export function createOpenAIClient(deps) {
  return createRemoteStreamingClient(
    {
      id: PROVIDER_IDS.OPENAI,
      label: 'OpenAI',
      buildRequest({ config, key, messages, format, maxTokens, temperature, tools = [] }) {
        const responseFormat = chatResponseFormat(format);
        return {
          url: OPENAI_CHAT_URL,
          headers: {
            authorization: `Bearer ${key}`,
            'content-type': 'application/json',
            accept: 'text/event-stream',
          },
          body: {
            model: config.model,
            messages: toOpenAIChatMessages(messages),
            ...(tools.length > 0 ? { tools: toOpenAITools(tools) } : {}),
            stream: true,
            stream_options: { include_usage: true },
            ...(Number.isFinite(maxTokens) ? { max_completion_tokens: maxTokens } : {}),
            ...(Number.isFinite(temperature) ? { temperature } : {}),
            ...(responseFormat ? { response_format: responseFormat } : {}),
          },
        };
      },
      parseEvent: parseChatCompletionEvent,
    },
    deps,
  );
}
