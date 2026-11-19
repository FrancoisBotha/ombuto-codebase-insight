// Schema test for the bundled model registry (ASK-002 AC1).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REGISTRY_PATH,
  loadRegistry,
  validateRegistry,
  isPlaceholderHash,
  getDefaultModel,
  findModel,
  findModelByUrl,
} from '../../../../src/main/models/modelRegistry.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const registryFile = path.join(repoRoot, 'resources/models/registry.json');
const raw = () => JSON.parse(fs.readFileSync(registryFile, 'utf8'));

const REQUIRED = ['id', 'name', 'url', 'sizeBytes', 'sha256', 'licence', 'minRamMb', 'contextLength'];

describe('resources/models/registry.json', () => {
  it('is the file REGISTRY_PATH points at', () => {
    expect(path.resolve(REGISTRY_PATH)).toBe(path.resolve(registryFile));
  });

  it('passes the schema', () => {
    expect(validateRegistry(raw())).toEqual({ ok: true, errors: [] });
  });

  it('lists the three Qwen2.5-Coder Q4_K_M models with 3B as the only default', () => {
    const { models } = raw();
    const ids = models.map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'qwen2.5-coder-3b-instruct-q4_k_m',
        'qwen2.5-coder-1.5b-instruct-q4_k_m',
        'qwen2.5-coder-7b-instruct-q4_k_m',
      ]),
    );
    expect(models).toHaveLength(3);
    expect(models.filter((m) => m.default).map((m) => m.id)).toEqual(['qwen2.5-coder-3b-instruct-q4_k_m']);
    for (const model of models) {
      for (const key of REQUIRED) expect(model, `${model.id}.${key}`).toHaveProperty(key);
      expect(model.url).toMatch(/^https:\/\/huggingface\.co\/Qwen\/Qwen2\.5-Coder-[\d.]+B-Instruct-GGUF\/resolve\//);
      expect(model.url.toLowerCase()).toContain('q4_k_m');
      expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(isPlaceholderHash(model.sha256)).toBe(false);
    }
  });

  it('loadRegistry returns the validated models and helpers find them', () => {
    const registry = loadRegistry();
    expect(getDefaultModel(registry).id).toBe('qwen2.5-coder-3b-instruct-q4_k_m');
    const small = findModel(registry, 'qwen2.5-coder-1.5b-instruct-q4_k_m');
    expect(small.sizeBytes).toBeGreaterThan(0);
    expect(findModelByUrl(registry, small.url)).toBe(small);
    expect(findModel(registry, 'nope')).toBeNull();
    expect(findModelByUrl(registry, 'https://huggingface.co/other/model.gguf')).toBeNull();
  });
});

describe('validateRegistry', () => {
  const withModel = (patch) => {
    const json = raw();
    json.models[0] = { ...json.models[0], ...patch };
    return json;
  };

  it.each([
    ['all zeros', '0'.repeat(64)],
    ['all one letter', 'a'.repeat(64)],
    ['repeated short pattern', '0123456789abcdef'.repeat(4)],
    ['repeated pair', 'ab'.repeat(32)],
    ['marker text', 'TODO'],
    ['too short', 'abc123'],
    ['upper case', 'CC324AF070C2ECBFD324A30884D2F951A7FF756ABA85CB811A6EC436933BB046'],
  ])('rejects a placeholder or malformed sha256 (%s)', (_label, sha256) => {
    const result = validateRegistry(withModel({ sha256 }));
    expect(result.ok).toBe(false);
    expect(result.errors.join('\n')).toMatch(/sha256/);
  });

  it('isPlaceholderHash flags fake hashes and passes real ones', () => {
    expect(isPlaceholderHash('0'.repeat(64))).toBe(true);
    expect(isPlaceholderHash('deadbeef'.repeat(8))).toBe(true);
    expect(isPlaceholderHash('cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046')).toBe(false);
  });

  it('rejects a missing required field', () => {
    for (const key of REQUIRED) {
      const json = raw();
      delete json.models[0][key];
      const result = validateRegistry(json);
      expect(result.ok, key).toBe(false);
      expect(result.errors.join('\n')).toContain(key);
    }
  });

  it('rejects non-HTTPS and non-Hugging Face URLs', () => {
    expect(validateRegistry(withModel({ url: 'http://huggingface.co/Qwen/x/resolve/main/x.gguf' })).ok).toBe(false);
    expect(validateRegistry(withModel({ url: 'https://example.com/x.gguf' })).ok).toBe(false);
  });

  it('rejects bad numbers, duplicate ids and a missing or doubled default', () => {
    expect(validateRegistry(withModel({ sizeBytes: 0 })).ok).toBe(false);
    expect(validateRegistry(withModel({ minRamMb: -1 })).ok).toBe(false);
    expect(validateRegistry(withModel({ contextLength: 1.5 })).ok).toBe(false);

    const dup = raw();
    dup.models[1].id = dup.models[0].id;
    expect(validateRegistry(dup).ok).toBe(false);

    const none = raw();
    for (const m of none.models) m.default = false;
    expect(validateRegistry(none).ok).toBe(false);

    const two = raw();
    for (const m of two.models) m.default = true;
    expect(validateRegistry(two).ok).toBe(false);
  });

  it('rejects something that is not a registry', () => {
    expect(validateRegistry(null).ok).toBe(false);
    expect(validateRegistry({ models: [] }).ok).toBe(false);
  });

  it('allows http fixture URLs only when asked (tests)', () => {
    const json = withModel({ url: 'http://127.0.0.1:1234/m.gguf' });
    expect(validateRegistry(json).ok).toBe(false);
    expect(validateRegistry(json, { allowInsecureHttp: true, requireHuggingFace: false }).ok).toBe(true);
  });
});
