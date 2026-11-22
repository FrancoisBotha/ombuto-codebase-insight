// Curated local-model registry (epic 10, ASK-002). The registry ships with
// the app as resources/models/registry.json. It is the allow-list for model
// downloads (NFR-027): only its URLs are ever fetched, and every file is
// checked against its SHA-256 before it is used.
//
// Two kinds of model (epic 16 SEMRET-002):
//   models           chat models for Ask (kind 'chat', the default when absent).
//                    The chat model pickers list only these.
//   embeddingModels  embedding models for semantic retrieval (kind 'embedding',
//                    with `dimensions`). Optional; an empty list when absent.
// Ids, URLs and file names are unique across both lists, and both are on the
// download allow-list: findModel / findModelByUrl search both.
//
// A chat model may set `functionCalling: false` when it can't call tools
// reliably; the Embedded provider then reports tools unsupported (TOOLS-006).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REGISTRY_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../resources/models/registry.json',
);

export const MODEL_KIND = Object.freeze({ CHAT: 'chat', EMBEDDING: 'embedding' });

const SHA256_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isPositiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const isNonEmptyString = (value) => typeof value === 'string' && value.trim() !== '';

/**
 * True for strings that look like a stand-in rather than a real digest: few
 * distinct characters (all zeros, "aaaa…") or a short block repeated
 * ("deadbeef" × 8, "0123456789abcdef" × 4). Real SHA-256 digests have
 * neither property.
 */
export function isPlaceholderHash(hash) {
  if (typeof hash !== 'string') return true;
  const value = hash.toLowerCase();
  if (new Set(value).size < 8) return true;
  for (let period = 1; period <= 16; period++) {
    if (value.length % period !== 0) continue;
    if (value.slice(0, period).repeat(value.length / period) === value) return true;
  }
  return false;
}

/** The file name a model is stored under: `filename`, else the URL's last segment. */
export function modelFilename(model) {
  if (isNonEmptyString(model?.filename)) return model.filename;
  try {
    return decodeURIComponent(new URL(model.url).pathname.split('/').pop() ?? '');
  } catch {
    return '';
  }
}

function checkUrl(url, { allowInsecureHttp, requireHuggingFace }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'is not a valid URL';
  }
  if (parsed.protocol !== 'https:' && !(allowInsecureHttp && parsed.protocol === 'http:')) {
    return 'must use HTTPS';
  }
  if (requireHuggingFace && parsed.hostname !== 'huggingface.co') {
    return 'must be a huggingface.co URL';
  }
  if (parsed.username || parsed.password) return 'must not contain credentials';
  return null;
}

/**
 * Validates a parsed registry. `allowInsecureHttp` and `requireHuggingFace:
 * false` exist only for unit tests that point entries at a local fixture
 * server; the app uses the defaults.
 *
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateRegistry(json, { allowInsecureHttp = false, requireHuggingFace = !allowInsecureHttp } = {}) {
  const errors = [];
  if (!isPlainObject(json)) return { ok: false, errors: ['registry must be an object'] };
  if (!Array.isArray(json.models) || json.models.length === 0) {
    return { ok: false, errors: ['registry.models must be a non-empty array'] };
  }

  if (json.embeddingModels !== undefined && !Array.isArray(json.embeddingModels)) {
    return { ok: false, errors: ['registry.embeddingModels must be an array when present'] };
  }

  const ids = new Set();
  const urls = new Set();
  const filenames = new Set();
  let defaults = 0;
  let embeddingDefaults = 0;

  const checkModel = (list, kind) => (model, index) => {
    const at = `${list}[${index}]${isPlainObject(model) && isNonEmptyString(model.id) ? ` (${model.id})` : ''}`;
    if (!isPlainObject(model)) {
      errors.push(`${at} must be an object`);
      return;
    }

    if (!isNonEmptyString(model.id) || !ID_RE.test(model.id)) errors.push(`${at}.id must be a lower-case slug`);
    else if (ids.has(model.id)) errors.push(`${at}.id is duplicated`);
    else ids.add(model.id);

    if (!isNonEmptyString(model.name)) errors.push(`${at}.name is required`);

    if (!isNonEmptyString(model.url)) errors.push(`${at}.url is required`);
    else {
      const problem = checkUrl(model.url, { allowInsecureHttp, requireHuggingFace });
      if (problem) errors.push(`${at}.url ${problem}`);
      else if (urls.has(model.url)) errors.push(`${at}.url is duplicated`);
      else urls.add(model.url);
    }

    const filename = modelFilename(model);
    if (!FILENAME_RE.test(filename) || filename.includes('..')) errors.push(`${at}.filename is not a safe file name`);
    else if (filenames.has(filename.toLowerCase())) errors.push(`${at}.filename is duplicated`);
    else filenames.add(filename.toLowerCase());

    if (!isPositiveInt(model.sizeBytes)) errors.push(`${at}.sizeBytes must be a positive integer`);

    if (typeof model.sha256 !== 'string' || !SHA256_RE.test(model.sha256)) {
      errors.push(`${at}.sha256 must be 64 lower-case hex characters`);
    } else if (isPlaceholderHash(model.sha256)) {
      errors.push(`${at}.sha256 looks like a placeholder, not a real digest`);
    }

    if (!isNonEmptyString(model.licence)) errors.push(`${at}.licence is required`);
    if (!isPositiveInt(model.contextLength)) errors.push(`${at}.contextLength must be a positive integer`);

    if (model.default !== undefined && typeof model.default !== 'boolean') errors.push(`${at}.default must be a boolean`);
    if (model.functionCalling !== undefined && typeof model.functionCalling !== 'boolean') errors.push(`${at}.functionCalling must be a boolean`);

    if (kind === MODEL_KIND.CHAT) {
      if (model.kind !== undefined && model.kind !== MODEL_KIND.CHAT) errors.push(`${at}.kind must be 'chat' (embedding models go in embeddingModels)`);
      if (!isPositiveInt(model.minRamMb)) errors.push(`${at}.minRamMb must be a positive integer`);
      if (model.default === true) defaults += 1;
    } else {
      if (model.kind !== MODEL_KIND.EMBEDDING) errors.push(`${at}.kind must be 'embedding'`);
      if (!isPositiveInt(model.dimensions)) errors.push(`${at}.dimensions must be a positive integer`);
      if (model.minRamMb !== undefined && !isPositiveInt(model.minRamMb)) errors.push(`${at}.minRamMb must be a positive integer`);
      if (model.default === true) embeddingDefaults += 1;
    }
  };

  json.models.forEach(checkModel('models', MODEL_KIND.CHAT));
  (json.embeddingModels ?? []).forEach(checkModel('embeddingModels', MODEL_KIND.EMBEDDING));

  if (defaults !== 1) errors.push(`registry must mark exactly one model as default (found ${defaults})`);
  if (embeddingDefaults > 1) errors.push(`registry must mark at most one embedding model as default (found ${embeddingDefaults})`);
  return { ok: errors.length === 0, errors };
}

/**
 * Throws a TypeError listing every problem when `json` is not a valid
 * registry; otherwise returns a frozen copy.
 */
export function assertRegistry(json, options) {
  const { ok, errors } = validateRegistry(json, options);
  if (!ok) throw new TypeError(`Invalid model registry:\n- ${errors.join('\n- ')}`);
  const freeze = (kind) => (model) => Object.freeze({ ...model, kind, default: model.default === true });
  const models = json.models.map(freeze(MODEL_KIND.CHAT));
  const embeddingModels = (json.embeddingModels ?? []).map(freeze(MODEL_KIND.EMBEDDING));
  return Object.freeze({
    schemaVersion: json.schemaVersion ?? 1,
    models: Object.freeze(models),
    embeddingModels: Object.freeze(embeddingModels),
  });
}

/** Reads and validates the bundled registry (or `file`). */
export function loadRegistry(file = REGISTRY_PATH) {
  return assertRegistry(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** Every model of either kind (the download allow-list). */
export const allModels = (registry) => [...registry.models, ...(registry.embeddingModels ?? [])];

/** A chat or embedding model by id. */
export function findModel(registry, id) {
  return allModels(registry).find((model) => model.id === id) ?? null;
}

/** A chat model by id; null for embedding models. */
export function findChatModel(registry, id) {
  return registry.models.find((model) => model.id === id) ?? null;
}

/** An embedding model by id; null for chat models. */
export function findEmbeddingModel(registry, id) {
  return (registry.embeddingModels ?? []).find((model) => model.id === id) ?? null;
}

/** Exact match only: the allow-list is the literal URL set of the registry. */
export function findModelByUrl(registry, url) {
  return allModels(registry).find((model) => model.url === url) ?? null;
}

/** The default chat model. */
export function getDefaultModel(registry) {
  return registry.models.find((model) => model.default) ?? registry.models[0];
}

/** The default embedding model, else the first; null when the registry lists none. */
export function getDefaultEmbeddingModel(registry) {
  const list = registry.embeddingModels ?? [];
  return list.find((model) => model.default) ?? list[0] ?? null;
}
