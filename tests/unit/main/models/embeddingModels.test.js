// SEMRET-002: the embedding model in the registry, kept apart from the chat
// models, and downloaded with the Epic 10 resumable, SHA-256-verified
// downloader.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MODEL_KIND,
  loadRegistry,
  validateRegistry,
  assertRegistry,
  findModel,
  findChatModel,
  findEmbeddingModel,
  findModelByUrl,
  getDefaultModel,
  getDefaultEmbeddingModel,
} from '../../../../src/main/models/modelRegistry.js';
import { createModelStore, MODEL_STATE } from '../../../../src/main/models/modelStore.js';
import { createModelDownloader } from '../../../../src/main/models/modelDownloader.js';
import { startFixtureServer } from './fixtureServer.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const raw = () => JSON.parse(fs.readFileSync(path.join(repoRoot, 'resources/models/registry.json'), 'utf8'));
const JINA_ID = 'jina-embeddings-v2-base-code-q8_0';

describe('resources/models/registry.json: the embedding model (AC1)', () => {
  it('lists jina-embeddings-v2-base-code Q8_0 (the SEMRET-001 choice) as an embedding model', () => {
    const json = raw();
    expect(json.embeddingModels).toHaveLength(1);
    const [m] = json.embeddingModels;
    expect(m).toMatchObject({
      id: JINA_ID,
      kind: 'embedding',
      filename: 'jina-embeddings-v2-base-code-q8_0.gguf',
      url: 'https://huggingface.co/ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF/resolve/main/jina-embeddings-v2-base-code-q8_0.gguf',
      sizeBytes: 172869280,
      sha256: '3bd1722f09350209aa3ada93df55882666c58194bfbbbe81c30545d731cb4e7a',
      dimensions: 768,
      licence: 'Apache-2.0',
    });
    expect(m.licenceUrl).toMatch(/^https:\/\/huggingface\.co\//);
  });

  it('keeps the chat models list free of embedding models', () => {
    const json = raw();
    expect(json.models.map((m) => m.id)).not.toContain(JINA_ID);
    expect(json.models.every((m) => m.kind === undefined || m.kind === 'chat')).toBe(true);
  });

  it('passes the schema', () => {
    expect(validateRegistry(raw())).toEqual({ ok: true, errors: [] });
  });
});

describe('modelRegistry: parsing embedding models (AC1, AC2)', () => {
  it('loadRegistry exposes embedding models separately from chat models', () => {
    const registry = loadRegistry();
    expect(registry.models.every((m) => m.kind === MODEL_KIND.CHAT)).toBe(true);
    expect(registry.models.map((m) => m.id)).not.toContain(JINA_ID);
    expect(registry.embeddingModels.map((m) => m.id)).toEqual([JINA_ID]);
    expect(registry.embeddingModels[0].kind).toBe(MODEL_KIND.EMBEDDING);
    expect(Object.isFrozen(registry.embeddingModels)).toBe(true);
  });

  it('the chat default is unchanged and the embedding default is jina', () => {
    const registry = loadRegistry();
    expect(getDefaultModel(registry).id).toBe('qwen2.5-coder-3b-instruct-q4_k_m');
    expect(getDefaultEmbeddingModel(registry).id).toBe(JINA_ID);
  });

  it('lookups: findModel and findModelByUrl see both kinds (the download allow-list); the kind-specific ones do not mix', () => {
    const registry = loadRegistry();
    const jina = findModel(registry, JINA_ID);
    expect(jina.dimensions).toBe(768);
    expect(findModelByUrl(registry, jina.url)).toBe(jina);
    expect(findEmbeddingModel(registry, JINA_ID)).toBe(jina);
    expect(findChatModel(registry, JINA_ID)).toBeNull();
    expect(findEmbeddingModel(registry, 'qwen2.5-coder-3b-instruct-q4_k_m')).toBeNull();
    expect(findChatModel(registry, 'qwen2.5-coder-3b-instruct-q4_k_m')).not.toBeNull();
  });

  it('a registry without embedding models still parses, with an empty list', () => {
    const json = raw();
    delete json.embeddingModels;
    const registry = assertRegistry(json);
    expect(registry.embeddingModels).toEqual([]);
    expect(getDefaultEmbeddingModel(registry)).toBeNull();
  });

  const withEmbedding = (patch) => {
    const json = raw();
    json.embeddingModels[0] = { ...json.embeddingModels[0], ...patch };
    return json;
  };

  it.each([
    ['a missing dimensions', { dimensions: undefined }, /dimensions/],
    ['zero dimensions', { dimensions: 0 }, /dimensions/],
    ['the wrong kind', { kind: 'chat' }, /kind/],
    ['a missing sha256', { sha256: undefined }, /sha256/],
    ['a placeholder sha256', { sha256: '0'.repeat(64) }, /sha256/],
    ['a missing licence', { licence: undefined }, /licence/],
    ['a missing size', { sizeBytes: undefined }, /sizeBytes/],
    ['a non-Hugging Face URL', { url: 'https://example.com/e.gguf' }, /url/],
  ])('rejects an embedding model with %s', (_label, patch, pattern) => {
    const result = validateRegistry(withEmbedding(patch));
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(pattern);
  });

  it('rejects a chat model marked as an embedding model', () => {
    const json = raw();
    json.models[1] = { ...json.models[1], kind: 'embedding', dimensions: 768 };
    expect(validateRegistry(json).ok).toBe(false);
  });

  it('rejects ids, URLs or file names shared between chat and embedding models', () => {
    const json = raw();
    expect(validateRegistry(withEmbedding({ id: json.models[0].id })).ok).toBe(false);
    expect(validateRegistry(withEmbedding({ url: json.models[0].url })).ok).toBe(false);
    expect(validateRegistry(withEmbedding({ filename: json.models[0].filename })).ok).toBe(false);
  });

  it('does not count the embedding default towards the single chat default', () => {
    expect(validateRegistry(withEmbedding({ default: true })).ok).toBe(true);
    const two = raw();
    two.embeddingModels.push({ ...two.embeddingModels[0], id: 'e2', filename: 'e2.gguf', url: `${two.embeddingModels[0].url}?2`, default: true });
    expect(validateRegistry(two).ok).toBe(false);
  });
});

// --- model store and downloader against a local fixture server ---------------

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const CHAT = crypto.randomBytes(48 * 1024);
const EMB = crypto.randomBytes(200 * 1024);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

function makeRegistry(server, { embSha = sha256(EMB) } = {}) {
  return {
    schemaVersion: 1,
    models: [
      {
        id: 'chat',
        name: 'Chat model',
        default: true,
        filename: 'chat.gguf',
        url: server.url('/chat.gguf'),
        sizeBytes: CHAT.length,
        sha256: sha256(CHAT),
        licence: 'Apache-2.0',
        minRamMb: 1,
        contextLength: 2048,
      },
    ],
    embeddingModels: [
      {
        id: 'emb',
        name: 'Embedding model',
        kind: 'embedding',
        default: true,
        filename: 'emb.gguf',
        url: server.url('/emb.gguf'),
        sizeBytes: EMB.length,
        sha256: embSha,
        licence: 'Apache-2.0',
        dimensions: 768,
        contextLength: 8192,
      },
    ],
  };
}

let server;
let modelsDir;
let registry;
let downloader;

beforeEach(async () => {
  server = await startFixtureServer({ '/chat.gguf': CHAT, '/emb.gguf': EMB });
  modelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'semret002-'));
  registry = makeRegistry(server);
  downloader = createModelDownloader({ registry, modelsDir, allowInsecureHttp: true });
});

afterEach(async () => {
  await server.close();
  fs.rmSync(modelsDir, { recursive: true, force: true });
});

const makeStore = (backing = memoryStore()) => createModelStore({ store: backing, registry: downloader.registry, modelsDir, downloader });

describe('modelStore: embedding models apart from chat models (AC2)', () => {
  it('listModels (the chat model picker) does not list embedding models; listEmbeddingModels does', () => {
    const store = makeStore();
    expect(store.listModels().map((m) => m.id)).toEqual(['chat']);
    const emb = store.listEmbeddingModels();
    expect(emb.map((m) => m.id)).toEqual(['emb']);
    expect(emb[0]).toMatchObject({ kind: 'embedding', dimensions: 768, state: MODEL_STATE.NOT_DOWNLOADED, downloadedBytes: 0 });
  });

  it('an embedding model cannot be made the active chat model', () => {
    const store = makeStore();
    expect(() => store.setActiveModelId('emb')).toThrow(TypeError);
    expect(store.getActiveModelId()).toBe('chat');
  });

  it('a stored embedding id never becomes the active chat model', () => {
    const store = makeStore(memoryStore({ models: { activeModelId: 'emb', verified: {} } }));
    expect(store.getActiveModelId()).toBe('chat');
  });

  it('getEmbeddingModel returns the default embedding model with its file path and state', () => {
    const store = makeStore();
    expect(store.getEmbeddingModel()).toMatchObject({
      id: 'emb',
      dimensions: 768,
      path: path.join(modelsDir, 'emb.gguf'),
      state: MODEL_STATE.NOT_DOWNLOADED,
    });
  });
});

describe('embedding model download: resumable and SHA-256-verified (AC3)', () => {
  it('downloads through the store and becomes ready', async () => {
    const store = makeStore();
    const result = await store.download('emb');
    expect(result.ok).toBe(true);
    expect(fs.readFileSync(path.join(modelsDir, 'emb.gguf')).equals(EMB)).toBe(true);
    expect(store.getState('emb')).toBe(MODEL_STATE.READY);
    expect(store.getEmbeddingModel().state).toBe(MODEL_STATE.READY);
  });

  it('resumes a partial embedding download with a Range request', async () => {
    const already = 80_000;
    fs.writeFileSync(path.join(modelsDir, 'emb.gguf.partial'), EMB.subarray(0, already));
    const result = await makeStore().download('emb');
    expect(result.ok).toBe(true);
    expect(server.requests[0].range).toBe(`bytes=${already}-`);
    expect(fs.readFileSync(path.join(modelsDir, 'emb.gguf')).equals(EMB)).toBe(true);
  });

  it('refuses a file whose SHA-256 does not match and keeps nothing', async () => {
    registry = makeRegistry(server, { embSha: sha256(Buffer.from('other')) });
    downloader = createModelDownloader({ registry, modelsDir, allowInsecureHttp: true });
    const result = await makeStore().download('emb');
    expect(result.ok).toBe(false);
    expect(result.code).toBe('CHECKSUM_MISMATCH');
    expect(fs.existsSync(path.join(modelsDir, 'emb.gguf'))).toBe(false);
    expect(fs.existsSync(path.join(modelsDir, 'emb.gguf.partial'))).toBe(false);
  });

  it('downloads only the registry URL (the only network traffic, NFR-030)', async () => {
    await makeStore().download('emb');
    expect(server.requests.map((r) => r.path)).toEqual(['/emb.gguf']);
    const byUrl = await downloader.downloadUrl('http://127.0.0.1:1/other.gguf');
    expect(byUrl).toMatchObject({ ok: false, code: 'NOT_IN_REGISTRY' });
    expect(server.requests).toHaveLength(1);
    // The embedding model's exact registry URL is on the allow-list.
    expect((await downloader.downloadUrl(server.url('/emb.gguf'))).ok).toBe(true);
  });
});
