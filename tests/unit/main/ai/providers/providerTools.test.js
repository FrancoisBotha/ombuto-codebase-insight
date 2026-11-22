// TOOLS-006 (epic 36 §3.5 / §8, FR-203): the shared tool-call helpers in
// src/main/ai/providers/tools.js, and the local CLI providers reporting that
// they don't take tool definitions (their users get the MCP server instead).
import { describe, it, expect } from 'vitest';
import {
  CLI_TOOLS_REASON,
  normalizeTools,
  parseToolArguments,
  toOpenAIChatMessages,
  toOpenAITools,
} from '../../../../../src/main/ai/providers/tools.js';
import { createCliProvider } from '../../../../../src/main/ai/providers/cli/cliProvider.js';
import { PROVIDER_IDS } from '../../../../../src/main/ai/providers/provider.js';
import { listTools } from '../../../../../src/main/ai/tools/registry.js';

export const TOOLS = [
  {
    name: 'get_hotspots',
    description: 'The riskiest files.',
    parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false },
  },
];

describe('normalizeTools', () => {
  it('accepts { name, description, parameters } and the registry shape { inputSchema }', () => {
    expect(normalizeTools(TOOLS)).toEqual(TOOLS);
    const fromRegistry = normalizeTools(listTools(['metrics']));
    expect(fromRegistry.length).toBeGreaterThan(0);
    for (const t of fromRegistry) {
      expect(Object.keys(t).sort()).toEqual(['description', 'name', 'parameters']);
      expect(t.parameters.type).toBe('object');
    }
  });

  it('is empty for no tools, and rejects a tool without a name', () => {
    expect(normalizeTools(undefined)).toEqual([]);
    expect(normalizeTools([])).toEqual([]);
    expect(() => normalizeTools([{ description: 'x' }])).toThrow(TypeError);
  });
});

describe('parseToolArguments', () => {
  it('parses a JSON object string, keeps an object, treats empty as {}', () => {
    expect(parseToolArguments('{"limit":5}')).toEqual({ limit: 5 });
    expect(parseToolArguments({ limit: 5 })).toEqual({ limit: 5 });
    expect(parseToolArguments('')).toEqual({});
    expect(parseToolArguments(undefined)).toEqual({});
  });

  it('keeps unparseable text as the raw string so argument validation can report it', () => {
    expect(parseToolArguments('{"limit": 5')).toBe('{"limit": 5');
  });
});

describe('OpenAI-shape mapping (OpenRouter and the OpenAI direct API)', () => {
  it('maps tools to function definitions', () => {
    expect(toOpenAITools(TOOLS)).toEqual([
      { type: 'function', function: { name: 'get_hotspots', description: 'The riskiest files.', parameters: TOOLS[0].parameters } },
    ]);
  });

  it('maps assistant tool calls and tool results, and leaves plain messages untouched', () => {
    const plain = { role: 'user', content: 'Which files are riskiest?' };
    const out = toOpenAIChatMessages([
      plain,
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_hotspots', arguments: { limit: 3 } }] },
      { role: 'tool', toolCallId: 'call_1', name: 'get_hotspots', content: '{"rows":[]}' },
    ]);
    expect(out[0]).toBe(plain);
    expect(out[1]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_hotspots', arguments: '{"limit":3}' } }],
    });
    expect(out[2]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"rows":[]}' });
  });
});

describe('local CLI providers (AC5)', () => {
  it.each([PROVIDER_IDS.CLI_CLAUDE, PROVIDER_IDS.CLI_CODEX, PROVIDER_IDS.CLI_GEMINI])('%s reports tools unsupported, pointing to the MCP server', async (id) => {
    const provider = createCliProvider({ id, getConfig: () => ({}), spawn: () => { throw new Error('must not spawn'); }, findCli: () => null });
    expect(CLI_TOOLS_REASON).toBe('Use the Insight MCP server with this CLI instead');
    expect(await provider.supportsTools()).toEqual({ supported: false, reason: CLI_TOOLS_REASON });
  });
});
