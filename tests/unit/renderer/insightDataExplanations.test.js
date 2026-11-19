// @vitest-environment happy-dom
// AIEXP-003 (epic 12): the data-seam functions for AI explanations, module
// summaries and the "Module summaries (LLM)" switch. Each calls the preload
// bridge (window.insight.explanations / moduleSummaries / settings) and, in a
// browser / prototype window without a bridge or on an IPC error, resolves to
// a "no bridge" empty result instead of throwing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

const EMPTY_ESTIMATE = { commitSha: null, modules: 0, cached: 0, toSummarise: 0, estimatedPromptTokens: 0, estimatedOutputTokens: 0 };

// [seam function, args, bridge group, bridge method, bridge args, value without a bridge]
const CALLS = [
  ['fetchExplanation', ['hotspot', 'src/a.js'], 'explanations', 'get', [{ kind: 'hotspot', target: 'src/a.js' }], { ok: false, code: 'no-bridge', explanation: null }],
  [
    'generateExplanation',
    ['commit', 'abc1234'],
    'explanations',
    'generate',
    [{ kind: 'commit', target: 'abc1234', regenerate: false }],
    { ok: false, code: 'no-bridge', explanation: null },
  ],
  [
    'regenerateExplanation',
    ['activity', '14d'],
    'explanations',
    'generate',
    [{ kind: 'activity', target: '14d', regenerate: true }],
    { ok: false, code: 'no-bridge', explanation: null },
  ],
  ['fetchModuleSummary', ['src'], 'moduleSummaries', 'get', ['src'], { ok: false, code: 'no-bridge', summary: null }],
  ['regenerateModuleSummary', ['src'], 'moduleSummaries', 'regenerate', ['src'], { ok: false, code: 'no-bridge', summary: null }],
  ['fetchModuleSummaryEstimate', [], 'moduleSummaries', 'estimate', [], EMPTY_ESTIMATE],
];

const shapeOf = (fallback) => (fallback && typeof fallback === 'object' ? expect.objectContaining(fallback) : fallback);

describe('insightData.js explanations / module summaries seam (AIEXP-003)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls the bridge with its arguments and resolves to the result', async (fn, args, group, method, bridgeArgs) => {
    const result = { ok: true, from: method };
    window.insight = { [group]: { [method]: vi.fn(async () => result) } };
    await expect(data[fn](...args)).resolves.toEqual(result);
    expect(window.insight[group][method]).toHaveBeenCalledWith(...bridgeArgs);
  });

  it.each(CALLS)('%s resolves to a "no bridge" empty result without a bridge, and on an IPC error', async (fn, args, group, method, _b, fallback) => {
    const none = await data[fn](...args);
    expect(none).toEqual(shapeOf(fallback));
    if ('ok' in fallback) expect(typeof none.message).toBe('string');
    window.insight = { [group]: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    const { code: _code, ...rest } = fallback;
    const onError = await data[fn](...args);
    expect(onError).toEqual(shapeOf(rest));
    if ('ok' in fallback) expect(onError.code).toBe('ipc-error');
  });

  it('generateExplanation passes regenerate through and defaults the activity window', async () => {
    window.insight = { explanations: { generate: vi.fn(async () => ({ ok: true })), get: vi.fn(async () => ({ ok: true })) } };
    await data.generateExplanation('hotspot', 'src/a.js', { regenerate: true });
    expect(window.insight.explanations.generate).toHaveBeenCalledWith({ kind: 'hotspot', target: 'src/a.js', regenerate: true });
    await data.fetchExplanation('activity');
    expect(window.insight.explanations.get).toHaveBeenCalledWith({ kind: 'activity', target: '14d' });
  });

  it('passes a structured generation error from main through unchanged', async () => {
    const blocked = { ok: false, code: 'guard_blocked', message: 'Blocked, not sent.', guardLogId: 3 };
    window.insight = { explanations: { generate: vi.fn(async () => blocked) } };
    await expect(data.generateExplanation('hotspot', 'src/a.js')).resolves.toEqual(blocked);
  });

  describe('Module summaries (LLM) switch', () => {
    it('reads off without a bridge or on an IPC error, and the stored boolean otherwise', async () => {
      await expect(data.getModuleSummaries()).resolves.toBe(false);
      window.insight = { settings: { moduleSummaries: vi.fn(async () => true) } };
      await expect(data.getModuleSummaries()).resolves.toBe(true);
      window.insight = { settings: { moduleSummaries: vi.fn(async () => { throw new Error('x'); }) } };
      await expect(data.getModuleSummaries()).resolves.toBe(false);
    });

    it('saves through the bridge and resolves to the stored boolean, or null when it was not saved', async () => {
      await expect(data.saveModuleSummaries(true)).resolves.toBeNull();
      window.insight = { settings: { setModuleSummaries: vi.fn(async (v) => v) } };
      await expect(data.saveModuleSummaries(true)).resolves.toBe(true);
      expect(window.insight.settings.setModuleSummaries).toHaveBeenCalledWith(true);
      window.insight = { settings: { setModuleSummaries: vi.fn(async () => ({ ok: false, code: 'bad_request', message: 'no' })) } };
      await expect(data.saveModuleSummaries('yes')).resolves.toBeNull();
    });
  });
});
