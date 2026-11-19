// SEMRET-004: main's answer to the Embed code stage's worker AI_REQUEST
// { kind: 'embed', texts }. It sends the batch to the inference host's embed
// message (inferenceClient.embed, SEMRET-002) and answers with plain arrays.
import { describe, it, expect, vi } from 'vitest';
import { createEmbedRequestHandler, EMBED_REQUEST_KIND } from '../../../../src/main/ai/embedRequests.js';

describe('createEmbedRequestHandler', () => {
  it("answers kind 'embed' with one vector per text, from embed(texts)", async () => {
    const embed = vi.fn(async (texts) => texts.map((_, i) => Float32Array.from([i, 0.5])));
    const handler = createEmbedRequestHandler({ embed });
    expect(EMBED_REQUEST_KIND).toBe('embed');
    expect(handler.handles({ kind: 'embed' })).toBe(true);
    expect(handler.handles({ kind: 'module_summary' })).toBe(false);

    const answer = await handler.handleWorkerRequest({ kind: 'embed', texts: ['a', 'b'] });
    expect(embed).toHaveBeenCalledWith(['a', 'b']);
    expect(answer).toEqual({ ok: true, vectors: [[0, 0.5], [1, 0.5]] });
    expect(Array.isArray(answer.vectors[0])).toBe(true);
  });

  it('refuses a bad request without calling embed', async () => {
    const embed = vi.fn();
    const handler = createEmbedRequestHandler({ embed });
    expect((await handler.handleWorkerRequest({ kind: 'embed', texts: 'x' })).ok).toBe(false);
    expect((await handler.handleWorkerRequest({ kind: 'embed', texts: [1] })).ok).toBe(false);
    expect((await handler.handleWorkerRequest({ kind: 'other', texts: ['x'] })).ok).toBe(false);
    expect(embed).not.toHaveBeenCalled();
  });

  it('turns an embed failure into { ok: false, error }', async () => {
    const handler = createEmbedRequestHandler({ embed: async () => { throw new Error('No embedding model is downloaded.'); } });
    expect(await handler.handleWorkerRequest({ kind: 'embed', texts: ['a'] })).toEqual({
      ok: false,
      error: 'No embedding model is downloaded.',
    });
  });

  it('needs an embed function', () => {
    expect(() => createEmbedRequestHandler({})).toThrow(TypeError);
  });
});
