// The Anthropic Direct API client (epic 11 GUARD-003, FR-069): a thin
// plain-HTTP client for the Messages API, streamed as SSE, with the model from
// settings (getDirectConfig) and the key from the key store at call time.
// System messages are joined into the top-level `system` field. INTERNAL:
// construct only via ./internal.js from the guarded send path.
//
// Tool calls (TOOLS-006): tools are sent as { name, description,
// input_schema }; streamed tool_use blocks (input_json_delta fragments) come
// back as result.toolCalls. An assistant turn with tool calls is sent as
// text + tool_use blocks, and consecutive tool results as tool_result blocks
// in one user turn.
import { PROVIDER_IDS } from '../provider.js';
import { createRemoteStreamingClient, parseEventJson, streamError } from './remoteClientCore.js';
import { contentText, hasToolCalls, isToolResult, parseToolArguments } from '../tools.js';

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
    case 'content_block_start':
      if (e.content_block?.type === 'tool_use') {
        acc.toolCalls.add(e.index, { id: e.content_block.id, name: e.content_block.name, args: e.content_block.input });
      }
      return false;
    case 'content_block_delta':
      if (e.delta?.type === 'text_delta' && typeof e.delta.text === 'string' && e.delta.text !== '') acc.emit(e.delta.text);
      else if (e.delta?.type === 'input_json_delta' && acc.toolCalls.has(e.index)) {
        acc.toolCalls.add(e.index, { argumentsText: e.delta.partial_json });
      }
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
      return false; // ping, content_block_stop, and future event types
  }
}

/** Provider-neutral messages (without system) in the Messages API shape. Plain messages keep { role, content }. */
export function toAnthropicMessages(messages) {
  const out = [];
  for (const m of messages) {
    if (hasToolCalls(m)) {
      const text = contentText(m.content);
      out.push({
        role: 'assistant',
        content: [
          ...(text !== '' ? [{ type: 'text', text }] : []),
          ...m.toolCalls.map((c) => {
            const input = parseToolArguments(c.arguments);
            return { type: 'tool_use', id: c.id, name: c.name, input: typeof input === 'object' ? input : {} };
          }),
        ],
      });
    } else if (isToolResult(m)) {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: contentText(m.content) };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((b) => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

/**
 * @param {object} deps  see createRemoteStreamingClient; getConfig → { model }
 */
export function createAnthropicClient(deps) {
  return createRemoteStreamingClient(
    {
      id: PROVIDER_IDS.ANTHROPIC,
      label: 'Anthropic',
      buildRequest({ config, key, messages = [], format, maxTokens, temperature, tools = [] }) {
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
            messages: toAnthropicMessages(messages.filter((m) => m.role !== 'system')),
            ...(tools.length > 0 ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}),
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
