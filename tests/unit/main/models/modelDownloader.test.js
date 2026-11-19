// Resumable, SHA-256-verified model downloader (ASK-002 AC2, AC3, AC5),
// exercised against a local HTTP fixture server.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createModelDownloader } from '../../../../src/main/models/modelDownloader.js';
import { startFixtureServer } from './fixtureServer.js';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const CONTENT = crypto.randomBytes(256 * 1024 + 123);
const OTHER = crypto.randomBytes(4096);

function makeRegistry(server, overrides = {}) {
  return {
    schemaVersion: 1,
    models: [
      {
        id: 'tiny',
        name: 'Tiny test model',
        default: true,
        filename: 'tiny.gguf',
        url: server.url('/tiny.gguf'),
        sizeBytes: CONTENT.length,
        sha256: sha256(CONTENT),
        licence: 'Apache-2.0',
        minRamMb: 1,
        contextLength: 2048,
        ...overrides,
      },
      {
        id: 'other',
        name: 'Other test model',
        default: false,
        filename: 'other.gguf',
        url: server.url('/other.gguf'),
        sizeBytes: OTHER.length,
        sha256: sha256(OTHER),
        licence: 'Apache-2.0',
        minRamMb: 1,
        contextLength: 2048,
      },
    ],
  };
}

let server;
let modelsDir;

beforeEach(async () => {
  server = await startFixtureServer({ '/tiny.gguf': CONTENT, '/other.gguf': OTHER });
  modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask002-models-'));
});

afterEach(async () => {
  await server.close();
  fs.rmSync(modelsDir, { recursive: true, force: true });
});

const finalPath = (name = 'tiny.gguf') => path.join(modelsDir, name);
const partialPath = (name = 'tiny.gguf') => path.join(modelsDir, `${name}.partial`);
const downloader = (registry = makeRegistry(server), extra = {}) =>
  createModelDownloader({ registry, modelsDir, allowInsecureHttp: true, ...extra });

describe('modelDownloader', () => {
  it('downloads the full file via <file>.partial with progress events, then renames into place', async () => {
    const dl = downloader();
    const progress = [];
    const emitted = [];
    let sawPartialOnly = false;
    dl.on('progress', (event) => emitted.push(event));
    const result = await dl.download('tiny', {
      onProgress: (event) => {
        progress.push(event);
        if (fs.existsSync(partialPath()) && !fs.existsSync(finalPath())) sawPartialOnly = true;
      },
    });

    expect(result).toEqual({ ok: true, modelId: 'tiny', path: finalPath() });
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
    expect(fs.existsSync(partialPath())).toBe(false);
    expect(sawPartialOnly).toBe(true);
    expect(progress.length).toBeGreaterThan(0);
    expect(emitted.length).toBe(progress.length);
    const last = progress.at(-1);
    expect(last).toMatchObject({ modelId: 'tiny', receivedBytes: CONTENT.length, totalBytes: CONTENT.length });
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i].receivedBytes).toBeGreaterThanOrEqual(progress[i - 1].receivedBytes);
    }
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].range).toBeNull();
    expect(dl.isDownloading('tiny')).toBe(false);
  });

  it('resumes a partial file with a Range request', async () => {
    const already = 100_000;
    fs.writeFileSync(partialPath(), CONTENT.subarray(0, already));
    const dl = downloader();
    const progress = [];
    const result = await dl.download('tiny', { onProgress: (e) => progress.push(e) });

    expect(result.ok).toBe(true);
    expect(server.requests[0].range).toBe(`bytes=${already}-`);
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
    expect(progress[0].receivedBytes).toBeGreaterThanOrEqual(already);
    expect(progress.at(-1).receivedBytes).toBe(CONTENT.length);
  });

  it('restarts from 0 when the server answers a Range request with 200', async () => {
    server.settings.ignoreRange = true;
    // Junk bytes: if the downloader appended instead of restarting, the hash would fail.
    fs.writeFileSync(partialPath(), Buffer.alloc(50_000, 0x7a));
    const result = await downloader().download('tiny');

    expect(result.ok).toBe(true);
    expect(server.requests[0].range).toBe('bytes=50000-');
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
  });

  it('restarts from 0 when the partial file is already as large as the model (416)', async () => {
    fs.writeFileSync(partialPath(), Buffer.alloc(CONTENT.length + 10, 1));
    const result = await downloader().download('tiny');
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
  });

  it('can be cancelled; the partial file is kept for a later resume and nothing is renamed', async () => {
    server.settings.chunkDelayMs = 20;
    server.settings.chunkSize = 8 * 1024;
    const dl = downloader();
    let cancelled = false;
    const result = await dl.download('tiny', {
      onProgress: (e) => {
        if (!cancelled && e.receivedBytes > 0) {
          cancelled = true;
          expect(dl.isDownloading('tiny')).toBe(true);
          expect(dl.cancel('tiny')).toBe(true);
        }
      },
    });

    expect(result.ok).toBe(false);
    expect(result.code).toBe('CANCELLED');
    expect(result.error).toMatch(/cancel/i);
    expect(fs.existsSync(finalPath())).toBe(false);
    expect(fs.existsSync(partialPath())).toBe(true);
    expect(fs.statSync(partialPath()).size).toBeLessThan(CONTENT.length);
    expect(dl.isDownloading('tiny')).toBe(false);
    expect(dl.cancel('tiny')).toBe(false);

    server.settings.chunkDelayMs = 0;
    const resumed = await dl.download('tiny');
    expect(resumed.ok).toBe(true);
    expect(server.requests.at(-1).range).toMatch(/^bytes=\d+-$/);
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
  });

  it('cancels through an AbortSignal too', async () => {
    server.settings.chunkDelayMs = 20;
    const controller = new AbortController();
    const result = await downloader().download('tiny', {
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });
    expect(result.code).toBe('CANCELLED');
  });

  it('deletes the file and returns a readable error on a checksum mismatch', async () => {
    const registry = makeRegistry(server, { sha256: sha256(Buffer.from('something else')) });
    const result = await downloader(registry).download('tiny');

    expect(result.ok).toBe(false);
    expect(result.code).toBe('CHECKSUM_MISMATCH');
    expect(result.error).toMatch(/SHA-256/);
    expect(result.error).toContain('Tiny test model');
    expect(fs.existsSync(finalPath())).toBe(false);
    expect(fs.existsSync(partialPath())).toBe(false);
  });

  it('follows redirects', async () => {
    server.settings.redirects['/redirect/tiny.gguf'] = '/tiny.gguf';
    const registry = makeRegistry(server, { url: server.url('/redirect/tiny.gguf') });
    const result = await downloader(registry).download('tiny');
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(finalPath()).equals(CONTENT)).toBe(true);
  });

  it('reports an HTTP error readably and keeps nothing in place', async () => {
    const registry = makeRegistry(server, { url: server.url('/missing.gguf') });
    const result = await downloader(registry).download('tiny');
    expect(result).toMatchObject({ ok: false, code: 'HTTP_ERROR' });
    expect(result.error).toMatch(/404/);
    expect(fs.existsSync(finalPath())).toBe(false);
  });

  it('refuses a second concurrent download of the same model', async () => {
    server.settings.chunkDelayMs = 10;
    const dl = downloader();
    const first = dl.download('tiny');
    const second = await dl.download('tiny');
    expect(second).toMatchObject({ ok: false, code: 'ALREADY_DOWNLOADING' });
    dl.cancel('tiny');
    await first;
  });
});

describe('modelDownloader only downloads registry URLs (NFR-027)', () => {
  it('refuses a URL that is not in the registry without making a request', async () => {
    const dl = downloader();
    const result = await dl.downloadUrl(server.url('/other-not-listed.gguf'));
    expect(result).toMatchObject({ ok: false, code: 'NOT_IN_REGISTRY' });
    expect(result.error).toMatch(/registry/i);
    expect(server.requests).toHaveLength(0);
  });

  it('downloads a URL that is in the registry', async () => {
    const result = await downloader().downloadUrl(server.url('/other.gguf'));
    expect(result).toMatchObject({ ok: true, modelId: 'other' });
    expect(fs.readFileSync(finalPath('other.gguf')).equals(OTHER)).toBe(true);
  });

  it('refuses an unknown model id without making a request', async () => {
    const result = await downloader().download('not-a-model');
    expect(result).toMatchObject({ ok: false, code: 'UNKNOWN_MODEL' });
    expect(server.requests).toHaveLength(0);
  });

  it('refuses plain-http registry entries unless explicitly allowed (tests only)', () => {
    expect(() => createModelDownloader({ registry: makeRegistry(server), modelsDir })).toThrow(/registry/i);
  });

  it('requires a modelsDir and a valid registry', () => {
    expect(() => createModelDownloader({ registry: makeRegistry(server), allowInsecureHttp: true })).toThrow(TypeError);
    expect(() => createModelDownloader({ registry: { models: [] }, modelsDir, allowInsecureHttp: true })).toThrow(TypeError);
  });

  it('uses the bundled registry by default', () => {
    const dl = createModelDownloader({ modelsDir });
    expect(dl.paths('qwen2.5-coder-3b-instruct-q4_k_m')).toEqual({
      file: path.join(modelsDir, 'qwen2.5-coder-3b-instruct-q4_k_m.gguf'),
      partial: path.join(modelsDir, 'qwen2.5-coder-3b-instruct-q4_k_m.gguf.partial'),
    });
  });
});
