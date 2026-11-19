// GUARD-003: behaviour shared by every remote provider client (OpenRouter,
// Anthropic, OpenAI): the provider interface, describe(), the API key read
// from the GUARD-002 key store at call time and never leaked, AbortSignal
// handling and the HTTP error → ProviderError code mapping.
import { describe, it, expect } from 'vitest';
import {
  createOpenRouterClient,
  createAnthropicClient,
  createOpenAIClient,
} from '../../../../../../src/main/ai/providers/remote/internal.js';
import { assertProvider, ProviderError, PROVIDER_BADGES, PROVIDER_IDS } from '../../../../../../src/main/ai/providers/provider.js';
import { stubFetch, memoryKeyStore, sse, MESSAGES, SECRET_KEY, collect } from './stubFetch.js';

const textEvents = {
  openrouter: (tokens) => sse([...tokens.map((t) => ({ choices: [{ delta: { content: t } }] })), '[DONE]']),
  openai: (tokens) => sse([...tokens.map((t) => ({ choices: [{ delta: { content: t } }] })), '[DONE]']),
  anthropic: (tokens) =>
    sse([
      { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 3 } } } },
      ...tokens.map((t) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } })),
      { event: 'message_stop', data: { type: 'message_stop' } },
    ]),
};

const unterminated = {
  openrouter: (t) => sse([{ choices: [{ delta: { content: t } }] }]),
  openai: (t) => sse([{ choices: [{ delta: { content: t } }] }]),
  anthropic: (t) =>
    sse([
      { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 3 } } } },
      { event: 'content_block_delta', data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } },
    ]),
};

const CLIENTS = [
  { id: 'openrouter', create: createOpenRouterClient, badge: 'OpenRouter', config: { model: 'anthropic/claude-test', routing: {}, allowedProviders: [] } },
  { id: 'anthropic', create: createAnthropicClient, badge: 'Direct API', config: { model: 'claude-test-model' } },
  { id: 'openai', create: createOpenAIClient, badge: 'Direct API', config: { model: 'gpt-test-model' } },
];

describe('PROVIDER_IDS / PROVIDER_BADGES (GUARD-003)', () => {
  it('gain openrouter, anthropic and openai with the OpenRouter and Direct API badges', () => {
    expect(PROVIDER_IDS).toMatchObject({ OPENROUTER: 'openrouter', ANTHROPIC: 'anthropic', OPENAI: 'openai' });
    expect(PROVIDER_BADGES.openrouter).toBe('OpenRouter');
    expect(PROVIDER_BADGES.anthropic).toBe('Direct API');
    expect(PROVIDER_BADGES.openai).toBe('Direct API');
    expect(PROVIDER_BADGES.embedded).toBe('Local · Embedded');
    expect(PROVIDER_BADGES.ollama).toBe('Local · Ollama');
  });
});

describe.each(CLIENTS)('$id client contract', ({ id, create, badge, config }) => {
  const make = (respond, { keys = { [id]: SECRET_KEY }, cfg = config } = {}) => {
    const keyStore = memoryKeyStore(keys);
    const { fetch, requests } = stubFetch(respond);
    let current = cfg;
    const client = create({ keyStore, getConfig: () => current, fetch });
    return { client, keyStore, requests, setConfig: (c) => (current = c) };
  };

  it('implements the provider interface; describe() reports provider, model, badge and remote, never the key', () => {
    const { client } = make(() => ({}));
    expect(() => assertProvider(client)).not.toThrow();
    const d = client.describe();
    expect(d).toEqual({ provider: id, model: config.model, badge, remote: true });
    expect(JSON.stringify(d)).not.toContain(SECRET_KEY);
  });

  it('reads the API key from the key store at call time, not at construction', async () => {
    const { client, keyStore } = make(() => ({ chunks: [textEvents[id](['hi'])] }), { keys: {} });
    expect(keyStore.calls).toEqual([]);
    keyStore.set(id, SECRET_KEY);
    const r = await client.generate({ messages: MESSAGES }).result;
    expect(r.text).toBe('hi');
    expect(keyStore.calls).toEqual([id]);
    await client.generate({ messages: MESSAGES }).result;
    expect(keyStore.calls).toEqual([id, id]);
  });

  it('refuses with no_api_key (and makes no request) when no key is stored', async () => {
    const { client, requests } = make(() => ({}), { keys: {} });
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('no_api_key');
    expect(err.provider).toBe(id);
    expect(requests).toHaveLength(0);
  });

  it('refuses with no_model (and makes no request) when no model is configured', async () => {
    const { client, requests } = make(() => ({}), { cfg: { ...config, model: '' } });
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('no_model');
    expect(requests).toHaveLength(0);
  });

  it('uses the model from settings on every call', async () => {
    const { client, requests, setConfig } = make(() => ({ chunks: [textEvents[id](['a'])] }));
    await client.generate({ messages: MESSAGES }).result;
    setConfig({ ...config, model: 'second-model' });
    expect(client.describe().model).toBe('second-model');
    await client.generate({ messages: MESSAGES }).result;
    expect(requests.map((r) => r.body.model)).toEqual([config.model, 'second-model']);
  });

  it('streams tokens as they arrive and resolves with the full text', async () => {
    const { client } = make(() => ({ chunks: [textEvents[id](['Hello', ', ', 'world'])] }));
    const stream = client.generate({ messages: MESSAGES });
    expect(await collect(stream)).toEqual(['Hello', ', ', 'world']);
    const r = await stream.result;
    expect(r).toMatchObject({ provider: id, model: config.model, text: 'Hello, world', cancelled: false });
  });

  it('with stream: false still requests a stream but yields the answer once', async () => {
    const { client, requests } = make(() => ({ chunks: [textEvents[id](['Hello', ' there'])] }));
    const stream = client.generate({ messages: MESSAGES, stream: false });
    expect(await collect(stream)).toEqual(['Hello there']);
    expect(requests[0].body.stream).toBe(true);
  });

  it('passes the AbortSignal to fetch and resolves cancelled with the text so far when aborted mid-stream', async () => {
    const controller = new AbortController();
    const { client, requests } = make(() => {
      setTimeout(() => controller.abort(), 20);
      // No terminating event: the stream stays open until the abort.
      return { chunks: [unterminated[id]('partial')], hang: true };
    });
    const stream = client.generate({ messages: MESSAGES, signal: controller.signal });
    const r = await stream.result;
    expect(requests[0].signal).toBeDefined();
    expect(r.cancelled).toBe(true);
    expect(r.text).toBe('partial');
  });

  it('resolves cancelled without a request when the signal is already aborted', async () => {
    const { client, requests } = make(() => ({}));
    const controller = new AbortController();
    controller.abort();
    const r = await client.generate({ messages: MESSAGES, signal: controller.signal }).result;
    expect(r).toMatchObject({ cancelled: true, text: '' });
    expect(requests).toHaveLength(0);
  });

  it.each([
    [401, 'auth_failed'],
    [403, 'auth_failed'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [404, 'bad_request'],
    [500, 'provider_unavailable'],
    [503, 'provider_unavailable'],
  ])('maps HTTP %i to ProviderError code %s, without the key in the error', async (status, code) => {
    const { client } = make(() => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ error: { message: `server says no; you sent ${SECRET_KEY}` } }),
    }));
    const stream = client.generate({ messages: MESSAGES });
    const err = await stream.result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(err.provider).toBe(id);
    expect(err.message).toMatch(/server says no/);
    const serialised = JSON.stringify({ ...err, message: err.message, stack: err.stack, cause: String(err.cause ?? '') });
    expect(serialised).not.toContain(SECRET_KEY);
    await expect(collect(stream)).rejects.toBe(err);
  });

  it('maps a network failure to code network, without the key', async () => {
    const { client } = make(() => ({ throws: new TypeError(`fetch failed (Bearer ${SECRET_KEY})`) }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('network');
    expect(err.message).not.toContain(SECRET_KEY);
    expect(String(err.cause?.message ?? '')).not.toContain(SECRET_KEY);
  });

  it('maps an unreadable stream to bad_response', async () => {
    const { client } = make(() => ({ chunks: ['data: {not json\n\n'] }));
    const err = await client.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err.code).toBe('bad_response');
  });
});
