// @vitest-environment happy-dom
// FLOW-004: the flow reach data-seam functions call window.insight.flow.* and
// resolve to null without a bridge or on an IPC error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

const CALLS = [
  ['fetchFlowReach', 'reach', ['src/users.js']],
  ['fetchFlowReachList', 'list', []],
  ['fetchEntryPoints', 'entryPoints', []],
];

describe('insightData.js flow reach seam (epic 27)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls flow.%s with its arguments and resolves to the result', async (fn, method, args) => {
    const result = { ok: method };
    window.insight = { flow: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight.flow[method]).toHaveBeenCalledWith(...args);
  });

  it.each(CALLS)('%s resolves to null without a bridge, a null answer or an IPC error', async (fn, method, args) => {
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { flow: { [method]: vi.fn(async () => null) } };
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { flow: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toBeNull();
  });

  it('fetchFlowReach does not call the bridge without a path', async () => {
    window.insight = { flow: { reach: vi.fn(async () => ({})) } };
    await expect(data.fetchFlowReach('')).resolves.toBeNull();
    await expect(data.fetchFlowReach(undefined)).resolves.toBeNull();
    expect(window.insight.flow.reach).not.toHaveBeenCalled();
  });
});
