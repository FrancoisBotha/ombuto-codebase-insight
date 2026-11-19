// @vitest-environment happy-dom
// LCLI-005: the data-seam functions for the local CLI providers and the LLM
// guard tier, in the same style as the remote AI / guard seams: each calls
// window.insight.cli / guard and degrades to a safe value without a bridge or
// on an IPC error. Activating a CLI goes through the existing provider flow.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

// [seam function, args, bridge group, bridge method, bridge args, value without a bridge]
const CALLS = [
  ['fetchDetectedClis', [], 'cli', 'detect', [], { ok: false }],
  ['fetchDetectedClis', [{ refresh: true }], 'cli', 'detect', [{ refresh: true }], { ok: false }],
  ['fetchCliSettings', [], 'cli', 'settings', [], null],
  ['selectCli', ['cli:codex'], 'cli', 'select', ['cli:codex'], { ok: false }],
  ['saveCliTemplate', ['cli:claude', ['-p']], 'cli', 'setTemplate', [{ id: 'cli:claude', args: ['-p'], bypass: false }], { ok: false }],
  ['saveCliTemplate', ['cli:claude', ['-p'], { bypass: true }], 'cli', 'setTemplate', [{ id: 'cli:claude', args: ['-p'], bypass: true }], { ok: false }],
  ['resetCliTemplate', ['cli:gemini'], 'cli', 'resetTemplate', [{ id: 'cli:gemini', bypass: false }], { ok: false }],
  ['resetCliTemplate', ['cli:gemini', { bypass: true }], 'cli', 'resetTemplate', [{ id: 'cli:gemini', bypass: true }], { ok: false }],
  ['fetchCliBypass', [], 'cli', 'bypass', [], null],
  ['saveCliBypass', [true], 'cli', 'setBypass', [true], { ok: false }],
  ['testCli', [], 'cli', 'test', [], { ok: false }],
  ['testCli', ['cli:codex'], 'cli', 'test', ['cli:codex'], { ok: false }],
  ['fetchLlmGuardSettings', [], 'guard', 'llmSettings', [], null],
  ['saveLlmGuardSettings', [{ llmTierEnabled: true }], 'guard', 'setLlmSettings', [{ llmTierEnabled: true }], { ok: false }],
  ['fetchLlmGuardLatency', [], 'guard', 'llmLatency', [], null],
];

const shapeOf = (fallback) => (fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? expect.objectContaining(fallback) : fallback);

describe('insightData.js local CLI / LLM guard seam (epic 13)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s(%j) calls %s.%s and resolves to the result', async (fn, args, group, method, bridgeArgs) => {
    const result = { ok: true, from: method };
    window.insight = { [group]: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight[group][method]).toHaveBeenCalledWith(...bridgeArgs);
  });

  it.each(CALLS)('%s(%j) degrades without a bridge or on an IPC error', async (fn, args, group, method, _bridgeArgs, fallback) => {
    await expect(data[fn](...args)).resolves.toEqual(shapeOf(fallback));
    window.insight = { [group]: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toEqual(shapeOf(fallback));
  });

  it('activateCliProvider uses the existing "use this provider" flow (providers.setSettings) with the provider id', async () => {
    const settings = { activeProvider: 'cli:codex', badge: 'Local CLI · Codex' };
    window.insight = { providers: { setSettings: vi.fn(async () => ({ ok: true, settings })) } };
    await expect(data.activateCliProvider('codex')).resolves.toEqual({ ok: true, settings });
    expect(window.insight.providers.setSettings).toHaveBeenCalledWith({ activeProvider: 'cli:codex' });
    await data.activateCliProvider('cli:gemini');
    expect(window.insight.providers.setSettings).toHaveBeenLastCalledWith({ activeProvider: 'cli:gemini' });
    delete window.insight;
    await expect(data.activateCliProvider('claude')).resolves.toMatchObject({ ok: false });
  });
});
