// Context size and thread count for the embedded runtime, derived from free
// RAM and physical cores (epic 10 FR-099, ASK-003). Pure, so it is unit
// tested without a model. Modelled on Ombuto Cabinet's resource crate
// (core/crates/resource/src/lib.rs), adjusted for the ASK-001 measurements.
//
// Threads: one physical core is left free on 4+ core machines, so a long
// generation never starves main and the renderer; smaller machines use every
// core. (ASK-001 measured CPU speed with all 8 physical cores; 7 of 8 costs
// little and keeps the UI responsive.)
//
// Context: free RAM minus the model weights and a fixed headroom, divided by a
// conservative KV-cache cost per token, rounded down to a multiple of 1024 and
// clamped to [MIN_CONTEXT_SIZE, MAX_CONTEXT_SIZE]. The ceiling is enough for
// the 3,000-token snippet budget (NFR-028) plus the question and the answer.

export const MIN_CONTEXT_SIZE = 2048;
export const MAX_CONTEXT_SIZE = 8192;
/** A Q4 model with an f16 KV cache: Qwen2.5-Coder 3B needs ~36 KiB/token, 7B ~56 KiB; 64 KiB covers both plus scratch. */
export const KV_BYTES_PER_TOKEN = 64 * 1024;
/** RAM kept free for the OS, main, the renderer and llama.cpp's compute buffers. */
export const HEADROOM_BYTES = 1024 ** 3;

/** @param {number} physicalCores */
export function deriveThreads(physicalCores) {
  const cores = Number.isFinite(physicalCores) ? Math.floor(physicalCores) : 0;
  if (cores <= 0) return 1;
  return cores >= 4 ? cores - 1 : cores;
}

/**
 * @param {object} input
 * @param {number} input.freeMemBytes         free RAM before the model is loaded
 * @param {number} input.physicalCores
 * @param {number} [input.modelSizeBytes]     size of the GGUF file
 * @param {number} [input.modelContextLength] the model's trained context (registry contextLength)
 * @param {number} [input.requestedContextSize] an explicit upper bound
 * @param {number} [input.threads]            an explicit thread count, used as is
 * @returns {{contextSize: number, threads: number, memoryLimited: boolean}}
 */
export function deriveRuntimeConfig({
  freeMemBytes,
  physicalCores,
  modelSizeBytes = 0,
  modelContextLength,
  requestedContextSize,
  threads,
} = {}) {
  const free = Number.isFinite(freeMemBytes) ? freeMemBytes : 0;
  const available = free - (Number.isFinite(modelSizeBytes) ? modelSizeBytes : 0) - HEADROOM_BYTES;
  const fitTokens = Math.max(0, Math.floor(available / KV_BYTES_PER_TOKEN));
  const fitRounded = Math.floor(fitTokens / 1024) * 1024;

  let ceiling = MAX_CONTEXT_SIZE;
  if (Number.isFinite(modelContextLength) && modelContextLength > 0) ceiling = Math.min(ceiling, modelContextLength);
  if (Number.isFinite(requestedContextSize) && requestedContextSize > 0) {
    ceiling = Math.min(ceiling, Math.floor(requestedContextSize));
  }
  const floor = Math.min(MIN_CONTEXT_SIZE, ceiling);
  const contextSize = Math.max(floor, Math.min(ceiling, fitRounded));

  return {
    contextSize,
    threads: Number.isFinite(threads) && threads >= 1 ? Math.floor(threads) : deriveThreads(physicalCores),
    memoryLimited: fitTokens < MIN_CONTEXT_SIZE,
  };
}
