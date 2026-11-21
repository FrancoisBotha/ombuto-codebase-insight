// @vitest-environment happy-dom
// SHARE-007: the data-seam functions the Share Report screen adds: report:export
// and the AI narrative (get, generate, cancel, events). Arguments go over as
// plain copies (ipcPlain): the bridge mock structuredClones them the way
// Electron's IPC does, so a Vue reactive proxy would throw. Without a bridge
// or on an IPC error each resolves to a failure, never throws.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reactive } from 'vue';
import {
  exportReport, fetchReportNarrative, generateReportNarrative, cancelReportNarrative, onReportNarrativeEvent,
} from '../../../src/renderer/data/insightData.js';

afterEach(() => {
  delete window.insight;
});

const choice = () => reactive({ sections: ['summary', 'health'], includeNames: false });

describe('exportReport', () => {
  it('sends a plain copy and returns main\'s answer', async () => {
    const got = [];
    window.insight = { report: { export: vi.fn(async (req) => { got.push(structuredClone(req)); return { ok: true, path: '/d/x.html' }; }) } };
    await expect(exportReport({ format: 'html', ...choice() })).resolves.toEqual({ ok: true, path: '/d/x.html' });
    expect(got).toEqual([{ format: 'html', sections: ['summary', 'health'], includeNames: false }]);
  });

  it('fails without a bridge or on an IPC error', async () => {
    await expect(exportReport({ format: 'pdf' })).resolves.toMatchObject({ ok: false });
    window.insight = { report: { export: vi.fn(async () => { throw new Error('boom'); }) } };
    const r = await exportReport({ format: 'pdf' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('boom');
  });
});

describe('AI narrative seam', () => {
  it('get and generate send plain copies', async () => {
    const got = { get: [], generate: [] };
    window.insight = {
      report: {
        narrative: {
          get: vi.fn(async (o) => { got.get.push(structuredClone(o)); return { ok: true, state: 'not-generated' }; }),
          generate: vi.fn(async (o) => { got.generate.push(structuredClone(o)); return { ok: true, requestId: 'r1' }; }),
        },
      },
    };
    await expect(fetchReportNarrative(choice())).resolves.toMatchObject({ ok: true, state: 'not-generated' });
    await expect(generateReportNarrative({ ...choice(), regenerate: true })).resolves.toEqual({ ok: true, requestId: 'r1' });
    expect(got.get).toEqual([{ sections: ['summary', 'health'], includeNames: false }]);
    expect(got.generate).toEqual([{ sections: ['summary', 'health'], includeNames: false, regenerate: true }]);
  });

  it('cancel resolves to a boolean and subscribes to events', async () => {
    const unsub = vi.fn();
    let listener = null;
    window.insight = { report: { narrative: { cancel: vi.fn(async () => true), onEvent: vi.fn((cb) => { listener = cb; return unsub; }) } } };
    await expect(cancelReportNarrative('r1')).resolves.toBe(true);
    const cb = vi.fn();
    const off = onReportNarrativeEvent(cb);
    listener({ type: 'done' });
    expect(cb).toHaveBeenCalledWith({ type: 'done' });
    off();
    expect(unsub).toHaveBeenCalled();
  });

  it('degrades without a bridge or on an IPC error', async () => {
    await expect(fetchReportNarrative(null)).resolves.toMatchObject({ ok: false });
    await expect(generateReportNarrative({})).resolves.toMatchObject({ ok: false });
    await expect(cancelReportNarrative('r1')).resolves.toBe(false);
    expect(typeof onReportNarrativeEvent(() => {})).toBe('function');
    window.insight = { report: { narrative: { get: async () => { throw new Error('x'); }, generate: async () => { throw new Error('y'); }, cancel: async () => { throw new Error('z'); } } } };
    await expect(fetchReportNarrative(null)).resolves.toMatchObject({ ok: false });
    await expect(generateReportNarrative({})).resolves.toMatchObject({ ok: false, message: expect.stringContaining('y') });
    await expect(cancelReportNarrative('r1')).resolves.toBe(false);
  });
});
