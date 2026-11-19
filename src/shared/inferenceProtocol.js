// Message protocol between main (src/main/ai/inferenceClient.js) and the
// inference host utilityProcess (src/inference/host.js), epic 10 ASK-003.
//
// main → host   { type: 'request', op, id, ...payload }
//   op 'load'      { modelPath, options: { cpuOnly?, contextSize?, threads?, modelContextLength?, modelSizeBytes? } }
//   op 'generate'  { messages: [{ role: 'system'|'user'|'assistant', content }], format?, maxTokens?, temperature? }
//   op 'cancel'    { targetId }   the id of the generate request to stop
//   op 'unload'    {}
//   op 'status'    {}
//
// host → main
//   { type: 'ready', pid }                          once, when the host is listening
//   { type: 'token', id, text }                     streamed text for generate request `id`
//   { type: 'result', id, op, result }              a request finished
//   { type: 'error', id, op, code, message }        a request failed (id is null for unparseable requests)
//
// Every request has a unique string id; every reply echoes it. The host
// holds at most one model and runs at most one generation at a time.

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
  OOM: 'oom',
  HOST_EXITED: 'host_exited',
  HOST_START_FAILED: 'host_start_failed',
  DISPOSED: 'disposed',
});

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
