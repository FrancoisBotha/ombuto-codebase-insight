// @vitest-environment happy-dom
// GUARD-005: the data-seam functions for the remote providers (keys, the
// OpenRouter model list, privacy mode), the guard settings, guard decisions
// and the "What was sent" log. Each calls window.insight.providers / guard and
// degrades to a safe value without a bridge or on an IPC error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

// [seam function, bridge group, bridge method, args, value without a bridge]
const CALLS = [
  ['fetchApiKeyStatus', 'providers', 'keyStatus', [], null],
  ['setApiKey', 'providers', 'setKey', ['openrouter', 'sk-typed'], { ok: false }],
  ['removeApiKey', 'providers', 'removeKey', ['openai'], { ok: false }],
  ['fetchOpenRouterModels', 'providers', 'openRouterModels', [], { ok: false }],
  ['fetchPrivacyMode', 'providers', 'privacyMode', [], null],
  ['fetchGuardSettings', 'guard', 'settings', [], null],
  ['saveGuardSettings', 'guard', 'setSettings', [{ keepFullSentText: true }], { ok: false }],
  ['respondGuardDecision', 'guard', 'respond', ['guard-1', 'cancel'], false],
  ['fetchGuardLog', 'guard', 'log', [{ offset: 0, limit: 25 }], null],
  ['fetchGuardLogEntry', 'guard', 'logEntry', [7], null],
  ['fetchGuardLogIdForAnswer', 'guard', 'logIdForAnswer', [3], null],
];

const shapeOf = (fallback) => (fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? expect.objectContaining(fallback) : fallback);

describe('insightData.js remote providers / guard seam (epic 11)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls %s.%s with its arguments and resolves to the result', async (fn, group, method, args) => {
    const result = { ok: true, from: method };
    window.insight = { [group]: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight[group][method]).toHaveBeenCalledWith(...args);
  });

  it.each(CALLS)('%s degrades without a bridge or on an IPC error', async (fn, group, method, args, fallback) => {
    await expect(data[fn](...args)).resolves.toEqual(shapeOf(fallback));
    window.insight = { [group]: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toEqual(shapeOf(fallback));
  });

  it('fetchGuardLog passes no argument when no options are given', async () => {
    window.insight = { guard: { log: vi.fn(async () => ({ entries: [] })) } };
    await data.fetchGuardLog();
    expect(window.insight.guard.log).toHaveBeenCalledWith();
  });

  it.each([
    ['onPrivacyModeChange', 'providers', 'onPrivacyMode'],
    ['onGuardDecision', 'guard', 'onDecision'],
  ])('%s subscribes through %s.%s and returns its unsubscribe; a no-op without a bridge', (fn, group, method) => {
    const off = vi.fn();
    const cb = vi.fn();
    window.insight = { [group]: { [method]: vi.fn(() => off) } };
    expect(data[fn](cb)).toBe(off);
    expect(window.insight[group][method]).toHaveBeenCalledWith(cb);
    delete window.insight;
    expect(typeof data[fn](cb)).toBe('function');
    expect(() => data[fn](cb)()).not.toThrow();
  });
});
