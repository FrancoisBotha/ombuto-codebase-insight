// @vitest-environment happy-dom
// EXCL-004: the exclusions seam functions (getExclusions / setExclusions) and
// the shared pattern rules the renderer uses for inline validation.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';
import { normalisePattern, normalisePatterns } from '../../../src/shared/files/pathExclusions.js';

describe('insightData.js exclusions seam (epic 15)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('getExclusions resolves to the bridge state', async () => {
    const state = { patterns: ['vendor/'], applied: [], excludedFiles: 0, pending: true };
    window.insight = { settings: { exclusions: vi.fn(async () => state) } };
    await expect(data.getExclusions()).resolves.toEqual(state);
    expect(window.insight.settings.exclusions).toHaveBeenCalledWith();
  });

  it('getExclusions resolves to null without a bridge, with no repo open, or on an IPC error', async () => {
    await expect(data.getExclusions()).resolves.toBeNull();
    window.insight = { settings: { exclusions: vi.fn(async () => null) } };
    await expect(data.getExclusions()).resolves.toBeNull();
    window.insight = { settings: { exclusions: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data.getExclusions()).resolves.toBeNull();
  });

  it('setExclusions passes the patterns to the bridge and resolves to its result', async () => {
    const result = { ok: true, patterns: ['vendor/'], pending: true };
    window.insight = { settings: { setExclusions: vi.fn(async () => result) } };
    await expect(data.setExclusions(['vendor/'])).resolves.toEqual(result);
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['vendor/']);
  });

  it('setExclusions resolves to { ok: false, message } without a bridge or on an IPC error', async () => {
    await expect(data.setExclusions(['vendor/'])).resolves.toEqual({ ok: false, message: expect.any(String) });
    window.insight = { settings: { setExclusions: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data.setExclusions(['vendor/'])).resolves.toEqual({ ok: false, message: expect.stringMatching(/boom/) });
  });

  it('re-exports the shared pattern rules for inline validation', () => {
    expect(data.normalisePattern).toBe(normalisePattern);
    expect(data.normalisePatterns).toBe(normalisePatterns);
    expect(data.normalisePattern('.\\vendor\\')).toEqual({ ok: true, pattern: 'vendor/' });
    expect(data.normalisePattern('../x').ok).toBe(false);
  });
});
