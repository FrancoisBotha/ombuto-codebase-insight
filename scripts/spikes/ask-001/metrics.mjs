// ASK-001 spike: metric maths shared by the inference host and the bench.

/**
 * Turn generation timestamps into the numbers the spike records.
 * tokensPerSec is the decode rate after the first token, so prompt
 * processing (which dominates time to first token) does not dilute it.
 */
export function summariseGeneration({ startMs, firstTokenMs, endMs, genTokens, promptTokens }) {
  const ttftMs = firstTokenMs == null ? null : firstTokenMs - startMs;
  const decodeMs = firstTokenMs == null ? 0 : endMs - firstTokenMs;
  const tokensPerSec = genTokens > 1 && decodeMs > 0 ? (genTokens - 1) / (decodeMs / 1000) : null;
  const promptTokensPerSec = ttftMs ? promptTokens / (ttftMs / 1000) : null;
  return { promptTokens, genTokens, ttftMs, tokensPerSec, promptTokensPerSec, totalMs: endMs - startMs };
}

/** Keeps the highest value `read()` returned across `sample()` calls. */
export function createPeakSampler(read) {
  let peak = 0;
  return {
    sample() {
      const v = read();
      if (v > peak) peak = v;
      return v;
    },
    peak: () => peak,
  };
}
