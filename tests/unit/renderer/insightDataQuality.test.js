// @vitest-environment happy-dom
// CQUAL-007: the Code Quality data-seam functions call window.insight.quality.*
// and resolve to null without a bridge or on an IPC error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

const CALLS = [
  ['fetchQualityStats', 'stats', []],
  ['fetchDuplication', 'duplication', [{ limit: 50 }]],
  ['fetchDeadCode', 'deadCode', []],
  ['fetchSmells', 'smells', [{ rule: 'ts/any', language: 'typescript' }]],
  ['fetchDocsTodos', 'docsTodos', []],
  ['fetchUntestedFiles', 'untested', [{ limit: 20 }]],
];

describe('insightData.js Code Quality seam (epic 7)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls quality.%s with its options and resolves to the result', async (fn, method, args) => {
    const result = { ok: method };
    window.insight = { quality: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight.quality[method]).toHaveBeenCalledWith(...args);
  });

  it.each(CALLS)('%s resolves to null without a bridge, a null answer or an IPC error', async (fn, method, args) => {
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { quality: { [method]: vi.fn(async () => null) } };
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { quality: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toBeNull();
  });

  it('passes no argument when no options are given', async () => {
    window.insight = { quality: { smells: vi.fn(async () => ({})) } };
    await data.fetchSmells();
    expect(window.insight.quality.smells).toHaveBeenCalledWith();
  });
});
