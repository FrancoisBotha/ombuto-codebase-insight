// API key store for the remote AI providers (epic 11 GUARD-002, FR-070 /
// NFR-020). Keys are encrypted with Electron `safeStorage` and the ciphertext
// is kept in a dedicated JSON file in userData (`api-keys.json`), separate
// from electron-store settings and the database. Plaintext keys exist only in
// memory in the main process: `getKey` decrypts at request time and is for
// main-process callers only — never expose it over IPC. The renderer-facing
// status API (`hasKey`, `getStatus`) returns booleans only. Nothing here logs.
//
// `createApiKeyStore` takes the safeStorage object and file path so unit
// tests can stub both; `openApiKeyStore` wires Electron's real ones.
import fs from 'node:fs';
import path from 'node:path';

/** Remote providers that take an API key. */
export const KEY_PROVIDERS = Object.freeze(['openrouter', 'anthropic', 'openai']);

/** The dedicated ciphertext file in userData. */
export const API_KEY_FILE_NAME = 'api-keys.json';

const FILE_VERSION = 1;

function assertProvider(provider) {
  if (!KEY_PROVIDERS.includes(provider)) {
    throw new TypeError(`API key provider must be one of ${KEY_PROVIDERS.join(', ')}`);
  }
}

/**
 * @param {object} options
 * @param {{isEncryptionAvailable: Function, encryptString: Function, decryptString: Function}} options.safeStorage
 * @param {string} options.filePath  absolute path of the ciphertext file
 */
export function createApiKeyStore({ safeStorage, filePath } = {}) {
  if (
    !safeStorage ||
    typeof safeStorage.isEncryptionAvailable !== 'function' ||
    typeof safeStorage.encryptString !== 'function' ||
    typeof safeStorage.decryptString !== 'function'
  ) {
    throw new TypeError('createApiKeyStore needs a safeStorage with isEncryptionAvailable, encryptString and decryptString');
  }
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new TypeError('createApiKeyStore needs an absolute filePath');
  }

  /** provider -> base64 ciphertext. A missing or corrupt file reads as empty. */
  function readAll() {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return {};
    }
    const keys = parsed && typeof parsed === 'object' ? parsed.keys : null;
    if (!keys || typeof keys !== 'object') return {};
    const out = {};
    for (const p of KEY_PROVIDERS) {
      if (typeof keys[p] === 'string' && keys[p] !== '') out[p] = keys[p];
    }
    return out;
  }

  /** Writes atomically (temp file + rename), owner-only where the OS honours it. */
  function writeAll(keys) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: FILE_VERSION, keys }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  return {
    /**
     * Encrypts and stores the key, replacing any previous one. Refuses (and
     * stores nothing) when OS encryption is unavailable. Returns true.
     */
    setKey(provider, key) {
      assertProvider(provider);
      if (typeof key !== 'string' || key.trim() === '') {
        throw new TypeError('API key must be a non-empty string');
      }
      if (!safeStorage.isEncryptionAvailable()) {
        const err = new Error(
          'Cannot store the API key: OS encryption is not available on this system, and keys are never stored as plaintext.',
        );
        err.code = 'ENCRYPTION_UNAVAILABLE';
        throw err;
      }
      const ciphertext = Buffer.from(safeStorage.encryptString(key.trim())).toString('base64');
      const keys = readAll();
      keys[provider] = ciphertext;
      writeAll(keys);
      return true;
    },

    /** Deletes the stored ciphertext (no-op when absent). Returns false (key not set). */
    removeKey(provider) {
      assertProvider(provider);
      const keys = readAll();
      if (provider in keys) {
        delete keys[provider];
        writeAll(keys);
      }
      return false;
    },

    /** True when a key is stored for the provider. */
    hasKey(provider) {
      assertProvider(provider);
      return provider in readAll();
    },

    /** { openrouter, anthropic, openai } booleans — the renderer-safe status. */
    getStatus() {
      const keys = readAll();
      return Object.fromEntries(KEY_PROVIDERS.map((p) => [p, p in keys]));
    },

    /**
     * MAIN PROCESS ONLY. Decrypts the key at request time; null when unset.
     * Never send the result over IPC or write it anywhere.
     */
    getKey(provider) {
      assertProvider(provider);
      const ciphertext = readAll()[provider];
      if (!ciphertext) return null;
      return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'));
    },
  };
}

/**
 * Opens the key store in the Electron main process, using `safeStorage` and
 * `<userData>/api-keys.json`. Pass `filePath` to override the location.
 *
 * @param {object} [options]
 * @param {string} [options.filePath]
 */
export async function openApiKeyStore({ filePath } = {}) {
  const { app, safeStorage } = await import('electron');
  return createApiKeyStore({
    safeStorage,
    filePath: filePath ?? path.join(app.getPath('userData'), API_KEY_FILE_NAME),
  });
}
