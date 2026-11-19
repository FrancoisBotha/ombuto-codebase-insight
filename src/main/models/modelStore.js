// Model store (epic 10, ASK-002): the active model id and per-model state for
// the registry's models. The active id and the "verified" records live in
// electron-store; the model files live in <userData>/models/.
//
// State per model:
//   downloading     the downloader has a transfer running for it
//   ready           the file exists and matches the size, SHA-256 and mtime
//                   recorded when it was last verified
//   corrupt         the file exists but was never verified against the
//                   current registry hash, or changed since
//   not_downloaded  no model file (a resumable .partial may exist)
//
// Embedding models (epic 16 SEMRET-002) share the download, verify and
// delete paths, but are kept apart from the chat models: listModels() (the
// chat model pickers) lists chat models only, listEmbeddingModels() and
// getEmbeddingModel() the embedding models, and only a chat model can be the
// active model.
//
// `createModelStore` takes any object with `get`/`set` so unit tests can use
// an in-memory store; `openModelStore` wires the real electron-store.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  MODEL_KIND,
  findChatModel,
  findModel,
  getDefaultEmbeddingModel,
  getDefaultModel,
  loadRegistry,
  modelFilename,
} from './modelRegistry.js';

const KEY = 'models';

export const MODEL_STATE = Object.freeze({
  NOT_DOWNLOADED: 'not_downloaded',
  DOWNLOADING: 'downloading',
  READY: 'ready',
  CORRUPT: 'corrupt',
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const statOrNull = (file) => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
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
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 * @param {string} options.modelsDir
 * @param {object} [options.registry]    defaults to the downloader's, else the bundled registry
 * @param {object} [options.downloader]  from createModelDownloader; needed for download() and the downloading state
 */
export function createModelStore({ store, modelsDir, registry, downloader } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createModelStore needs a store with get(key, default) and set(key, value)');
  }
  if (typeof modelsDir !== 'string' || modelsDir === '') {
    throw new TypeError('createModelStore needs a modelsDir');
  }
  const models = registry ?? downloader?.registry ?? loadRegistry();

  const readAll = () => {
    const value = store.get(KEY, {});
    if (!isPlainObject(value)) return { activeModelId: null, verified: {} };
    return {
      activeModelId: typeof value.activeModelId === 'string' ? value.activeModelId : null,
      verified: isPlainObject(value.verified) ? { ...value.verified } : {},
    };
  };
  const writeAll = (patch) => store.set(KEY, { ...readAll(), ...patch });

  const requireModel = (modelId) => {
    const model = findModel(models, modelId);
    if (!model) throw new TypeError(`Unknown model "${modelId}"`);
    return model;
  };

  const filesFor = (model) => {
    const file = path.join(modelsDir, modelFilename(model));
    return { file, partial: `${file}.partial` };
  };

  const recordVerified = (model, stat) => {
    const { verified } = readAll();
    verified[model.id] = { sha256: model.sha256, sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
    writeAll({ verified });
  };

  const forgetVerified = (modelId) => {
    const { verified } = readAll();
    if (!Object.hasOwn(verified, modelId)) return;
    delete verified[modelId];
    writeAll({ verified });
  };

  const stateOf = (model) => {
    if (downloader?.isDownloading(model.id)) return MODEL_STATE.DOWNLOADING;
    const stat = statOrNull(filesFor(model).file);
    if (!stat) return MODEL_STATE.NOT_DOWNLOADED;
    const record = readAll().verified[model.id];
    const matches =
      isPlainObject(record) &&
      record.sha256 === model.sha256 &&
      stat.size === model.sizeBytes &&
      record.sizeBytes === stat.size &&
      record.mtimeMs === stat.mtimeMs;
    return matches ? MODEL_STATE.READY : MODEL_STATE.CORRUPT;
  };

  const rowFor = (model, extra) => {
    const { file, partial } = filesFor(model);
    const state = stateOf(model);
    const downloadedBytes = statOrNull(file)?.size ?? statOrNull(partial)?.size ?? 0;
    return { ...model, state, downloadedBytes, ...extra };
  };

  return {
    registry: models,

    /** The persisted active chat model, or the registry default when unset or no longer listed. */
    getActiveModelId() {
      const { activeModelId } = readAll();
      return activeModelId && findChatModel(models, activeModelId) ? activeModelId : getDefaultModel(models).id;
    },

    /** Makes a chat model the active one; an embedding model is refused. */
    setActiveModelId(modelId) {
      const model = requireModel(modelId);
      if (model.kind === MODEL_KIND.EMBEDDING) throw new TypeError(`"${modelId}" is an embedding model, not a chat model`);
      writeAll({ activeModelId: modelId });
      return modelId;
    },

    /** One of MODEL_STATE. Throws for an id that is not in the registry. */
    getState(modelId) {
      return stateOf(requireModel(modelId));
    },

    /** Every chat model with its state, bytes on disk and whether it is active. Embedding models are not listed. */
    listModels() {
      const activeId = this.getActiveModelId();
      return models.models.map((model) => rowFor(model, { active: model.id === activeId }));
    },

    /** Every embedding model with its state, bytes on disk and whether it is the one in use (the default). */
    listEmbeddingModels() {
      const inUse = getDefaultEmbeddingModel(models)?.id ?? null;
      return (models.embeddingModels ?? []).map((model) => rowFor(model, { active: model.id === inUse }));
    },

    /** The embedding model in use with its state and local file path, or null when the registry lists none. */
    getEmbeddingModel() {
      const model = getDefaultEmbeddingModel(models);
      return model ? rowFor(model, { active: true, path: filesFor(model).file }) : null;
    },

    /** Downloads through the downloader and records the file as verified on success. */
    async download(modelId, options) {
      const model = requireModel(modelId);
      if (!downloader) throw new TypeError('modelStore.download needs a downloader');
      const result = await downloader.download(model.id, options);
      if (result.ok) {
        const stat = statOrNull(result.path);
        if (stat) recordVerified(model, stat);
      } else {
        forgetVerified(model.id);
      }
      return result;
    },

    cancel(modelId) {
      requireModel(modelId);
      return downloader ? downloader.cancel(modelId) : false;
    },

    /** Re-hashes the file on disk and returns the resulting state. */
    async verify(modelId) {
      const model = requireModel(modelId);
      const { file } = filesFor(model);
      const stat = statOrNull(file);
      if (!stat) {
        forgetVerified(model.id);
        return stateOf(model);
      }
      const actual = await hashFile(file);
      if (actual === model.sha256 && stat.size === model.sizeBytes) recordVerified(model, stat);
      else forgetVerified(model.id);
      return stateOf(model);
    },

    /** Cancels any running download, then removes the model file and its .partial. */
    async delete(modelId) {
      const model = requireModel(modelId);
      if (downloader?.isDownloading(model.id)) {
        downloader.cancel(model.id);
        await downloader.whenSettled(model.id);
      }
      const { file, partial } = filesFor(model);
      await fs.promises.rm(file, { force: true });
      await fs.promises.rm(partial, { force: true });
      forgetVerified(model.id);
      return { ok: true, modelId: model.id };
    },
  };
}

/**
 * Opens the persistent model store backed by electron-store. In the Electron
 * main process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests) pass an absolute `cwd`.
 *
 * @param {object} options
 * @param {string} options.modelsDir   <userData>/models in the app
 * @param {string} [options.cwd]
 * @param {string} [options.name]      file name without extension (default 'models')
 * @param {object} [options.registry]
 * @param {object} [options.downloader]
 */
export async function openModelStore({ cwd, name = 'models', modelsDir, registry, downloader } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [KEY]: { activeModelId: null, verified: {} } },
  });
  return createModelStore({ store, modelsDir, registry, downloader });
}
