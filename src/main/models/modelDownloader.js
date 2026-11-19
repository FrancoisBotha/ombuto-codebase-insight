// Resumable, SHA-256-verified model downloader (epic 10, ASK-002). Node port
// of Ombuto Cabinet's downloader (core/crates/models/src/downloader.rs).
//
// - Bytes go to `<modelsDir>/<filename>.partial`; the real file name only
//   appears after the SHA-256 check passes, so a half-written or tampered file
//   is never loaded.
// - An existing .partial is resumed with `Range: bytes=<size>-`. A server that
//   answers 200 (ignores Range) or 416 restarts the download from byte 0.
// - Cancel (cancel(id) or an AbortSignal) stops the transfer and keeps the
//   .partial so the next download resumes.
// - A checksum mismatch deletes the file and returns a readable error.
// - Only models in the registry can be downloaded, by id or by exact registry
//   URL (NFR-027). Redirects (Hugging Face → CDN) must stay on HTTPS.
//
// download() never throws; it resolves `{ ok: true, modelId, path }` or
// `{ ok: false, modelId, code, error }`, where code is one of DOWNLOAD_ERROR.

import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertRegistry, findModel, findModelByUrl, loadRegistry, modelFilename } from './modelRegistry.js';

export const DOWNLOAD_ERROR = Object.freeze({
  UNKNOWN_MODEL: 'UNKNOWN_MODEL',
  NOT_IN_REGISTRY: 'NOT_IN_REGISTRY',
  ALREADY_DOWNLOADING: 'ALREADY_DOWNLOADING',
  CANCELLED: 'CANCELLED',
  HTTP_ERROR: 'HTTP_ERROR',
  INSECURE_REDIRECT: 'INSECURE_REDIRECT',
  NETWORK_ERROR: 'NETWORK_ERROR',
  CHECKSUM_MISMATCH: 'CHECKSUM_MISMATCH',
});

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class DownloadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const fileSize = (file) => {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
};

const removeFile = async (file) => {
  await fs.promises.rm(file, { force: true });
};

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), async function* (source) {
    for await (const chunk of source) hash.update(chunk);
  });
  return hash.digest('hex');
}

/**
 * @param {object} options
 * @param {string} options.modelsDir             where models are stored (<userData>/models in the app)
 * @param {object} [options.registry]            parsed registry; defaults to the bundled one
 * @param {boolean} [options.allowInsecureHttp]  tests only: allow http:// (local fixture server)
 * @param {number} [options.maxRedirects]
 * @param {number} [options.progressIntervalMs]  minimum gap between progress events
 * @param {number} [options.idleTimeoutMs]       abort when the socket is idle this long
 */
export function createModelDownloader({
  registry,
  modelsDir,
  allowInsecureHttp = false,
  maxRedirects = 5,
  progressIntervalMs = 100,
  idleTimeoutMs = 60_000,
} = {}) {
  if (typeof modelsDir !== 'string' || modelsDir === '') {
    throw new TypeError('createModelDownloader needs a modelsDir');
  }
  const models = registry === undefined ? loadRegistry() : assertRegistry(registry, { allowInsecureHttp });
  const emitter = new EventEmitter();
  /** @type {Map<string, { controller: AbortController, promise: Promise<object> }>} */
  const active = new Map();

  const paths = (modelId) => {
    const model = findModel(models, modelId);
    if (!model) throw new TypeError(`Unknown model "${modelId}"`);
    const file = path.join(modelsDir, modelFilename(model));
    return { file, partial: `${file}.partial` };
  };

  const allowedProtocol = (url) => url.protocol === 'https:' || (allowInsecureHttp && url.protocol === 'http:');

  /** GET `url`, following redirects; resolves the final response (any status). */
  function get(url, headers, signal, redirectsLeft = maxRedirects) {
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      const lib = target.protocol === 'https:' ? https : http;
      const req = lib.get(target, { headers: { 'user-agent': 'ombuto-codebase-insight', ...headers }, signal });
      req.setTimeout(idleTimeoutMs, () => req.destroy(new DownloadError(DOWNLOAD_ERROR.NETWORK_ERROR, 'The connection timed out')));
      req.on('error', reject);
      req.on('response', (res) => {
        if (REDIRECT_STATUSES.has(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new DownloadError(DOWNLOAD_ERROR.NETWORK_ERROR, 'Too many redirects'));
            return;
          }
          const next = new URL(res.headers.location, target);
          if (!allowedProtocol(next)) {
            reject(new DownloadError(DOWNLOAD_ERROR.INSECURE_REDIRECT, `Refused a redirect to a non-HTTPS URL (${next.origin})`));
            return;
          }
          get(next, headers, signal, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        resolve(res);
      });
    });
  }

  async function transfer(model, { file, partial }, signal, onProgress) {
    await fs.promises.mkdir(modelsDir, { recursive: true });
    const total = model.sizeBytes;

    let offset = fileSize(partial);
    if (offset > total) {
      await removeFile(partial);
      offset = 0;
    }

    let res = await get(model.url, offset > 0 ? { range: `bytes=${offset}-` } : {}, signal);
    const restart = async () => {
      res.resume();
      await removeFile(partial);
      offset = 0;
      res = await get(model.url, {}, signal);
    };

    if (offset > 0) {
      if (res.statusCode === 416) await restart();
      else if (res.statusCode === 200) offset = 0; // server ignored Range: overwrite from byte 0
      else if (res.statusCode === 206) {
        const start = /^bytes (\d+)-/.exec(res.headers['content-range'] ?? '');
        if (!start || Number(start[1]) !== offset) await restart();
      }
    }
    if (res.statusCode !== 200 && res.statusCode !== 206) {
      res.resume();
      throw new DownloadError(
        DOWNLOAD_ERROR.HTTP_ERROR,
        `Download of ${model.name} failed: the server answered HTTP ${res.statusCode}${res.statusMessage ? ` ${res.statusMessage}` : ''}`,
      );
    }

    let received = offset;
    let lastEmit = 0;
    const progress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < progressIntervalMs) return;
      lastEmit = now;
      const event = { modelId: model.id, receivedBytes: received, totalBytes: total };
      emitter.emit('progress', event);
      onProgress?.(event);
    };
    progress(true);

    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        progress(received >= total);
        callback(null, chunk);
      },
    });
    const out = fs.createWriteStream(partial, { flags: offset > 0 ? 'a' : 'w' });
    try {
      await pipeline(res, counter, out, { signal });
    } finally {
      // Make sure the handle is released before anyone deletes or resumes the file.
      if (!out.closed) await new Promise((resolve) => out.once('close', resolve).destroy());
    }
    if (received !== total) progress(true);
    if (signal.aborted) throw signal.reason;

    const actual = await hashFile(partial);
    if (actual !== model.sha256) {
      await removeFile(partial);
      throw new DownloadError(
        DOWNLOAD_ERROR.CHECKSUM_MISMATCH,
        `The download of ${model.name} failed its SHA-256 check (expected ${model.sha256}, got ${actual}). ` +
          'The file was deleted; download it again.',
      );
    }
    if (signal.aborted) throw signal.reason;
    await fs.promises.rename(partial, file);
    return file;
  }

  function toFailure(model, err, signal) {
    if (err instanceof DownloadError) return { ok: false, modelId: model.id, code: err.code, error: err.message };
    if (signal.aborted || err?.name === 'AbortError') {
      return { ok: false, modelId: model.id, code: DOWNLOAD_ERROR.CANCELLED, error: `Download of ${model.name} was cancelled` };
    }
    return {
      ok: false,
      modelId: model.id,
      code: DOWNLOAD_ERROR.NETWORK_ERROR,
      error: `Download of ${model.name} failed: ${err?.message ?? String(err)}`,
    };
  }

  /**
   * Downloads a registry model by id.
   * @param {string} modelId
   * @param {{ onProgress?: (event: {modelId: string, receivedBytes: number, totalBytes: number}) => void, signal?: AbortSignal }} [options]
   */
  function download(modelId, { onProgress, signal } = {}) {
    const model = findModel(models, modelId);
    if (!model) {
      return Promise.resolve({
        ok: false,
        modelId,
        code: DOWNLOAD_ERROR.UNKNOWN_MODEL,
        error: `"${modelId}" is not a model in the registry`,
      });
    }
    if (active.has(model.id)) {
      return Promise.resolve({
        ok: false,
        modelId: model.id,
        code: DOWNLOAD_ERROR.ALREADY_DOWNLOADING,
        error: `${model.name} is already downloading`,
      });
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onExternalAbort, { once: true });

    const promise = transfer(model, paths(model.id), controller.signal, onProgress)
      .then((file) => ({ ok: true, modelId: model.id, path: file }))
      .catch((err) => toFailure(model, err, controller.signal))
      .finally(() => {
        signal?.removeEventListener('abort', onExternalAbort);
        active.delete(model.id);
      });
    active.set(model.id, { controller, promise });
    return promise;
  }

  /** Downloads by URL; anything that is not exactly a registry URL is refused (NFR-027). */
  function downloadUrl(url, options) {
    const model = findModelByUrl(models, url);
    if (!model) {
      return Promise.resolve({
        ok: false,
        modelId: null,
        code: DOWNLOAD_ERROR.NOT_IN_REGISTRY,
        error: `Refused to download ${url}: only models listed in the bundled registry can be downloaded`,
      });
    }
    return download(model.id, options);
  }

  return {
    registry: models,
    paths,
    download,
    downloadUrl,
    /** Cancels a running download; true when there was one. The .partial is kept. */
    cancel(modelId) {
      const entry = active.get(modelId);
      if (!entry) return false;
      entry.controller.abort();
      return true;
    },
    isDownloading: (modelId) => active.has(modelId),
    /** Resolves when the model's running download (if any) has settled. */
    async whenSettled(modelId) {
      await active.get(modelId)?.promise;
    },
    on: (event, listener) => emitter.on(event, listener),
    off: (event, listener) => emitter.off(event, listener),
  };
}
