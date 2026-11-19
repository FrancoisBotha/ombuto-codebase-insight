// ASK-003 / FR-099: context size and thread count derived from free RAM and
// physical cores (src/inference/runtimeConfig.js).
import { describe, it, expect } from 'vitest';
import {
  deriveRuntimeConfig,
  deriveThreads,
  MIN_CONTEXT_SIZE,
  MAX_CONTEXT_SIZE,
} from '../../../src/inference/runtimeConfig.js';

const GiB = 2 ** 30;

describe('deriveThreads', () => {
  it('leaves one physical core free on 4+ cores and never goes below 1', () => {
    expect(deriveThreads(8)).toBe(7);
    expect(deriveThreads(4)).toBe(3);
    expect(deriveThreads(2)).toBe(2);
    expect(deriveThreads(1)).toBe(1);
    expect(deriveThreads(0)).toBe(1);
    expect(deriveThreads(undefined)).toBe(1);
  });
});

describe('deriveRuntimeConfig', () => {
  it('uses the maximum context when RAM is plentiful', () => {
    const cfg = deriveRuntimeConfig({ freeMemBytes: 24 * GiB, physicalCores: 8, modelSizeBytes: 2 * GiB });
    expect(cfg.contextSize).toBe(MAX_CONTEXT_SIZE);
    expect(cfg.threads).toBe(7);
    expect(cfg.memoryLimited).toBe(false);
  });

  it('shrinks the context as free RAM drops, in steps of 1024 tokens', () => {
    const roomy = deriveRuntimeConfig({ freeMemBytes: 24 * GiB, physicalCores: 8, modelSizeBytes: 2 * GiB });
    const tight = deriveRuntimeConfig({ freeMemBytes: 3.3 * GiB, physicalCores: 8, modelSizeBytes: 2 * GiB });
    expect(tight.contextSize).toBeLessThan(roomy.contextSize);
    expect(tight.contextSize % 1024).toBe(0);
    expect(tight.contextSize).toBeGreaterThanOrEqual(MIN_CONTEXT_SIZE);
  });

  it('never goes below the minimum context and flags memory pressure', () => {
    const cfg = deriveRuntimeConfig({ freeMemBytes: 1 * GiB, physicalCores: 2, modelSizeBytes: 2 * GiB });
    expect(cfg.contextSize).toBe(MIN_CONTEXT_SIZE);
    expect(cfg.memoryLimited).toBe(true);
  });

  it("is capped by the model's context length and an explicit request", () => {
    expect(
      deriveRuntimeConfig({ freeMemBytes: 24 * GiB, physicalCores: 8, modelSizeBytes: GiB, modelContextLength: 4096 })
        .contextSize,
    ).toBe(4096);
    expect(
      deriveRuntimeConfig({ freeMemBytes: 24 * GiB, physicalCores: 8, modelSizeBytes: GiB, requestedContextSize: 3000 })
        .contextSize,
    ).toBe(3000);
  });

  it('an explicit thread count wins', () => {
    expect(deriveRuntimeConfig({ freeMemBytes: 24 * GiB, physicalCores: 8, modelSizeBytes: GiB, threads: 3 }).threads).toBe(3);
  });
});
