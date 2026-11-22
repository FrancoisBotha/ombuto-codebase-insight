// TOOLS-006 (FR-203): native tool calls for OpenRouter and the direct API
// (OpenAI and Anthropic shapes). Each client sends the tool definitions in
// its native shape, parses streamed tool calls into result.toolCalls, and
// sends assistant tool calls and tool results back natively. Fake HTTP via
// the stubFetch helper.
import { describe, it, expect } from 'vitest';
import {
  createAnthropicClient,
  createOpenAIClient,
  createOpenRouterClient,
  OPENROUTER_MODELS_URL,
} from '../../../../../../src/main/ai/providers/remote/internal.js';
import { stubFetch, memoryKeyStore, sse, chunked, SECRET_KEY, collect } from './stubFetch.js';

const TOOLS = [
  {
    name: 'get_hotspots',
    description: 'The riskiest files.',
    parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false },
  },
];

const HISTORY = [
  { role: 'system', content: 'Use the tools.' },
  { role: 'user', content: 'Riskiest files?' },
  { role: 'assistant', content: 'Let me check.', toolCalls: [{ id: 'call_1', name: 'get_hotspots', arguments: { limit: 3 } }] },
  { role: 'tool', toolCallId: 'call_1', name: 'get_hotspots', content: '{"rows":[{"path":"a.js"}]}' },
];

const OPENAI_TOOLS = [
  { type: 'function', function: { name: 'get_hotspots', description: 'The riskiest files.', parameters: TOOLS[0].parameters } },
];

const chatToolCallStream = () =>
  chunked(
    sse([
      { choices: [{ delta: { role: 'assistant', content: 'Checking' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'get_hotspots', arguments: '' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"lim' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'it": 3}' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_b', function: { name: 'get_overview', arguments: '{}' } }] } }] },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
      '[DONE]',
    ]),
    11,
  );

const textStream = () => [sse([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]'])];

const openAiShape = [
  ['OpenAI', createOpenAIClient, 'openai'],
  ['OpenRouter', createOpenRouterClient, 'openrouter'],
];

describe.each(openAiShape)('%s client tool calls (AC3, AC6)', (_label, create, keyName) => {
  const make = (respond) => {
    const { fetch, requests } = stubFetch(respond);
    const client = create({ keyStore: memoryKeyStore({ [keyName]: SECRET_KEY }), getConfig: () => ({ model: 'm' }), fetch });
    return { client, requests };
  };

  it('sends the tool definitions natively and parses streamed tool calls', async () => {
    const { client, requests } = make(() => ({ chunks: chatToolCallStream() }));
    const gen = client.generate({ messages: [{ role: 'user', content: 'Riskiest files?' }], tools: TOOLS });
    const tokens = await collect(gen);
    const result = await gen.result;
    expect(requests[0].body.tools).toEqual(OPENAI_TOOLS);
    expect(tokens).toEqual(['Checking']);
    expect(result.text).toBe('Checking');
    expect(result.doneReason).toBe('tool_calls');
    expect(result.toolCalls).toEqual([
      { id: 'call_a', name: 'get_hotspots', arguments: { limit: 3 } },
      { id: 'call_b', name: 'get_overview', arguments: {} },
    ]);
  });

  it('sends assistant tool calls and tool results back as tool_calls and role tool messages', async () => {
    const { client, requests } = make(() => ({ chunks: textStream() }));
    const result = await client.generate({ messages: HISTORY, tools: TOOLS }).result;
    expect(requests[0].body.messages).toEqual([
      { role: 'system', content: 'Use the tools.' },
      { role: 'user', content: 'Riskiest files?' },
      {
        role: 'assistant',
        content: 'Let me check.',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_hotspots', arguments: '{"limit":3}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '{"rows":[{"path":"a.js"}]}' },
    ]);
    expect(result.text).toBe('ok');
    expect(result.toolCalls).toEqual([]);
  });

  it('without tools, sends no tools field and returns no toolCalls', async () => {
    const { client, requests } = make(() => ({ chunks: textStream() }));
    const result = await client.generate({ messages: [{ role: 'user', content: 'q' }] }).result;
    expect(requests[0].body).not.toHaveProperty('tools');
    expect(result).not.toHaveProperty('toolCalls');
  });
});

describe('OpenAI supportsTools (AC1, AC3)', () => {
  it('is supported for a configured model and unsupported without one', async () => {
    const keyStore = memoryKeyStore({ openai: SECRET_KEY });
    const { fetch } = stubFetch(() => ({}));
    expect(await createOpenAIClient({ keyStore, fetch, getConfig: () => ({ model: 'gpt-x' }) }).supportsTools()).toEqual({ supported: true, reason: null });
    const none = await createOpenAIClient({ keyStore, fetch, getConfig: () => ({ model: '' }) }).supportsTools();
    expect(none.supported).toBe(false);
    expect(none.reason).toMatch(/No OpenAI model is selected/);
  });
});

describe('OpenRouter supportsTools (AC1, AC3)', () => {
  const models = {
    data: [
      { id: 'vendor/tooly', name: 'Tooly', supported_parameters: ['tools', 'tool_choice', 'temperature'] },
      { id: 'vendor/plain', name: 'Plain', supported_parameters: ['temperature'] },
    ],
  };
  const make = (model) => {
    const { fetch, requests } = stubFetch(() => ({ body: JSON.stringify(models), headers: { 'content-type': 'application/json' } }));
    const client = createOpenRouterClient({ keyStore: memoryKeyStore({ openrouter: SECRET_KEY }), getConfig: () => ({ model }), fetch });
    return { client, requests };
  };

  it("is supported when the model's supported parameters include tools", async () => {
    const { client, requests } = make('vendor/tooly');
    expect(await client.supportsTools()).toEqual({ supported: true, reason: null });
    expect(requests[0].url).toBe(OPENROUTER_MODELS_URL);
    expect(requests[0].method).toBe('GET');
  });

  it("is unsupported, with the reason, when the model doesn't list tools or isn't listed", async () => {
    const plain = await make('vendor/plain').client.supportsTools();
    expect(plain.supported).toBe(false);
    expect(plain.reason).toContain('vendor/plain');
    expect((await make('vendor/missing').client.supportsTools()).supported).toBe(false);
  });

  it('never puts the key in the reason when the model list fails', async () => {
    const { fetch } = stubFetch(() => ({ status: 500, body: JSON.stringify({ error: { message: `bad key ${SECRET_KEY}` } }) }));
    const client = createOpenRouterClient({ keyStore: memoryKeyStore({ openrouter: SECRET_KEY }), getConfig: () => ({ model: 'x' }), fetch });
    const r = await client.supportsTools();
    expect(r.supported).toBe(false);
    expect(r.reason).not.toContain(SECRET_KEY);
  });
});

describe('Anthropic client tool calls (AC3, AC6)', () => {
  const make = (respond) => {
    const { fetch, requests } = stubFetch(respond);
    const client = createAnthropicClient({ keyStore: memoryKeyStore({ anthropic: SECRET_KEY }), getConfig: () => ({ model: 'claude-m' }), fetch });
    return { client, requests };
  };
  const textOnly = () => ({
    chunks: [
      sse([
        { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } } },
        { event: 'message_stop', data: { type: 'message_stop' } },
      ]),
    ],
  });

  it('sends the tool definitions as input_schema tools and parses tool_use blocks', async () => {
    const { client, requests } = make(() => ({
      chunks: chunked(
        sse([
          { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 10 } } } },
          { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
          { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking' } } },
          { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
          {
            event: 'content_block_start',
            data: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_hotspots', input: {} } },
          },
          { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"limit"' } } },
          { event: 'content_block_delta', data: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: ': 3}' } } },
          { event: 'content_block_stop', data: { type: 'content_block_stop', index: 1 } },
          {
            event: 'content_block_start',
            data: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_2', name: 'get_overview', input: {} } },
          },
          { event: 'content_block_stop', data: { type: 'content_block_stop', index: 2 } },
          { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } } },
          { event: 'message_stop', data: { type: 'message_stop' } },
        ]),
        13,
      ),
    }));
    const gen = client.generate({ messages: [{ role: 'user', content: 'Riskiest files?' }], tools: TOOLS });
    const tokens = await collect(gen);
    const result = await gen.result;
    expect(requests[0].body.tools).toEqual([{ name: 'get_hotspots', description: 'The riskiest files.', input_schema: TOOLS[0].parameters }]);
    expect(tokens).toEqual(['Checking']);
    expect(result.text).toBe('Checking');
    expect(result.doneReason).toBe('tool_use');
    expect(result.toolCalls).toEqual([
      { id: 'toolu_1', name: 'get_hotspots', arguments: { limit: 3 } },
      { id: 'toolu_2', name: 'get_overview', arguments: {} },
    ]);
  });

  it('sends assistant tool calls as tool_use blocks and tool results as tool_result blocks in a user turn', async () => {
    const { client, requests } = make(textOnly);
    const result = await client.generate({
      tools: TOOLS,
      messages: [
        ...HISTORY.slice(0, 2),
        {
          role: 'assistant',
          content: 'Let me check.',
          toolCalls: [
            { id: 'toolu_1', name: 'get_hotspots', arguments: { limit: 3 } },
            { id: 'toolu_2', name: 'get_overview', arguments: {} },
          ],
        },
        { role: 'tool', toolCallId: 'toolu_1', name: 'get_hotspots', content: '{"rows":[{"path":"a.js"}]}' },
        { role: 'tool', toolCallId: 'toolu_2', name: 'get_overview', content: '{"rows":[]}' },
      ],
    }).result;
    expect(requests[0].body.system).toBe('Use the tools.');
    expect(requests[0].body.messages).toEqual([
      { role: 'user', content: 'Riskiest files?' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me check.' },
          { type: 'tool_use', id: 'toolu_1', name: 'get_hotspots', input: { limit: 3 } },
          { type: 'tool_use', id: 'toolu_2', name: 'get_overview', input: {} },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"rows":[{"path":"a.js"}]}' },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"rows":[]}' },
        ],
      },
    ]);
    expect(result.toolCalls).toEqual([]);
  });

  it('without tools, sends no tools field and returns no toolCalls; supportsTools is supported', async () => {
    const { client, requests } = make(textOnly);
    const result = await client.generate({ messages: [{ role: 'user', content: 'q' }] }).result;
    expect(requests[0].body).not.toHaveProperty('tools');
    expect(result).not.toHaveProperty('toolCalls');
    expect(await client.supportsTools()).toEqual({ supported: true, reason: null });
  });
});
