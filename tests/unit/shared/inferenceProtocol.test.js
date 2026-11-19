// SEMRET-002: the inference protocol defines an `embed` request/response
// (a batch of texts -> vectors) next to `generate`.
import { describe, it, expect } from 'vitest';
import {
  INFERENCE_ERROR,
  INFERENCE_OP,
  EMBED_DEFAULTS,
  isEmbedRequest,
  isEmbedResult,
} from '../../../src/shared/inferenceProtocol.js';

describe('inference protocol: embed op', () => {
  it('defines embed next to generate', () => {
    expect(INFERENCE_OP.GENERATE).toBe('generate');
    expect(INFERENCE_OP.EMBED).toBe('embed');
    expect(Object.isFrozen(INFERENCE_OP)).toBe(true);
  });

  it('has an embed failure code', () => {
    expect(INFERENCE_ERROR.EMBED_FAILED).toBe('embed_failed');
  });

  it('publishes the embed defaults from SEMRET-001', () => {
    expect(EMBED_DEFAULTS).toMatchObject({ contextSize: 2048, maxTokens: 512 });
  });

  it('recognises an embed request: a batch of texts and the model path', () => {
    expect(isEmbedRequest({ texts: ['a', 'b'], modelPath: 'C:/m/e.gguf' })).toBe(true);
    expect(isEmbedRequest({ texts: [], modelPath: 'C:/m/e.gguf' })).toBe(true);
    expect(isEmbedRequest({ texts: ['a'], modelPath: 'C:/m/e.gguf', maxTokens: 256, options: { cpuOnly: true } })).toBe(true);
    expect(isEmbedRequest({ texts: 'a', modelPath: 'C:/m/e.gguf' })).toBe(false);
    expect(isEmbedRequest({ texts: ['a', 3], modelPath: 'C:/m/e.gguf' })).toBe(false);
    expect(isEmbedRequest({ texts: ['a'] })).toBe(false);
    expect(isEmbedRequest({ texts: ['a'], modelPath: '' })).toBe(false);
    expect(isEmbedRequest(null)).toBe(false);
  });

  it('recognises an embed result: one vector of `dimensions` numbers per text', () => {
    expect(isEmbedResult({ vectors: [[1, 0], [0, 1]], dimensions: 2 })).toBe(true);
    expect(isEmbedResult({ vectors: [], dimensions: 768 })).toBe(true);
    expect(isEmbedResult({ vectors: [[1, 0, 0]], dimensions: 2 })).toBe(false);
    expect(isEmbedResult({ vectors: [['x', 0]], dimensions: 2 })).toBe(false);
    expect(isEmbedResult({ vectors: [[1, 0]] })).toBe(false);
    expect(isEmbedResult(null)).toBe(false);
  });
});
