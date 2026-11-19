// GUARD-003 / FR-069: the Anthropic client calls the Messages API with
// streaming and the configured model.
import { describe, it, expect } from 'vitest';
import { createAnthropicClient, ANTHROPIC_MESSAGES_URL, ANTHROPIC_VERSION } from '../../../../../../src/main/ai/providers/remote/internal.js';
import { stubFetch, memoryKeyStore, sse, chunked, MESSAGES, SECRET_KEY, collect } from './stubFetch.js';

const ok = () => ({
  chunks: [
    sse([
      { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 1 } } } },
      { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } } },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ]),
  ],
});

const make = (config, respond = ok) => {
  const { fetch, requests } = stubFetch(respond);
  const client = createAnthropicClient({ keyStore: memoryKeyStore({ anthropic: SECRET_KEY }), getConfig: () => config, fetch });
  return { client, requests };
};

describe('Anthropic client', () => {
  it('POSTs a streaming Messages API request with the model, the system prompt split out, and the key header', async () => {
    const { client, requests } = make({ model: 'claude-test-model' });
    await client.generate({ messages: MESSAGES, maxTokens: 700, temperature: 0.1 }).result;
    expect(ANTHROPIC_MESSAGES_URL).toBe('https://api.anthropic.com/v1/messages');
    const [req] = requests;
    expect(req.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(req.method).toBe('POST');
    expect(req.headers['x-api-key']).toBe(SECRET_KEY);
    expect(req.headers['anthropic-version']).toBe(ANTHROPIC_VERSION);
    expect(req.headers['content-type']).toBe('application/json');
    expect(req.headers).not.toHaveProperty('authorization');
    expect(req.body).toEqual({
      model: 'claude-test-model',
      system: 'You answer questions about a codebase.',
      messages: [{ role: 'user', content: 'What does main.js do?' }],
      max_tokens: 700,
      temperature: 0.1,
      stream: true,
    });
  });

  it('always sends max_tokens (required by the API) and omits system when there is none', async () => {
    const { client, requests } = make({ model: 'm' });
    await client.generate({ messages: [{ role: 'user', content: 'hi' }] }).result;
    expect(Number.isInteger(requests[0].body.max_tokens)).toBe(true);
    expect(requests[0].body.max_tokens).toBeGreaterThan(0);
    expect(requests[0].body).not.toHaveProperty('system');
  });

  it('sends a JSON schema format as structured output', async () => {
    const { client, requests } = make({ model: 'm' });
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await client.generate({ messages: MESSAGES, format: schema }).result;
    expect(requests[0].body.output_config).toEqual({ format: { type: 'json_schema', schema } });
  });

  it('parses the event stream: text deltas, usage and stop reason, ignoring pings and other blocks', async () => {
    const body = sse([
      { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 25, output_tokens: 1 } } } },
      { event: 'content_block_start', data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
      { event: 'ping', data: { type: 'ping' } },
      { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Main ' } } },
      { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'boots.' } } },
      { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
      { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } } },
      { event: 'message_stop', data: { type: 'message_stop' } },
    ]);
    const { client } = make({ model: 'm' }, () => ({ chunks: chunked(body, 11) }));
    const stream = client.generate({ messages: MESSAGES });
    expect(await collect(stream)).toEqual(['Main ', 'boots.']);
    expect(await stream.result).toMatchObject({
      provider: 'anthropic',
      model: 'm',
      text: 'Main boots.',
      cancelled: false,
      tokenCount: 3,
      promptTokenCount: 25,
      doneReason: 'end_turn',
    });
  });

  it.each([
    ['overloaded_error', 'provider_unavailable'],
    ['rate_limit_error', 'rate_limited'],
    ['authentication_error', 'auth_failed'],
  ])('turns a mid-stream %s error event into code %s', async (type, code) => {
    const body = sse([{ event: 'error', data: { type: 'error', error: { type, message: 'something went wrong' } } }]);
    const { client } = make({ model: 'm' }, () => ({ chunks: [body] }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe(code);
    expect(err.message).toMatch(/something went wrong/);
  });

  it('maps HTTP 529 (overloaded) to provider_unavailable', async () => {
    const { client } = make({ model: 'm' }, () => ({ status: 529, body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }) }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('provider_unavailable');
    expect(err.message).toMatch(/Overloaded/);
  });
});
