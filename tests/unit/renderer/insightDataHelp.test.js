// @vitest-environment happy-dom
// HELP-007: the data-seam function for help:context. Vue reactive proxies
// can't be cloned over IPC (the epic 17 fix), so the seam sends a plain copy
// of the descriptor (ipcPlain). The bridge mock structuredClones its argument
// the way Electron's IPC does, so a proxy would throw here.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reactive } from 'vue';
import { fetchScreenContext, ipcPlain } from '../../../src/renderer/data/insightData.js';

const EMPTY = (screen) => ({ screen, text: '', facts: {}, truncated: false });

/** A bridge whose context() structuredClones its argument, like ipcRenderer.invoke. */
function cloningBridge(result) {
  const received = [];
  const context = vi.fn(async (descriptor) => {
    const copy = structuredClone(descriptor); // throws DataCloneError for a Proxy
    received.push(copy);
    return result ?? { screen: copy.screen, text: 'summary', facts: { n: 1 }, truncated: false };
  });
  window.insight = { help: { context } };
  return { context, received };
}

describe('insightData.js help:context seam (HELP-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('the cloning bridge mock really rejects a reactive proxy', () => {
    expect(() => structuredClone(reactive({ screen: 'x', filters: { a: 1 } }))).toThrow();
  });

  it('sends a plain copy of a reactive descriptor and resolves to the context', async () => {
    const { received } = cloningBridge();
    const state = reactive({ screen: 'hotspots', selection: 'src/a.js', tab: null, filters: { metric: 'churn', since: 1700000000 } });
    await expect(fetchScreenContext(state)).resolves.toEqual({ screen: 'hotspots', text: 'summary', facts: { n: 1 }, truncated: false });
    expect(received).toEqual([{ screen: 'hotspots', selection: 'src/a.js', tab: null, filters: { metric: 'churn', since: 1700000000 } }]);
  });

  it('degrades to an empty context without a bridge or on an IPC error', async () => {
    await expect(fetchScreenContext({ screen: 'overview' })).resolves.toEqual(EMPTY('overview'));
    window.insight = { help: { context: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(fetchScreenContext({ screen: 'overview' })).resolves.toEqual(EMPTY('overview'));
  });

  it('ipcPlain deep-copies to plain data and drops functions and undefined', () => {
    const src = reactive({ a: 1, b: 'x', c: null, d: [1, { e: true }], f: () => 1, g: undefined, h: { i: { j: 2 } } });
    const out = ipcPlain(src);
    expect(out).toEqual({ a: 1, b: 'x', c: null, d: [1, { e: true }], h: { i: { j: 2 } } });
    expect(() => structuredClone(out)).not.toThrow();
  });
});
