// GUARD-003 / FR-069: the OpenAI client calls Chat Completions with
// streaming and the configured model.
import { describe, it, expect } from 'vitest';
import { createOpenAIClient, OPENAI_CHAT_URL } from '../../../../../../src/main/ai/providers/remote/internal.js';
import { stubFetch, memoryKeyStore, sse, chunked, MESSAGES, SECRET_KEY, collect } from './stubFetch.js';

const make = (config, respond) => {
  const { fetch, requests } = stubFetch(respond ?? (() => ({ chunks: [sse([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]'])] })));
  const client = createOpenAIClient({ keyStore: memoryKeyStore({ openai: SECRET_KEY }), getConfig: () => config, fetch });
  return { client, requests };
};

describe('OpenAI client', () => {
  it('POSTs a streaming chat completion with the configured model, usage requested and a bearer key', async () => {
    const { client, requests } = make({ model: 'gpt-test-model' });
    await client.generate({ messages: MESSAGES, maxTokens: 300, temperature: 0 }).result;
    expect(OPENAI_CHAT_URL).toBe('https://api.openai.com/v1/chat/completions');
    const [req] = requests;
    expect(req.url).toBe(OPENAI_CHAT_URL);
    expect(req.method).toBe('POST');
    expect(req.headers.authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.body).toEqual({
      model: 'gpt-test-model',
      messages: MESSAGES,
      stream: true,
      stream_options: { include_usage: true },
      max_completion_tokens: 300,
      temperature: 0,
    });
  });

  it('maps format json and a JSON schema to response_format', async () => {
    const { client, requests } = make({ model: 'm' });
    await client.generate({ messages: MESSAGES, format: 'json' }).result;
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await client.generate({ messages: MESSAGES, format: schema }).result;
    expect(requests[0].body.response_format).toEqual({ type: 'json_object' });
    expect(requests[1].body.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'response', schema } });
  });

  it('parses chunks split across reads and the final usage chunk', async () => {
    const body = sse([
      { choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] },
      { choices: [{ index: 0, delta: { content: 'It ' } }] },
      { choices: [{ index: 0, delta: { content: 'renders.' } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] },
      { choices: [], usage: { prompt_tokens: 40, completion_tokens: 2 } },
      '[DONE]',
    ]);
    const { client } = make({ model: 'm' }, () => ({ chunks: chunked(body, 3) }));
    const stream = client.generate({ messages: MESSAGES });
    expect(await collect(stream)).toEqual(['It ', 'renders.']);
    expect(await stream.result).toMatchObject({
      provider: 'openai',
      text: 'It renders.',
      cancelled: false,
      tokenCount: 2,
      promptTokenCount: 40,
      doneReason: 'length',
    });
  });

  it('reads the OpenAI error envelope on HTTP errors', async () => {
    const { client } = make({ model: 'm' }, () => ({
      status: 401,
      body: JSON.stringify({ error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }),
    }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('auth_failed');
    expect(err.message).toMatch(/Incorrect API key provided/);
  });
});
