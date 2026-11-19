// ASK-004: the Ollama provider (src/main/ai/providers/ollamaProvider.js),
// exercised against a stub Ollama HTTP server on 127.0.0.1. Covers model
// listing via /api/tags, streamed and non-streamed /api/chat, AbortSignal,
// describe(), the loopback-only endpoint check (NFR-017) and test().
import { describe, it, expect, afterEach } from 'vitest';
import {
  createOllamaProvider,
  validateOllamaEndpoint,
  OLLAMA_TEST_STATUS,
  OLLAMA_CONTEXT_SIZE,
} from '../../../../../src/main/ai/providers/ollamaProvider.js';
import { assertProvider, ProviderError, PROVIDER_IDS, REMOTE_OLLAMA_BADGE } from '../../../../../src/main/ai/providers/provider.js';
import { startOllamaStub, unusedEndpoint } from './ollamaStubServer.js';

const MESSAGES = [
  { role: 'system', content: 'You answer questions about code.' },
  { role: 'user', content: 'What does main.js do?' },
];

let stub = null;
afterEach(async () => {
  await stub?.close();
  stub = null;
});

const collect = async (stream) => {
  const tokens = [];
  for await (const token of stream) tokens.push(token);
  return tokens;
};

describe('validateOllamaEndpoint (NFR-017, lifted by GUARD-003)', () => {
  it.each([
    ['http://localhost:11434', 'http://localhost:11434'],
    ['http://127.0.0.1:11434', 'http://127.0.0.1:11434'],
    ['http://[::1]:11434', 'http://[::1]:11434'],
    ['http://127.0.0.1:11434/', 'http://127.0.0.1:11434'],
    ['  http://LOCALHOST:11434  ', 'http://localhost:11434'],
    ['localhost:11434', 'http://localhost:11434'],
    ['https://localhost:8443', 'https://localhost:8443'],
  ])('accepts the loopback endpoint %s', (input, normalised) => {
    const result = validateOllamaEndpoint(input);
    expect(result.ok).toBe(true);
    expect(result.endpoint).toBe(normalised);
  });

  it.each([
    ['http://192.168.1.20:11434', 'http://192.168.1.20:11434'],
    ['http://10.0.0.5:11434', 'http://10.0.0.5:11434'],
    ['https://example.com:11434', 'https://example.com:11434'],
    ['ollama.internal:11434', 'http://ollama.internal:11434'],
    ['http://0.0.0.0:11434', 'http://0.0.0.0:11434'],
    ['http://localhost.example.com:11434', 'http://localhost.example.com:11434'],
    ['http://127.0.0.1.nip.io:11434', 'http://127.0.0.1.nip.io:11434'],
  ])('accepts the non-loopback endpoint %s and marks it remote (GUARD-003)', (input, normalised) => {
    const result = validateOllamaEndpoint(input);
    expect(result.ok).toBe(true);
    expect(result.endpoint).toBe(normalised);
    expect(result.remote).toBe(true);
  });

  it('marks loopback endpoints local', () => {
    for (const e of ['http://localhost:11434', 'http://127.0.0.1:11434', 'http://[::1]:11434']) {
      expect(validateOllamaEndpoint(e).remote, e).toBe(false);
    }
  });

  it.each(['', '   ', null, 42, 'ftp://localhost:21', 'not a url at all', 'http://user:pw@localhost:11434'])(
    'rejects the invalid endpoint %j with a message',
    (input) => {
      const result = validateOllamaEndpoint(input);
      expect(result.ok).toBe(false);
      expect(typeof result.message).toBe('string');
      expect(result.message.length).toBeGreaterThan(10);
    },
  );

  it('a non-loopback endpoint makes the provider remote: describe() says so and the badge reflects it (GUARD-003)', () => {
    const provider = createOllamaProvider({ endpoint: 'http://192.168.1.20:11434', model: 'm', fetch: async () => {
      throw new Error('should not be called');
    } });
    expect(provider.describe()).toEqual({ provider: 'ollama', model: 'm', badge: REMOTE_OLLAMA_BADGE, remote: true });
    expect(REMOTE_OLLAMA_BADGE).toBe('Remote · Ollama');
  });

  it('refuses to generate against a remote endpoint unless built by the guarded send path, without any request', async () => {
    let config = { endpoint: 'http://127.0.0.1:11434', model: 'm' };
    const calls = [];
    const fetchSpy = async (...args) => {
      calls.push(args);
      throw new Error('should not be called');
    };
    const provider = createOllamaProvider({ getConfig: () => config, fetch: fetchSpy });
    expect(provider.describe().remote).toBe(false);
    config = { endpoint: 'http://example.com:11434', model: 'm' };
    expect(provider.describe()).toMatchObject({ remote: true, badge: REMOTE_OLLAMA_BADGE });
    const stream = provider.generate({ messages: MESSAGES });
    await expect(stream.result).rejects.toMatchObject({ name: 'ProviderError', code: 'remote_unguarded' });
    expect(calls).toHaveLength(0);
  });

  it('generates against a remote endpoint when built with allowRemote (the guarded send path)', async () => {
    const calls = [];
    const fetchSpy = async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ message: { content: 'hi' }, done: true }) + '\n');
    };
    const provider = createOllamaProvider({ endpoint: 'http://10.0.0.5:11434', model: 'm', fetch: fetchSpy, allowRemote: true });
    const result = await provider.generate({ messages: MESSAGES }).result;
    expect(result.text).toBe('hi');
    expect(calls[0].url).toBe('http://10.0.0.5:11434/api/chat');
  });
});

describe('createOllamaProvider', () => {
  it('implements the provider interface and describe() with the Local · Ollama badge', async () => {
    stub = await startOllamaStub();
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'qwen2.5-coder:3b' });
    expect(() => assertProvider(provider)).not.toThrow();
    expect(provider.describe()).toEqual({
      provider: PROVIDER_IDS.OLLAMA,
      model: 'qwen2.5-coder:3b',
      badge: 'Local · Ollama',
      remote: false,
    });
  });

  it('lists models via /api/tags', async () => {
    stub = await startOllamaStub({ models: ['llama3.2:3b', 'qwen2.5-coder:7b'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: '' });
    const models = await provider.listModels();
    expect(models.map((m) => m.name)).toEqual(['llama3.2:3b', 'qwen2.5-coder:7b']);
    expect(stub.requests).toEqual([{ method: 'GET', path: '/api/tags', body: null }]);
  });

  it('streams /api/chat tokens as they arrive and resolves the result', async () => {
    stub = await startOllamaStub({ tokens: ['The ', 'entry ', 'point.'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'qwen2.5-coder:3b' });
    const stream = provider.generate({ messages: MESSAGES, maxTokens: 128, temperature: 0.2 });
    expect(await collect(stream)).toEqual(['The ', 'entry ', 'point.']);
    const result = await stream.result;
    expect(result).toMatchObject({
      text: 'The entry point.',
      cancelled: false,
      provider: 'ollama',
      model: 'qwen2.5-coder:3b',
      tokenCount: 3,
    });

    const chat = stub.requests.find((r) => r.path === '/api/chat');
    expect(chat.method).toBe('POST');
    expect(chat.body).toMatchObject({
      model: 'qwen2.5-coder:3b',
      messages: MESSAGES,
      stream: true,
      options: { num_predict: 128, temperature: 0.2 },
    });
    expect(chat.body.format).toBeUndefined();
  });

  it('runs every chat with a known context (num_ctx) and reports it for the snippet budget (ASK-011)', async () => {
    stub = await startOllamaStub({ tokens: ['ok'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    await provider.generate({ messages: MESSAGES }).result;
    const chat = stub.requests.find((r) => r.path === '/api/chat');
    expect(chat.body.options).toMatchObject({ num_ctx: OLLAMA_CONTEXT_SIZE });
    expect(OLLAMA_CONTEXT_SIZE).toBe(4096);
    await expect(provider.budgetInfo()).resolves.toEqual({ contextSize: OLLAMA_CONTEXT_SIZE });
  });

  it('passes json and schema formats through to Ollama', async () => {
    stub = await startOllamaStub({ tokens: ['{}'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    await provider.generate({ messages: MESSAGES, format: 'json' }).result;
    const schema = { type: 'object', properties: { a: { type: 'string' } } };
    await provider.generate({ messages: MESSAGES, format: schema }).result;
    const chats = stub.requests.filter((r) => r.path === '/api/chat');
    expect(chats[0].body.format).toBe('json');
    expect(chats[1].body.format).toEqual(schema);
  });

  it('with stream: false yields the whole answer once', async () => {
    stub = await startOllamaStub({ tokens: ['a', 'b', 'c'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const stream = provider.generate({ messages: MESSAGES, stream: false });
    expect(await collect(stream)).toEqual(['abc']);
    expect((await stream.result).text).toBe('abc');
    expect(stub.requests.find((r) => r.path === '/api/chat').body.stream).toBe(false);
  });

  it('honours AbortSignal mid-stream: stops reading and resolves cancelled with the partial text', async () => {
    stub = await startOllamaStub({ tokens: Array.from({ length: 50 }, (_, i) => `t${i} `), tokenDelayMs: 20 });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const controller = new AbortController();
    const stream = provider.generate({ messages: MESSAGES, signal: controller.signal });
    const seen = [];
    const started = Date.now();
    for await (const token of stream) {
      seen.push(token);
      if (seen.length === 2) controller.abort();
    }
    const result = await stream.result;
    expect(Date.now() - started).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(result.provider).toBe('ollama');
    expect(result.text.startsWith('t0 t1 ')).toBe(true);
    expect(seen.length).toBeLessThan(50);
    await new Promise((r) => setTimeout(r, 50));
    expect(stub.state.clientAborted).toBe(true);
  });

  it('resolves cancelled without a request when the signal is already aborted', async () => {
    stub = await startOllamaStub();
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const controller = new AbortController();
    controller.abort();
    const result = await provider.generate({ messages: MESSAGES, signal: controller.signal }).result;
    expect(result).toMatchObject({ text: '', cancelled: true, provider: 'ollama' });
    expect(stub.requests.filter((r) => r.path === '/api/chat')).toHaveLength(0);
  });

  it('honours AbortSignal on listModels', async () => {
    stub = await startOllamaStub();
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const controller = new AbortController();
    controller.abort();
    await expect(provider.listModels({ signal: controller.signal })).rejects.toThrow();
  });

  it('fails with a readable ProviderError when Ollama is not running', async () => {
    const endpoint = await unusedEndpoint();
    const provider = createOllamaProvider({ endpoint, model: 'm' });
    const stream = provider.generate({ messages: MESSAGES });
    const err = await stream.result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('not_reachable');
    expect(err.provider).toBe('ollama');
    expect(err.message).toMatch(/isn't responding/i);
    await expect(collect(stream)).rejects.toBe(err);
  });

  it('surfaces the Ollama error message for a failed chat (e.g. unknown model)', async () => {
    stub = await startOllamaStub({ chatError: { status: 404, error: 'model "nope" not found, try pulling it first' } });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'nope' });
    const err = await provider.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(404);
    expect(err.message).toMatch(/model "nope" not found/);
  });

  it('fails clearly when no model is configured', async () => {
    stub = await startOllamaStub();
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: '' });
    const err = await provider.generate({ messages: MESSAGES }).result.catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe('no_model');
    expect(stub.requests.filter((r) => r.path === '/api/chat')).toHaveLength(0);
  });

  it('reads the endpoint and model from getConfig on every call', async () => {
    stub = await startOllamaStub();
    let config = { endpoint: stub.endpoint, model: 'first' };
    const provider = createOllamaProvider({ getConfig: () => config });
    expect(provider.describe().model).toBe('first');
    config = { ...config, model: 'second' };
    expect(provider.describe().model).toBe('second');
    await provider.generate({ messages: MESSAGES }).result;
    expect(stub.requests.find((r) => r.path === '/api/chat').body.model).toBe('second');
  });
});

describe('test()', () => {
  it('returns ok with the model list when Ollama answers with models', async () => {
    stub = await startOllamaStub({ models: ['llama3.2:3b', 'qwen2.5-coder:3b'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'qwen2.5-coder:3b' });
    const result = await provider.test();
    expect(result.ok).toBe(true);
    expect(result.status).toBe(OLLAMA_TEST_STATUS.OK);
    expect(result.models).toEqual(['llama3.2:3b', 'qwen2.5-coder:3b']);
    expect(result.message).toMatch(/connected/i);
    expect(result.message).toMatch(/2 models/);
  });

  it('returns no models with a readable message when the server has none', async () => {
    stub = await startOllamaStub({ models: [] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: '' });
    const result = await provider.test();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(OLLAMA_TEST_STATUS.NO_MODELS);
    expect(result.models).toEqual([]);
    expect(result.message).toMatch(/no models/i);
    expect(result.message).toMatch(/ollama pull/);
  });

  it('returns not reachable with a readable message when nothing listens', async () => {
    const endpoint = await unusedEndpoint();
    const provider = createOllamaProvider({ endpoint, model: 'm' });
    const result = await provider.test();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(OLLAMA_TEST_STATUS.NOT_REACHABLE);
    expect(result.message).toContain(endpoint);
    expect(result.message).toMatch(/isn't responding|not reachable/i);
  });

  it('returns not reachable when the server answers /api/tags with an error', async () => {
    stub = await startOllamaStub({ tagsStatus: 500 });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const result = await provider.test();
    expect(result.ok).toBe(false);
    expect(result.status).toBe(OLLAMA_TEST_STATUS.NOT_REACHABLE);
    expect(result.message).toMatch(/500/);
  });

  it('can test a candidate endpoint before it is saved, including a remote one (GUARD-003)', async () => {
    stub = await startOllamaStub({ models: ['m1'] });
    const provider = createOllamaProvider({ endpoint: 'http://127.0.0.1:1', model: '' });
    const good = await provider.test({ endpoint: stub.endpoint });
    expect(good.status).toBe(OLLAMA_TEST_STATUS.OK);

    const urls = [];
    const remoteProvider = createOllamaProvider({
      endpoint: 'http://127.0.0.1:1',
      model: '',
      fetch: async (url) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ models: [{ name: 'm1' }] }));
      },
    });
    const remote = await remoteProvider.test({ endpoint: 'http://192.168.1.20:11434' });
    expect(remote).toMatchObject({ ok: true, status: OLLAMA_TEST_STATUS.OK, endpoint: 'http://192.168.1.20:11434', remote: true });
    expect(urls).toEqual(['http://192.168.1.20:11434/api/tags']);
  });

  it('notes when the selected model is not on the server', async () => {
    stub = await startOllamaStub({ models: ['llama3.2:3b'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'missing:7b' });
    const result = await provider.test();
    expect(result.status).toBe(OLLAMA_TEST_STATUS.OK);
    expect(result.modelAvailable).toBe(false);
    expect(result.message).toMatch(/missing:7b/);
  });
});
