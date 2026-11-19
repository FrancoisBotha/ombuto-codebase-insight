import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createApiKeyStore,
  KEY_PROVIDERS,
  API_KEY_FILE_NAME,
} from '../../../src/main/settings/apiKeyStore.js';

/** A reversible fake of Electron's safeStorage: "enc:" + reversed text. */
function makeSafeStorage({ available = true } = {}) {
  const calls = { encrypt: [], decrypt: [] };
  return {
    calls,
    available,
    isEncryptionAvailable() {
      return this.available;
    },
    encryptString(plain) {
      calls.encrypt.push(plain);
      return Buffer.from(`enc:${[...plain].reverse().join('')}`, 'utf8');
    },
    decryptString(buf) {
      calls.decrypt.push(buf);
      const text = Buffer.from(buf).toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
      return [...text.slice(4)].reverse().join('');
    },
  };
}

describe('apiKeyStore', () => {
  let dir;
  let filePath;
  let safeStorage;
  let store;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-keys-'));
    filePath = path.join(dir, API_KEY_FILE_NAME);
    safeStorage = makeSafeStorage();
    store = createApiKeyStore({ safeStorage, filePath });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('supports openrouter, anthropic and openai', () => {
    expect([...KEY_PROVIDERS].sort()).toEqual(['anthropic', 'openai', 'openrouter']);
  });

  it('starts with no keys set', () => {
    for (const p of KEY_PROVIDERS) expect(store.hasKey(p)).toBe(false);
    expect(store.getKey('openai')).toBeNull();
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it('setKey encrypts with safeStorage and stores only ciphertext on disk', () => {
    store.setKey('openrouter', 'sk-or-secret-123');
    expect(safeStorage.calls.encrypt).toEqual(['sk-or-secret-123']);
    expect(store.hasKey('openrouter')).toBe(true);
    expect(store.getKey('openrouter')).toBe('sk-or-secret-123');

    const raw = fs.readFileSync(filePath, 'utf8');
    expect(raw).not.toContain('sk-or-secret-123');
    const parsed = JSON.parse(raw);
    expect(Object.keys(parsed.keys)).toEqual(['openrouter']);
  });

  it('keys persist across store instances', () => {
    store.setKey('anthropic', 'sk-ant-xyz');
    const reopened = createApiKeyStore({ safeStorage, filePath });
    expect(reopened.hasKey('anthropic')).toBe(true);
    expect(reopened.getKey('anthropic')).toBe('sk-ant-xyz');
  });

  it('replacing a key overwrites the old ciphertext', () => {
    store.setKey('openai', 'sk-old-key');
    const before = JSON.parse(fs.readFileSync(filePath, 'utf8')).keys.openai;
    store.setKey('openai', 'sk-new-key');
    const after = JSON.parse(fs.readFileSync(filePath, 'utf8')).keys.openai;
    expect(after).not.toEqual(before);
    expect(store.getKey('openai')).toBe('sk-new-key');
    expect(store.hasKey('openai')).toBe(true);
    const raw = fs.readFileSync(filePath, 'utf8');
    expect(raw).not.toContain(before);
  });

  it('removeKey deletes the ciphertext and hasKey reflects it', () => {
    store.setKey('openai', 'sk-a');
    store.setKey('anthropic', 'sk-b');
    store.removeKey('openai');
    expect(store.hasKey('openai')).toBe(false);
    expect(store.getKey('openai')).toBeNull();
    expect(store.hasKey('anthropic')).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(parsed.keys.openai).toBeUndefined();
    // removing an absent key is a no-op
    expect(() => store.removeKey('openai')).not.toThrow();
  });

  it('refuses to store when encryption is unavailable, writing nothing', () => {
    safeStorage.available = false;
    expect(() => store.setKey('openrouter', 'sk-plain')).toThrow(/encryption is not available/i);
    expect(safeStorage.calls.encrypt).toEqual([]);
    expect(fs.existsSync(filePath)).toBe(false);
    expect(store.hasKey('openrouter')).toBe(false);
  });

  it('the refusal error does not include the key', () => {
    safeStorage.available = false;
    try {
      store.setKey('openrouter', 'sk-plain-should-not-leak');
      throw new Error('expected throw');
    } catch (err) {
      expect(String(err.message)).not.toContain('sk-plain-should-not-leak');
      expect(err.code).toBe('ENCRYPTION_UNAVAILABLE');
    }
  });

  it('rejects unknown providers and empty keys', () => {
    expect(() => store.setKey('ollama', 'x')).toThrow(TypeError);
    expect(() => store.hasKey('nope')).toThrow(TypeError);
    expect(() => store.setKey('openai', '')).toThrow(TypeError);
    expect(() => store.setKey('openai', '   ')).toThrow(TypeError);
    expect(() => store.setKey('openai', 42)).toThrow(TypeError);
  });

  it('trims surrounding whitespace from pasted keys', () => {
    store.setKey('openai', '  sk-trim  \n');
    expect(store.getKey('openai')).toBe('sk-trim');
  });

  it('status API returns only booleans', () => {
    store.setKey('anthropic', 'sk-ant-status');
    const status = store.getStatus();
    expect(status).toEqual({ openrouter: false, anthropic: true, openai: false });
    for (const v of Object.values(status)) expect(typeof v).toBe('boolean');
    expect(JSON.stringify(status)).not.toContain('sk-ant');
  });

  it('setKey and removeKey return booleans, never the key or ciphertext', () => {
    expect(store.setKey('openai', 'sk-ret')).toBe(true);
    expect(store.removeKey('openai')).toBe(false);
  });

  it('a corrupt key file reads as no keys', () => {
    fs.writeFileSync(filePath, '{not json');
    expect(store.hasKey('openai')).toBe(false);
    store.setKey('openai', 'sk-recover');
    expect(store.getKey('openai')).toBe('sk-recover');
  });

  it('requires a safeStorage and filePath', () => {
    expect(() => createApiKeyStore({ filePath })).toThrow(TypeError);
    expect(() => createApiKeyStore({ safeStorage })).toThrow(TypeError);
  });
});
