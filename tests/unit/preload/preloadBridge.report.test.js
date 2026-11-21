// SHARE-001: the preload bridge exposes report.model / settings / setSettings
// over the report:model and report settings channels.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: { invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
};

function loadPreload() {
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const original = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return electronMock;
    return original.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(PRELOAD)];
    require(PRELOAD);
  } finally {
    Module._load = original;
  }
  return exposed.insight;
}

describe('report bridge (SHARE-001)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('defines the channels, documented in the ipcChannels header', () => {
    expect(IPC.REPORT_MODEL).toBe('report:model');
    expect(IPC.REPORT_SETTINGS_GET).toBe('report:settings:get');
    expect(IPC.REPORT_SETTINGS_SET).toBe('report:settings:set');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['REPORT_MODEL', 'REPORT_SETTINGS_GET', 'REPORT_SETTINGS_SET']) expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
  });

  it('routes report.model to report:model with the options (null when omitted)', async () => {
    await expect(api.report.model({ sections: ['summary'], includeNames: false })).resolves.toBe('result');
    await api.report.model();
    expect(invoke.mock.calls).toEqual([
      [IPC.REPORT_MODEL, { sections: ['summary'], includeNames: false }],
      [IPC.REPORT_MODEL, null],
    ]);
  });

  it('routes report.export to report:export with plain options', async () => {
    const request = { format: 'pdf', sections: ['summary'], includeNames: false };
    expect(IPC.REPORT_EXPORT).toBe('report:export');
    await expect(api.report.export(request)).resolves.toBe('result');
    expect(invoke).toHaveBeenCalledWith(IPC.REPORT_EXPORT, request);
  });

  it('routes report.settings and report.setSettings to the settings channels', async () => {
    await api.report.settings();
    await api.report.setSettings({ includeNames: true });
    expect(invoke.mock.calls).toEqual([[IPC.REPORT_SETTINGS_GET], [IPC.REPORT_SETTINGS_SET, { includeNames: true }]]);
  });
});
