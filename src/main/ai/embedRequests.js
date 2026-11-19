// Main's answer to the pipeline worker's embed requests (epic 16 SEMRET-004).
// The Embed code stage (src/worker/stages/embedCode.js) posts AI_REQUEST
// { kind: 'embed', modelId, texts } through the worker manager; this hands
// the batch to the inference host's embed message (inferenceClient.embed,
// SEMRET-002), which uses the downloaded embedding model and runs behind any
// Ask generation. The answer is { ok: true, vectors: number[][] } (plain
// arrays, so it crosses the worker port as-is) or { ok: false, error }; it
// never throws.

/** The worker AI_REQUEST kind this handler answers. */
export const EMBED_REQUEST_KIND = 'embed';

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

/**
 * @param {object} deps
 * @param {(texts: string[]) => Promise<ArrayLike<number>[]>} deps.embed  inferenceClient.embed
 */
export function createEmbedRequestHandler({ embed } = {}) {
  if (typeof embed !== 'function') throw new TypeError('createEmbedRequestHandler needs embed(texts)');

  return {
    /** True for a request this handler answers. */
    handles(request) {
      return request?.kind === EMBED_REQUEST_KIND;
    },

    /** Answers one worker embed request. */
    async handleWorkerRequest(request) {
      if (request?.kind !== EMBED_REQUEST_KIND) return { ok: false, error: `Unknown AI request kind "${request?.kind}".` };
      const { texts } = request;
      if (!Array.isArray(texts) || !texts.every((t) => typeof t === 'string')) {
        return { ok: false, error: 'The embed request needs an array of texts.' };
      }
      try {
        const vectors = await embed(texts);
        return { ok: true, vectors: vectors.map((v) => Array.from(v)) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}
