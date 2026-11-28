// Message protocol between main (src/main/ai/inferenceClient.js) and the
// inference host utilityProcess (src/inference/host.js), epic 10 ASK-003.
//
// main → host   { type: 'request', op, id, ...payload }
//   op 'load'      { modelPath, options: { cpuOnly?, contextSize?, threads?, modelContextLength?, modelSizeBytes? } }
//   op 'generate'  { messages: [{ role: 'system'|'user'|'assistant', content }], format?, maxTokens?, temperature?, tools? }
//                  tools (TOOLS-006): [{ name, description, parameters }]. With
//                  tools the host runs node-llama-cpp functions without handlers,
//                  messages may also hold assistant turns with toolCalls and
//                  { role: 'tool', toolCallId, content } results, and the result
//                  adds toolCalls: [{ id, name, arguments }].
//   op 'embed'     { texts: string[], modelPath, maxTokens?, options?: { cpuOnly?, contextSize?, threads? } }
//                  a batch of texts -> one vector each (epic 16 SEMRET-002). The
//                  host loads the embedding model at modelPath on demand, beside
//                  the chat model, and keeps it resident.
//   op 'cancel'    { targetId }   the id of the generate request to stop
//   op 'unload'    {}
//   op 'status'    {}
//
// host → main
//   { type: 'ready', pid }                          once, when the host is listening
//   { type: 'token', id, text }                     streamed text for generate request `id`
//   { type: 'result', id, op, result }              a request finished
//     embed result: { vectors: number[][] (unit length), dimensions, modelPath,
//                     tokens: number[], truncated, durationMs }
//   { type: 'error', id, op, code, message }        a request failed (id is null for unparseable requests)
//
// Every request has a unique string id; every reply echoes it. The host
// holds at most one chat model (plus one embedding model) and runs at most
// one generation at a time. Generate requests take priority over embed
// batches: a queued batch waits, and a running batch pauses between texts,
// while any generate is pending (embedding yields to Ask).

export const INFERENCE_MSG = Object.freeze({
  READY: 'ready',
  REQUEST: 'request',
  TOKEN: 'token',
  RESULT: 'result',
  ERROR: 'error',
});

export const INFERENCE_OP = Object.freeze({
  LOAD: 'load',
  GENERATE: 'generate',
  EMBED: 'embed',
  CANCEL: 'cancel',
  UNLOAD: 'unload',
  STATUS: 'status',
});

/** Error codes carried by `error` messages and InferenceError.code. */
export const INFERENCE_ERROR = Object.freeze({
  BAD_REQUEST: 'bad_request',
  NO_MODEL: 'no_model',
  BUSY: 'busy',
  LOAD_FAILED: 'load_failed',
  GENERATE_FAILED: 'generate_failed',
  EMBED_FAILED: 'embed_failed',
  OOM: 'oom',
  HOST_EXITED: 'host_exited',
  HOST_START_FAILED: 'host_start_failed',
  DISPOSED: 'disposed',
  // NPX-005: node-llama-cpp is neither in the app's node_modules nor installed
  // in <userData>/runtime (src/inference/llamaRuntime.js); load and embed
  // answer with it so the renderer can offer "Install local AI runtime".
  RUNTIME_MISSING: 'runtime_missing',
});

/**
 * Embedding defaults measured in SEMRET-001: a 2048-token context, and chunks
 * capped at 512 tokens before they are embedded.
 */
export const EMBED_DEFAULTS = Object.freeze({ contextSize: 2048, maxTokens: 512 });

const isFiniteNumber = (x) => typeof x === 'number' && Number.isFinite(x);

/** True for an embed request payload: `texts` is an array of strings and `modelPath` a non-empty string. */
export function isEmbedRequest(msg) {
  return (
    msg !== null &&
    typeof msg === 'object' &&
    Array.isArray(msg.texts) &&
    msg.texts.every((t) => typeof t === 'string') &&
    typeof msg.modelPath === 'string' &&
    msg.modelPath !== ''
  );
}

/** True for an embed result: every vector is `dimensions` finite numbers long. */
export function isEmbedResult(result) {
  if (result === null || typeof result !== 'object') return false;
  if (!Number.isSafeInteger(result.dimensions) || result.dimensions <= 0 || !Array.isArray(result.vectors)) return false;
  return result.vectors.every(
    (v) => v != null && typeof v.length === 'number' && v.length === result.dimensions && Array.prototype.every.call(v, isFiniteNumber),
  );
}

/** The host's entry file, relative to the repo / app root. */
export const INFERENCE_HOST_ENTRY = 'src/inference/host.js';

const OOM_PATTERN = /out of memory|failed to allocate|could not allocate|cannot allocate|insufficient memory|bad_alloc|\bOOM\b|ErrorOutOfDeviceMemory|not enough memory/i;

/** True when an error message from llama.cpp / node-llama-cpp means memory ran out. */
export function isOutOfMemoryMessage(message) {
  return typeof message === 'string' && OOM_PATTERN.test(message);
}

/** Electron hands over the message itself; a MessageEvent-shaped `{ data }` is tolerated too. */
export function unwrapMessage(raw) {
  if (raw && typeof raw === 'object' && typeof raw.type === 'string') return raw;
  const data = raw?.data;
  return data && typeof data === 'object' ? data : null;
}
