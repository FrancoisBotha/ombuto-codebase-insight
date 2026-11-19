// Model store: active model id and per-model download state (ASK-002 AC4).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModelStore, openModelStore, MODEL_STATE } from '../../../../src/main/models/modelStore.js';
import { createModelDownloader } from '../../../../src/main/models/modelDownloader.js';
import { startFixtureServer } from './fixtureServer.js';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const A = crypto.randomBytes(64 * 1024);
const B = crypto.randomBytes(32 * 1024);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

function makeRegistry(server) {
  const entry = (id, buf, isDefault) => ({
    id,
    name: `Model ${id}`,
    default: isDefault,
    filename: `${id}.gguf`,
    url: server.url(`/${id}.gguf`),
    sizeBytes: buf.length,
    sha256: sha256(buf),
    licence: 'Apache-2.0',
    minRamMb: 1,
    contextLength: 2048,
  });
  return { schemaVersion: 1, models: [entry('a', A, false), entry('b', B, true)] };
}

let server;
let modelsDir;
let registry;
let downloader;

beforeEach(async () => {
  server = await startFixtureServer({ '/a.gguf': A, '/b.gguf': B });
  modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask002-store-'));
  registry = makeRegistry(server);
  downloader = createModelDownloader({ registry, modelsDir, allowInsecureHttp: true });
});

afterEach(async () => {
  await server.close();
  fs.rmSync(modelsDir, { recursive: true, force: true });
});

const make = (backing = memoryStore()) => createModelStore({ store: backing, registry, modelsDir, downloader });

describe('modelStore', () => {
  it('requires a get/set store and a modelsDir', () => {
    expect(() => createModelStore({ registry, modelsDir })).toThrow(TypeError);
    expect(() => createModelStore({ store: {}, registry, modelsDir })).toThrow(TypeError);
    expect(() => createModelStore({ store: memoryStore(), registry })).toThrow(TypeError);
  });

  it('defaults the active model to the registry default and persists a new choice', () => {
    const backing = memoryStore();
    const models = make(backing);
    expect(models.getActiveModelId()).toBe('b');
    expect(models.setActiveModelId('a')).toBe('a');
    expect(make(backing).getActiveModelId()).toBe('a');
  });

  it('rejects an unknown active model id and ignores a stale persisted one', () => {
    const models = make();
    expect(() => models.setActiveModelId('zzz')).toThrow(/zzz/);
    expect(make(memoryStore({ models: { activeModelId: 'gone' } })).getActiveModelId()).toBe('b');
    expect(make(memoryStore({ models: 'corrupt' })).getActiveModelId()).toBe('b');
  });

  it('reports not downloaded, then downloading, then ready', async () => {
    server.settings.chunkDelayMs = 5;
    server.settings.chunkSize = 8 * 1024;
    const models = make();
    expect(models.getState('a')).toBe(MODEL_STATE.NOT_DOWNLOADED);
    expect(MODEL_STATE).toEqual({
      NOT_DOWNLOADED: 'not_downloaded',
      DOWNLOADING: 'downloading',
      READY: 'ready',
      CORRUPT: 'corrupt',
    });

    let seenDownloading = false;
    const result = await models.download('a', {
      onProgress: () => {
        if (models.getState('a') === MODEL_STATE.DOWNLOADING) seenDownloading = true;
      },
    });
    expect(result.ok).toBe(true);
    expect(seenDownloading).toBe(true);
    expect(models.getState('a')).toBe(MODEL_STATE.READY);
  });

  it('lists every registry model with its state and the active flag', async () => {
    const models = make();
    await models.download('a');
    const list = models.listModels();
    expect(list.map((m) => [m.id, m.state, m.active])).toEqual([
      ['a', 'ready', false],
      ['b', 'not_downloaded', true],
    ]);
    expect(list[0]).toMatchObject({ name: 'Model a', sizeBytes: A.length, licence: 'Apache-2.0', minRamMb: 1 });
  });

  it('reports corrupt when the model file is present but unverified or the wrong size', async () => {
    const models = make();
    fs.writeFileSync(path.join(modelsDir, 'a.gguf'), Buffer.alloc(10));
    expect(models.getState('a')).toBe(MODEL_STATE.CORRUPT);

    await models.download('b');
    expect(models.getState('b')).toBe(MODEL_STATE.READY);
    fs.appendFileSync(path.join(modelsDir, 'b.gguf'), 'x');
    expect(models.getState('b')).toBe(MODEL_STATE.CORRUPT);
  });

  it('verify() re-hashes a file and marks it ready or corrupt', async () => {
    const models = make();
    fs.writeFileSync(path.join(modelsDir, 'a.gguf'), A);
    expect(models.getState('a')).toBe(MODEL_STATE.CORRUPT);
    expect(await models.verify('a')).toBe(MODEL_STATE.READY);
    expect(models.getState('a')).toBe(MODEL_STATE.READY);

    const bad = Buffer.from(A);
    bad[0] ^= 0xff;
    fs.writeFileSync(path.join(modelsDir, 'a.gguf'), bad);
    expect(await models.verify('a')).toBe(MODEL_STATE.CORRUPT);
    expect(models.getState('a')).toBe(MODEL_STATE.CORRUPT);
  });

  it('a partial download alone is still not downloaded and reports its bytes', () => {
    const models = make();
    fs.writeFileSync(path.join(modelsDir, 'a.gguf.partial'), A.subarray(0, 100));
    expect(models.getState('a')).toBe(MODEL_STATE.NOT_DOWNLOADED);
    expect(models.listModels()[0].downloadedBytes).toBe(100);
  });

  it('delete removes the model file and any partial file', async () => {
    const models = make();
    await models.download('a');
    fs.writeFileSync(path.join(modelsDir, 'a.gguf.partial'), 'x');
    expect(await models.delete('a')).toEqual({ ok: true, modelId: 'a' });
    expect(fs.existsSync(path.join(modelsDir, 'a.gguf'))).toBe(false);
    expect(fs.existsSync(path.join(modelsDir, 'a.gguf.partial'))).toBe(false);
    expect(models.getState('a')).toBe(MODEL_STATE.NOT_DOWNLOADED);
    expect(await models.delete('a')).toEqual({ ok: true, modelId: 'a' });
  });

  it('delete cancels a running download first', async () => {
    server.settings.chunkDelayMs = 20;
    const models = make();
    let pending;
    let deleted;
    pending = models.download('a', {
      onProgress: () => {
        if (!deleted) deleted = models.delete('a');
      },
    });
    const result = await pending;
    await deleted;
    expect(result.code).toBe('CANCELLED');
    expect(fs.existsSync(path.join(modelsDir, 'a.gguf.partial'))).toBe(false);
    expect(models.getState('a')).toBe(MODEL_STATE.NOT_DOWNLOADED);
  });

  it('unknown ids throw for getState and delete', async () => {
    const models = make();
    expect(() => models.getState('zzz')).toThrow(/zzz/);
    await expect(models.delete('zzz')).rejects.toThrow(/zzz/);
  });

  it('openModelStore wires electron-store and persists to disk', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ask002-es-'));
    try {
      const first = await openModelStore({ cwd, modelsDir, registry, downloader });
      first.setActiveModelId('a');
      const second = await openModelStore({ cwd, modelsDir, registry, downloader });
      expect(second.getActiveModelId()).toBe('a');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
