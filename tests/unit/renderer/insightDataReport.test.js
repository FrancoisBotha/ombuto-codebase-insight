// @vitest-environment happy-dom
// SHARE-001: the data-seam functions for report:model and the per-repo report
// settings. Arguments go over as plain copies (ipcPlain, the epic 17 fix): the
// bridge mock structuredClones them the way Electron's IPC does, so a Vue
// reactive proxy would throw.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { reactive } from 'vue';
import { fetchReportModel, getReportSettings, saveReportSettings } from '../../../src/renderer/data/insightData.js';
import { DEFAULT_REPORT_SETTINGS } from '../../../src/shared/report/reportSections.js';

function cloningBridge({ model, settings, saved } = {}) {
  const received = { model: [], setSettings: [] };
  window.insight = {
    report: {
      model: vi.fn(async (options) => {
        received.model.push(structuredClone(options));
        return model ?? { available: true, sections: {} };
      }),
      settings: vi.fn(async () => settings ?? { sections: ['summary'], includeNames: true }),
      setSettings: vi.fn(async (patch) => {
        received.setSettings.push(structuredClone(patch));
        return saved ?? { ok: true, settings: { sections: ['summary'], includeNames: true } };
      }),
    },
  };
  return received;
}

describe('insightData.js report seam (SHARE-001)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('fetchReportModel sends a plain copy of reactive options and resolves to the model', async () => {
    const received = cloningBridge({ model: { available: true, commitSha: 'abc', sections: {} } });
    const options = reactive({ sections: ['summary', 'risks'], includeNames: false });
    await expect(fetchReportModel(options)).resolves.toEqual({ available: true, commitSha: 'abc', sections: {} });
    expect(received.model).toEqual([{ sections: ['summary', 'risks'], includeNames: false }]);
  });

  it('fetchReportModel without options sends null', async () => {
    const received = cloningBridge();
    await fetchReportModel();
    expect(received.model).toEqual([null]);
  });

  it('fetchReportModel degrades to an unavailable model without a bridge or on an IPC error', async () => {
    const empty = await fetchReportModel();
    expect(empty).toMatchObject({ available: false, sections: {} });
    expect(typeof empty.reason).toBe('string');
    window.insight = { report: { model: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(fetchReportModel({ sections: ['summary'] })).resolves.toMatchObject({ available: false });
  });

  it('getReportSettings resolves to the stored settings, the defaults without a bridge', async () => {
    await expect(getReportSettings()).resolves.toEqual(DEFAULT_REPORT_SETTINGS);
    cloningBridge({ settings: { sections: ['deps', 'summary'], includeNames: true } });
    await expect(getReportSettings()).resolves.toEqual({ sections: ['summary', 'deps'], includeNames: true });
  });

  it('saveReportSettings sends a plain copy and resolves to the result', async () => {
    const received = cloningBridge();
    const patch = reactive({ sections: ['summary'], includeNames: true });
    await expect(saveReportSettings(patch)).resolves.toEqual({ ok: true, settings: { sections: ['summary'], includeNames: true } });
    expect(received.setSettings).toEqual([{ sections: ['summary'], includeNames: true }]);
  });

  it('saveReportSettings fails cleanly without a bridge or on an IPC error', async () => {
    await expect(saveReportSettings({ includeNames: true })).resolves.toMatchObject({ ok: false });
    window.insight = { report: { setSettings: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(saveReportSettings({ includeNames: true })).resolves.toMatchObject({ ok: false });
  });
});
