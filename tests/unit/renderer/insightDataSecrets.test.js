// @vitest-environment happy-dom
// SECRT-005: the secret findings data-seam functions call
// window.insight.secrets.* and resolve to null without a bridge or on an IPC
// error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

const CALLS = [
  ['fetchSecretFindings', 'list', [{ limit: 50 }]],
  ['fetchFileSecretLines', 'fileLines', ['config/app.env']],
  // QFP-008: dismiss / restore over the QFP-007 bridge.
  ['dismissSecretFinding', 'dismiss', ['f'.repeat(64), 'not_a_problem']],
  ['restoreSecretFinding', 'restore', ['f'.repeat(64)]],
];

describe('insightData.js secret findings seam (epic 9)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls secrets.%s with its arguments and resolves to the result', async (fn, method, args) => {
    const result = { ok: method };
    window.insight = { secrets: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight.secrets[method]).toHaveBeenCalledWith(...args);
  });

  it.each(CALLS)('%s resolves to null without a bridge, a null answer or an IPC error', async (fn, method, args) => {
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { secrets: { [method]: vi.fn(async () => null) } };
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { secrets: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toBeNull();
  });

  it('fetchSecretFindings passes no argument when no options are given', async () => {
    window.insight = { secrets: { list: vi.fn(async () => ({})) } };
    await data.fetchSecretFindings();
    expect(window.insight.secrets.list).toHaveBeenCalledWith();
  });

  it('fetchFileSecretLines does not call the bridge without a path', async () => {
    window.insight = { secrets: { fileLines: vi.fn(async () => ({})) } };
    await expect(data.fetchFileSecretLines('')).resolves.toBeNull();
    expect(window.insight.secrets.fileLines).not.toHaveBeenCalled();
  });
});
