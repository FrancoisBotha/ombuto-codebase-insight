// GUARD-003 / FR-068: the OpenRouter client calls the chat completions
// endpoint with streaming, the configured model, and the provider routing and
// allowed-providers options from settings.
import { describe, it, expect } from 'vitest';
import { createOpenRouterClient, OPENROUTER_CHAT_URL } from '../../../../../../src/main/ai/providers/remote/internal.js';
import { stubFetch, memoryKeyStore, sse, chunked, MESSAGES, SECRET_KEY, collect } from './stubFetch.js';

const make = (config, respond) => {
  const { fetch, requests } = stubFetch(respond ?? (() => ({ chunks: [sse([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]'])] })));
  const client = createOpenRouterClient({ keyStore: memoryKeyStore({ openrouter: SECRET_KEY }), getConfig: () => config, fetch });
  return { client, requests };
};

describe('OpenRouter client', () => {
  it('POSTs a streaming chat completion with the configured model and the key as a bearer token', async () => {
    const { client, requests } = make({ model: 'anthropic/claude-sonnet-test', routing: {}, allowedProviders: [] });
    await client.generate({ messages: MESSAGES, maxTokens: 512, temperature: 0.2 }).result;
    expect(OPENROUTER_CHAT_URL).toBe('https://openrouter.ai/api/v1/chat/completions');
    const [req] = requests;
    expect(req.url).toBe(OPENROUTER_CHAT_URL);
    expect(req.method).toBe('POST');
    expect(req.headers.authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.body).toMatchObject({
      model: 'anthropic/claude-sonnet-test',
      messages: MESSAGES,
      stream: true,
      max_tokens: 512,
      temperature: 0.2,
    });
  });

  it('sends routing and allowed providers from settings as the provider preferences object', async () => {
    const { client, requests } = make({
      model: 'm',
      routing: { sort: 'throughput', allowFallbacks: false, dataCollection: 'deny' },
      allowedProviders: ['anthropic', 'google-vertex'],
    });
    await client.generate({ messages: MESSAGES }).result;
    expect(requests[0].body.provider).toEqual({
      sort: 'throughput',
      allow_fallbacks: false,
      data_collection: 'deny',
      only: ['anthropic', 'google-vertex'],
    });
  });

  it('omits the provider object when no routing or allowed providers are set', async () => {
    const { client, requests } = make({ model: 'm' });
    await client.generate({ messages: MESSAGES }).result;
    expect(requests[0].body).not.toHaveProperty('provider');
  });

  it('maps format json and a JSON schema to response_format', async () => {
    const { client, requests } = make({ model: 'm' });
    await client.generate({ messages: MESSAGES, format: 'json' }).result;
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await client.generate({ messages: MESSAGES, format: schema }).result;
    await client.generate({ messages: MESSAGES, format: 'text' }).result;
    expect(requests[0].body.response_format).toEqual({ type: 'json_object' });
    expect(requests[1].body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'response', schema } });
    expect(requests[2].body).not.toHaveProperty('response_format');
  });

  it('parses SSE split across reads, skips comment keep-alives and reads usage and finish reason', async () => {
    const body = sse([
      ': OPENROUTER PROCESSING',
      { choices: [{ delta: { role: 'assistant', content: '' } }] },
      { choices: [{ delta: { content: 'The ' } }] },
      { choices: [{ delta: { content: 'answer' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } },
      '[DONE]',
    ]).replace(/\n/g, '\r\n');
    const { client } = make({ model: 'm' }, () => ({ chunks: chunked(body, 5) }));
    const stream = client.generate({ messages: MESSAGES });
    expect(await collect(stream)).toEqual(['The ', 'answer']);
    expect(await stream.result).toMatchObject({
      provider: 'openrouter',
      text: 'The answer',
      cancelled: false,
      tokenCount: 2,
      promptTokenCount: 12,
      doneReason: 'stop',
    });
  });

  it('turns a mid-stream error event into a ProviderError', async () => {
    const body = sse([{ choices: [{ delta: { content: 'x' } }] }, { error: { code: 429, message: 'upstream rate limited' } }]);
    const { client } = make({ model: 'm' }, () => ({ chunks: [body] }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('rate_limited');
    expect(err.message).toMatch(/upstream rate limited/);
  });

  it('maps HTTP 402 (no credits) to insufficient_credits', async () => {
    const { client } = make({ model: 'm' }, () => ({ status: 402, body: JSON.stringify({ error: { message: 'Insufficient credits' } }) }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('insufficient_credits');
  });
});
