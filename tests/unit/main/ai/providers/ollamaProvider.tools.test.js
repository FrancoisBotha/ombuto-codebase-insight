// TOOLS-006 (FR-203): Ollama tool calls. Tool definitions go in /api/chat as
// `tools`, tool calls come back as result.toolCalls, tool results are sent
// back as role 'tool' messages, and supportsTools() reads the model's
// capabilities from /api/show. Uses a fake fetch with canned Ollama replies.
import { describe, it, expect } from 'vitest';
import { createOllamaProvider } from '../../../../../src/main/ai/providers/ollamaProvider.js';

const ENDPOINT = 'http://127.0.0.1:11434';
const MODEL = 'qwen2.5-coder:7b';

const TOOLS = [
  {
    name: 'get_hotspots',
    description: 'The riskiest files.',
    parameters: { type: 'object', properties: { limit: { type: 'integer' } }, additionalProperties: false },
  },
];

const ndjson = (objects) => objects.map((o) => JSON.stringify(o)).join('\n') + '\n';

/** A fake fetch: `routes[path](body)` returns { status?, json?, text? }. Records every request. */
function fakeFetch(routes) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ path, method: init.method, body });
    const route = routes[path];
    if (!route) return new Response('not found', { status: 404 });
    const r = await route(body);
    const text = r.text ?? JSON.stringify(r.json);
    return new Response(text, { status: r.status ?? 200 });
  };
  return { fetch, requests };
}

const collect = async (stream) => {
  const tokens = [];
  for await (const t of stream) tokens.push(t);
  return tokens;
};

const make = (routes, model = MODEL) => {
  const { fetch, requests } = fakeFetch(routes);
  return { provider: createOllamaProvider({ endpoint: ENDPOINT, model, fetch }), requests };
};

describe('Ollama supportsTools (AC2)', () => {
  it('is supported when /api/show lists the tools capability', async () => {
    const { provider, requests } = make({ '/api/show': () => ({ json: { capabilities: ['completion', 'tools'] } }) });
    expect(await provider.supportsTools()).toEqual({ supported: true, reason: null });
    expect(requests).toEqual([{ path: '/api/show', method: 'POST', body: { model: MODEL } }]);
  });

  it('is unsupported, with the reason, when the model lacks the tools capability', async () => {
    const { provider } = make({ '/api/show': () => ({ json: { capabilities: ['completion'] } }) });
    const r = await provider.supportsTools();
    expect(r.supported).toBe(false);
    expect(r.reason).toContain(MODEL);
    expect(r.reason).toMatch(/doesn't support tool calls/);
  });

  it('is unsupported when the server reports no capabilities, no model is selected, or Ollama is unreachable', async () => {
    expect((await make({ '/api/show': () => ({ json: { details: {} } }) }).provider.supportsTools()).supported).toBe(false);
    expect((await make({}, '').provider.supportsTools()).reason).toMatch(/No Ollama model is selected/);
    const down = createOllamaProvider({
      endpoint: ENDPOINT,
      model: MODEL,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const r = await down.supportsTools();
    expect(r.supported).toBe(false);
    expect(r.reason).toMatch(/isn't responding/);
  });
});

describe('Ollama generate with tools (AC1, AC2, AC6)', () => {
  it('sends the definitions as tools in /api/chat and parses streamed tool calls', async () => {
    const { provider, requests } = make({
      '/api/chat': () => ({
        text: ndjson([
          { message: { role: 'assistant', content: 'Checking.' }, done: false },
          {
            message: { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_hotspots', arguments: { limit: 3 } } }] },
            done: false,
          },
          { message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 9 },
        ]),
      }),
    });
    const gen = provider.generate({ messages: [{ role: 'user', content: 'Riskiest files?' }], tools: TOOLS });
    const tokens = await collect(gen);
    const result = await gen.result;

    expect(requests[0].body.tools).toEqual([
      { type: 'function', function: { name: 'get_hotspots', description: 'The riskiest files.', parameters: TOOLS[0].parameters } },
    ]);
    expect(tokens).toEqual(['Checking.']);
    expect(result.text).toBe('Checking.');
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]).toEqual({ id: expect.any(String), name: 'get_hotspots', arguments: { limit: 3 } });
    expect(result.toolCalls[0].id).not.toBe('');
  });

  it('parses tool calls from a non-streamed reply too', async () => {
    const { provider } = make({
      '/api/chat': () => ({
        json: {
          message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_x', function: { name: 'get_hotspots', arguments: {} } }] },
          done: true,
        },
      }),
    });
    const result = await provider.generate({ messages: [{ role: 'user', content: 'q' }], tools: TOOLS, stream: false }).result;
    expect(result.toolCalls).toEqual([{ id: 'call_x', name: 'get_hotspots', arguments: {} }]);
  });

  it('sends assistant tool calls and tool results back in the Ollama message shape', async () => {
    const { provider, requests } = make({
      '/api/chat': () => ({ text: ndjson([{ message: { role: 'assistant', content: 'Done.' }, done: true }]) }),
    });
    const gen = provider.generate({
      tools: TOOLS,
      messages: [
        { role: 'user', content: 'Riskiest files?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'get_hotspots', arguments: { limit: 3 } }] },
        { role: 'tool', toolCallId: 'call_1', name: 'get_hotspots', content: '{"rows":[{"path":"a.js"}]}' },
      ],
    });
    await collect(gen);
    const result = await gen.result;
    expect(requests[0].body.messages).toEqual([
      { role: 'user', content: 'Riskiest files?' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'get_hotspots', arguments: { limit: 3 } } }] },
      { role: 'tool', tool_name: 'get_hotspots', content: '{"rows":[{"path":"a.js"}]}' },
    ]);
    expect(result.text).toBe('Done.');
    expect(result.toolCalls).toEqual([]);
  });

  it('without tools, sends no tools field and returns no toolCalls', async () => {
    const { provider, requests } = make({
      '/api/chat': () => ({ text: ndjson([{ message: { role: 'assistant', content: 'Hi' }, done: true }]) }),
    });
    const result = await provider.generate({ messages: [{ role: 'user', content: 'q' }] }).result;
    expect(requests[0].body).not.toHaveProperty('tools');
    expect(result).not.toHaveProperty('toolCalls');
    expect(result.text).toBe('Hi');
  });
});
