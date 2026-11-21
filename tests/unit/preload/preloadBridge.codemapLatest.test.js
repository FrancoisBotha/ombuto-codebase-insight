// CMAP-003 (epic 26): the preload bridge exposes codemap.latest / stale over
// codemap:latest and codemap:stale; the names are mirrored in the preload's
// copy, documented in the ipcChannels header, and main registers a handler
// for each.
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

const KEYS = { CODEMAP_LATEST: 'codemap:latest', CODEMAP_STALE: 'codemap:stale' };

describe('code map latest / stale bridge (CMAP-003, AC10)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('defines the channels, mirrors them in the preload copy, documents them and registers handlers in main', () => {
    const preload = fs.readFileSync(PRELOAD, 'utf8');
    const text = fs.readFileSync(CHANNELS, 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    const main = fs.readFileSync(MAIN, 'utf8');
    for (const [key, value] of Object.entries(KEYS)) {
      expect(IPC[key], key).toBe(value);
      expect(preload, key).toContain(`${key}: '${value}'`);
      expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
      expect(main, key).toContain(`ipcMain.handle(IPC.${key},`);
    }
  });

  it('routes latest and stale to their channels', async () => {
    await api.codemap.latest();
    await api.codemap.stale();
    expect(invoke.mock.calls).toEqual([[IPC.CODEMAP_LATEST], [IPC.CODEMAP_STALE]]);
  });
});
