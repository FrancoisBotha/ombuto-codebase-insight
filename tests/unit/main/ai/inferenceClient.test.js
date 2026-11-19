// ASK-003 main-side inference client (src/main/ai/inferenceClient.js). The
// host runs in-process over fake ports (FakeHostChild) with a stubbed
// node-llama-cpp, so these tests exercise the real protocol end to end.
import { describe, it, expect, afterEach } from 'vitest';
import { createInferenceClient, InferenceError } from '../../../../src/main/ai/inferenceClient.js';
import { createFakeFork } from '../../inference/fakeHostChild.js';
import { createFakeLlama } from '../../inference/fakeLlama.js';

const ask = [{ role: 'user', content: 'Say hello.' }];
const longReply = (n = 2000) => Array.from({ length: n }, () => 't');

let client;
afterEach(() => client?.dispose());

describe('inference client: load, generate, status, unload (AC1)', () => {
  it('forks the host lazily and only once', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork });
    expect(children).toHaveLength(0);
    await client.load('C:/m/a.gguf');
    await client.status();
    expect(children).toHaveLength(1);
  });

  it('streams tokens through onToken and resolves the final result', async () => {
    const { fork } = createFakeFork();
    client = createInferenceClient({ fork });
    const info = await client.load('C:/m/a.gguf', { cpuOnly: false });
    expect(info).toMatchObject({ modelPath: 'C:/m/a.gguf', gpu: 'vulkan' });
    expect(client.loadedModel()).toMatchObject({ modelPath: 'C:/m/a.gguf' });
    const seen = [];
    const handle = client.generate(ask, { onToken: (t) => seen.push(t) });
    expect(typeof handle.id).toBe('string');
    const result = await handle.result;
    expect(seen).toEqual(['Hello', ',', ' world', '.']);
    expect(result).toMatchObject({ text: 'Hello, world.', cancelled: false });
  });

  it('passes format through to the host', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    await client.generate(ask, { format: 'json' }).result;
    expect(children[0].llama.calls.prompt[0].options.grammar).toEqual({ kind: 'builtin', name: 'json' });
  });

  it('every request carries a unique id', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    await client.status();
    await client.generate(ask).result;
    const ids = children[0].posted.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
  });

  it('status and unload without a running host do not fork one', async () => {
    const { fork, children } = createFakeFork();
    client = createInferenceClient({ fork });
    expect(await client.status()).toMatchObject({ running: false, loaded: false });
    expect(await client.unload()).toEqual({ unloaded: true });
    expect(children).toHaveLength(0);
  });

  it('unload clears the loaded model', async () => {
    const { fork } = createFakeFork();
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    await client.unload();
    expect(client.loadedModel()).toBeNull();
    expect(await client.status()).toMatchObject({ running: true, loaded: false });
  });

  it('host errors reject with an InferenceError carrying the code', async () => {
    const { fork } = createFakeFork();
    client = createInferenceClient({ fork });
    const err = await client.generate(ask).result.catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe('no_model');
  });
});

describe('cancel within 1 s (AC4, NFR-026)', () => {
  it('after the first token, cancel aborts through the host and resolves cancelled', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ tokens: longReply(), tickMs: 2 }) });
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    let first;
    const gotToken = new Promise((r) => (first = r));
    const handle = client.generate(ask, { onToken: first });
    await gotToken;
    const t0 = performance.now();
    expect(client.cancel(handle.id)).toBe(true);
    const result = await handle.result;
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(children[0].killed).toBeUndefined(); // the host stayed up
    expect(client.loadedModel()).not.toBeNull();
  });

  it('before the first token (prompt processing), cancel kills the host and the next request restarts it', async () => {
    const { fork, children } = createFakeFork(() => ({ llama: createFakeLlama({ firstTokenMs: 5000 }) }));
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    const handle = client.generate(ask);
    await new Promise((r) => setTimeout(r, 20));
    const t0 = performance.now();
    client.cancel(handle.id);
    const result = await handle.result;
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(result).toMatchObject({ cancelled: true, text: '' });
    expect(children[0].killed).toBe(true);
    expect(client.loadedModel()).toBeNull();
    await client.load('C:/m/a.gguf');
    expect(children).toHaveLength(2);
  });

  it('a host that ignores cancel is killed so the generation still ends within 1 s', async () => {
    const { fork, children } = createFakeFork({
      llama: createFakeLlama({ tokens: longReply(100000), tickMs: 1, ignoreAbort: true }),
    });
    client = createInferenceClient({ fork, cancelKillMs: 300 });
    await client.load('C:/m/a.gguf');
    let first;
    const gotToken = new Promise((r) => (first = r));
    const handle = client.generate(ask, { onToken: () => first() });
    await gotToken;
    const t0 = performance.now();
    client.cancel(handle.id);
    const result = await handle.result;
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(result.cancelled).toBe(true);
    expect(children[0].killed).toBe(true);
  });

  it('cancel of an unknown or finished request returns false', async () => {
    const { fork } = createFakeFork();
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    const handle = client.generate(ask);
    await handle.result;
    expect(client.cancel(handle.id)).toBe(false);
    expect(client.cancel('nope')).toBe(false);
  });
});

describe('host crash, OOM or kill (AC4, NFR-026)', () => {
  it('a crash mid-generation rejects in-flight requests with a readable error; the next request restarts the host', async () => {
    const exits = [];
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ tokens: longReply(), tickMs: 2 }) });
    client = createInferenceClient({ fork, onHostExit: (e) => exits.push(e) });
    await client.load('C:/m/a.gguf');
    let first;
    const gotToken = new Promise((r) => (first = r));
    const handle = client.generate(ask, { onToken: () => first() });
    await gotToken;
    const unload = client.unload(); // still in flight when the host dies
    children[0].crash(3);
    const err = await handle.result.catch((e) => e);
    expect(err).toBeInstanceOf(InferenceError);
    expect(err.code).toBe('host_exited');
    expect(err.message).toMatch(/inference host stopped unexpectedly/i);
    expect(err.message).toMatch(/restart/i);
    await expect(unload).rejects.toThrow(/inference host stopped unexpectedly/i);
    expect(client.loadedModel()).toBeNull();
    expect(exits).toEqual([expect.objectContaining({ code: 3, expected: false })]);

    const info = await client.load('C:/m/a.gguf');
    expect(info.modelPath).toBe('C:/m/a.gguf');
    expect(children).toHaveLength(2);
  });

  it('an exit after an out-of-memory report rejects with an out-of-memory error', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ firstTokenMs: 5000 }) });
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    const handle = client.generate(ask);
    await new Promise((r) => setTimeout(r, 10));
    // Windows STATUS_NO_MEMORY
    children[0].crash(0xc0000017);
    const err = await handle.result.catch((e) => e);
    expect(err.code).toBe('oom');
    expect(err.message).toMatch(/out of memory/i);
  });

  it('a host killed from outside rejects the pending load with a readable error', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama() });
    client = createInferenceClient({ fork });
    const pending = client.load('C:/m/a.gguf');
    children[0].kill();
    await expect(pending).rejects.toThrow(/inference host stopped unexpectedly/i);
  });

  it('a fork that throws rejects the request and a later request forks again', async () => {
    let n = 0;
    const fake = createFakeFork();
    const fork = () => {
      n += 1;
      if (n === 1) throw new Error('spawn failed');
      return fake.fork();
    };
    client = createInferenceClient({ fork });
    await expect(client.load('C:/m/a.gguf')).rejects.toThrow(/could not start the inference host/i);
    await expect(client.load('C:/m/a.gguf')).resolves.toMatchObject({ modelPath: 'C:/m/a.gguf' });
  });

  it('dispose kills the host and rejects pending requests', async () => {
    const { fork, children } = createFakeFork({ llama: createFakeLlama({ firstTokenMs: 5000 }) });
    client = createInferenceClient({ fork });
    await client.load('C:/m/a.gguf');
    const handle = client.generate(ask);
    client.dispose();
    await expect(handle.result).rejects.toThrow(/disposed/i);
    expect(children[0].killed).toBe(true);
  });
});
