// TREND-007 (epic 14 FR-092): the Settings → Analysis git history range is
// read and saved through narrow preload functions over their own channels,
// documented in the ipcChannels header and mirrored in the preload's copy.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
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

describe('history range bridge (TREND-007)', () => {
  beforeEach(() => invoke.mockClear());

  it('defines the channels and documents them in the ipcChannels header', () => {
    expect(IPC.SETTINGS_HISTORY_RANGE_GET).toBe('settings:history-range:get');
    expect(IPC.SETTINGS_HISTORY_RANGE_SET).toBe('settings:history-range:set');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_HISTORY_RANGE_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_HISTORY_RANGE_SET\b/m);
  });

  it('routes historyRange / setHistoryRange to their channels', async () => {
    const api = loadPreload();
    await api.settings.historyRange();
    await api.settings.setHistoryRange('12');
    expect(invoke.mock.calls).toEqual([[IPC.SETTINGS_HISTORY_RANGE_GET], [IPC.SETTINGS_HISTORY_RANGE_SET, '12']]);
  });
});
