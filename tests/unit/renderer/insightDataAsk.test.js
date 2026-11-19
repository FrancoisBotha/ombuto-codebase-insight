// @vitest-environment happy-dom
// ASK-007: the data-seam functions for models, providers and Ask (epic 10)
// call window.insight.models / providers / ask and degrade to a safe value
// without a bridge or on an IPC error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

// [seam function, bridge group, bridge method, args, value without a bridge]
const CALLS = [
  ['fetchModels', 'models', 'list', [], null],
  ['downloadModel', 'models', 'download', ['qwen-3b'], { ok: false }],
  ['cancelModelDownload', 'models', 'cancel', ['qwen-3b'], false],
  ['deleteModel', 'models', 'delete', ['qwen-3b'], { ok: false }],
  ['selectModel', 'models', 'select', ['qwen-3b'], { ok: false }],
  ['fetchProviderSettings', 'providers', 'settings', [], null],
  ['saveProviderSettings', 'providers', 'setSettings', [{ activeProvider: 'ollama' }], { ok: false }],
  ['testOllamaConnection', 'providers', 'test', [{ endpoint: 'http://127.0.0.1:11434' }], { ok: false }],
  ['fetchRuntimeStatus', 'providers', 'runtimeStatus', [], null],
  ['startAsk', 'ask', 'start', [{ question: 'where?', scope: { path: 'src/a.js' } }], { ok: false }],
  ['cancelAsk', 'ask', 'cancel', ['ask-1'], false],
  ['fetchAskHistory', 'ask', 'history', [{ limit: 20 }], []],
];

const shapeOf = (fallback) => (fallback && typeof fallback === 'object' && !Array.isArray(fallback) ? expect.objectContaining(fallback) : fallback);

describe('insightData.js models / providers / Ask seam (epic 10)', () => {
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

  it('failure results carry a readable message', async () => {
    const r = await data.startAsk({ question: 'q' });
    expect(r.ok).toBe(false);
    expect(typeof r.message).toBe('string');
  });

  it('fetchAskHistory passes no argument when no options are given', async () => {
    window.insight = { ask: { history: vi.fn(async () => []) } };
    await data.fetchAskHistory();
    expect(window.insight.ask.history).toHaveBeenCalledWith();
  });

  it('testOllamaConnection passes no argument when no candidate is given', async () => {
    window.insight = { providers: { test: vi.fn(async () => ({ ok: true })) } };
    await data.testOllamaConnection();
    expect(window.insight.providers.test).toHaveBeenCalledWith();
  });

  it('onModelDownloadEvent and onAskEvent subscribe through the bridge and return its unsubscribe', () => {
    const offDl = vi.fn();
    const offAsk = vi.fn();
    window.insight = { models: { onDownloadEvent: vi.fn(() => offDl) }, ask: { onEvent: vi.fn(() => offAsk) } };
    const cb = () => {};
    expect(data.onModelDownloadEvent(cb)).toBe(offDl);
    expect(data.onAskEvent(cb)).toBe(offAsk);
    expect(window.insight.models.onDownloadEvent).toHaveBeenCalledWith(cb);
    expect(window.insight.ask.onEvent).toHaveBeenCalledWith(cb);
  });

  it('the subscriptions return a no-op unsubscribe without a bridge', () => {
    expect(typeof data.onModelDownloadEvent(() => {})).toBe('function');
    expect(typeof data.onAskEvent(() => {})).toBe('function');
    expect(() => data.onAskEvent(() => {})()).not.toThrow();
  });
});
