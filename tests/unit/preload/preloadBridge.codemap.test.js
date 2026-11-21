// CMAP-002 (epic 26): the preload bridge exposes codemap.preflight / start /
// cancel / status and the progress event subscription over codemap:preflight,
// codemap:start, codemap:cancel, codemap:status and codemap:event; the shared
// channel names are mirrored in the preload's copy, documented in the
// ipcChannels header, and main registers a handler for each.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const MAIN = path.join(ROOT, 'src/main/main.js');
const CHANNELS = path.join(ROOT, 'src/shared/ipcChannels.js');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const on = vi.fn();
const removeListener = vi.fn();
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: { invoke, send: vi.fn(), on, removeListener },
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

const KEYS = { CODEMAP_PREFLIGHT: 'codemap:preflight', CODEMAP_START: 'codemap:start', CODEMAP_CANCEL: 'codemap:cancel', CODEMAP_STATUS: 'codemap:status', CODEMAP_EVENT: 'codemap:event' };

describe('code map bridge (CMAP-002, AC8)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    on.mockClear();
    api = loadPreload();
  });

  it('defines the channels, mirrors them in the preload copy and documents them in the header', () => {
    const preload = fs.readFileSync(PRELOAD, 'utf8');
    const text = fs.readFileSync(CHANNELS, 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const [key, value] of Object.entries(KEYS)) {
      expect(IPC[key], key).toBe(value);
      expect(preload, key).toContain(`${key}: '${value}'`);
      expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });

  it('routes preflight, start, cancel and status to their channels', async () => {
    await api.codemap.preflight();
    await api.codemap.start({ provider: 'cli:claude', mode: 'full' });
    await api.codemap.cancel();
    await api.codemap.status();
    expect(invoke.mock.calls).toEqual([
      [IPC.CODEMAP_PREFLIGHT],
      [IPC.CODEMAP_START, { provider: 'cli:claude', mode: 'full' }],
      [IPC.CODEMAP_CANCEL],
      [IPC.CODEMAP_STATUS],
    ]);
  });

  it('subscribes to progress events and unsubscribes', () => {
    const cb = vi.fn();
    const off = api.codemap.onEvent(cb);
    expect(on).toHaveBeenCalledWith(IPC.CODEMAP_EVENT, expect.any(Function));
    on.mock.calls[0][1]({}, { type: 'progress', run: { elapsedMs: 1 } });
    expect(cb).toHaveBeenCalledWith({ type: 'progress', run: { elapsedMs: 1 } });
    off();
    expect(removeListener).toHaveBeenCalledWith(IPC.CODEMAP_EVENT, expect.any(Function));
  });

  it('registers main handlers for the code map channels', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    for (const key of ['CODEMAP_PREFLIGHT', 'CODEMAP_START', 'CODEMAP_CANCEL', 'CODEMAP_STATUS']) expect(main, key).toContain(`ipcMain.handle(IPC.${key},`);
    expect(main).toContain('IPC.CODEMAP_EVENT');
  });
});
