// SHARE-005: the preload bridge exposes report.badges / copy / saveBadges
// over report:badges, report:copy and report:saveBadges, and its channel
// table matches src/shared/ipcChannels.js.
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

describe('report badges bridge (SHARE-005)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('mirrors the shared channel names', () => {
    const text = fs.readFileSync(PRELOAD, 'utf8');
    expect(text).toContain(`REPORT_BADGES: '${IPC.REPORT_BADGES}'`);
    expect(text).toContain(`REPORT_COPY: '${IPC.REPORT_COPY}'`);
    expect(text).toContain(`REPORT_SAVE_BADGES: '${IPC.REPORT_SAVE_BADGES}'`);
  });

  it('routes badges, copy and saveBadges to their channels', async () => {
    await expect(api.report.badges({ style: 'large' })).resolves.toBe('result');
    await api.report.badges();
    await api.report.copy({ id: 'health', format: 'svg' });
    await api.report.saveBadges({ ids: ['health'], style: 'flat' });
    expect(invoke.mock.calls).toEqual([
      [IPC.REPORT_BADGES, { style: 'large' }],
      [IPC.REPORT_BADGES, null],
      [IPC.REPORT_COPY, { id: 'health', format: 'svg' }],
      [IPC.REPORT_SAVE_BADGES, { ids: ['health'], style: 'flat' }],
    ]);
  });
});
