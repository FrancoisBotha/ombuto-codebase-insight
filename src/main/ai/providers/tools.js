// Tool-call support shared by the providers (epic 36 TOOLS-006, FR-203).
//
// The provider interface (./provider.js) gains:
//
//   supportsTools() → Promise<{ supported: boolean, reason: string|null }>
//     whether the active provider and model accept tool definitions; reason
//     says why not (null when supported). Never throws.
//
//   generate({ ..., tools })
//     tools     [{ name, description, parameters }] (JSON schema parameters);
//               the registry shape { name, description, inputSchema } is
//               accepted too. Each provider sends them in its native shape.
//     → result.toolCalls: [{ id, name, arguments }] whenever tools were given
//       ([] when the model called none). Streamed text is unchanged: only
//       text is yielded, never tool-call fragments. Without tools the
//       request and result are exactly as before (no toolCalls field).
//
// Tool-call turns in `messages` (provider-neutral; each provider maps them):
//   { role: 'assistant', content, toolCalls: [{ id, name, arguments }] }
//   { role: 'tool', toolCallId, name, content }   content: the result text
//
// `arguments` is an object. Arguments the model sent as unparseable JSON are
// kept as the raw string, so the caller's argument check can report them.

/** The reason every local CLI provider gives (they use the MCP server instead). */
export const CLI_TOOLS_REASON = 'Use the Insight MCP server with this CLI instead';

/** A supportsTools() answer. */
export const toolSupport = (supported, reason = null) => ({ supported: supported === true, reason: supported === true ? null : String(reason ?? '') });

const EMPTY_SCHEMA = Object.freeze({ type: 'object', properties: {} });

/**
 * Tool definitions as [{ name, description, parameters }]; [] for none.
 * @param {Array<{name: string, description?: string, parameters?: object, inputSchema?: object}>|undefined|null} tools
 */
export function normalizeTools(tools) {
  if (tools === undefined || tools === null) return [];
  if (!Array.isArray(tools)) throw new TypeError('tools must be an array of tool definitions');
  return tools.map((t) => {
    if (!t || typeof t.name !== 'string' || t.name === '') throw new TypeError('every tool definition needs a name');
    const parameters = t.parameters ?? t.inputSchema ?? EMPTY_SCHEMA;
    return { name: t.name, description: typeof t.description === 'string' ? t.description : '', parameters: structuredClone(parameters) };
  });
}

/** A tool call's arguments as an object: JSON text is parsed; unparseable text stays the raw string. */
export function parseToolArguments(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw === 'object') return raw;
  const text = String(raw);
  if (text.trim() === '') return {};
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : text;
  } catch {
    return text;
  }
}

/** Arguments as JSON text, for the wire shapes that carry a string. */
export const argumentsJson = (args) => (typeof args === 'string' ? args : JSON.stringify(args ?? {}));

/** True for an assistant message that carries tool calls. */
export const hasToolCalls = (m) => m?.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0;

/** True for a tool-result message. */
export const isToolResult = (m) => m?.role === 'tool';

/** The text of a message's content (tool results may be given as objects). */
export const contentText = (content) => (typeof content === 'string' ? content : content === undefined || content === null ? '' : JSON.stringify(content));

/** OpenAI-style function tool definitions (OpenAI, OpenRouter, Ollama). */
export const toOpenAITools = (tools) =>
  normalizeTools(tools).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

/**
 * Messages in the OpenAI chat-completions shape (OpenAI and OpenRouter).
 * Plain messages are passed through untouched.
 */
export function toOpenAIChatMessages(messages) {
  if (!Array.isArray(messages)) return messages;
  return messages.map((m) => {
    if (hasToolCalls(m)) {
      const text = contentText(m.content);
      return {
        role: 'assistant',
        content: text === '' ? null : text,
        tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: argumentsJson(c.arguments) } })),
      };
    }
    if (isToolResult(m)) return { role: 'tool', tool_call_id: m.toolCallId, content: contentText(m.content) };
    return m;
  });
}

/**
 * Accumulates streamed tool calls by index (OpenAI deltas, Anthropic
 * content blocks): each fragment may carry the id, the name and a piece of
 * the arguments JSON.
 */
export function createToolCallAccumulator() {
  const byIndex = new Map();
  return {
    add(index, { id, name, argumentsText, args } = {}) {
      const key = Number.isInteger(index) ? index : byIndex.size;
      const call = byIndex.get(key) ?? { id: '', name: '', text: '', args: undefined };
      if (typeof id === 'string' && id !== '') call.id = id;
      if (typeof name === 'string' && name !== '') call.name = name;
      if (typeof argumentsText === 'string') call.text += argumentsText;
      if (args !== undefined) call.args = args;
      byIndex.set(key, call);
    },
    has: (index) => byIndex.has(index),
    get size() {
      return byIndex.size;
    },
    /** The finished calls in index order. `fallbackId(i)` names calls the server sent without an id. */
    list(fallbackId = (i) => `call_${i}`) {
      return [...byIndex.entries()]
        .sort(([a], [b]) => a - b)
        .filter(([, c]) => c.name !== '')
        .map(([, c], i) => ({
          id: c.id || fallbackId(i),
          name: c.name,
          arguments: c.text.trim() !== '' ? parseToolArguments(c.text) : parseToolArguments(c.args),
        }));
    },
  };
}
