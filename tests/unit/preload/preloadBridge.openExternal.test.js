// MDPRV-002: the preload bridge exposes shell.openExternal(url) over shell:openExternal.
import { describe, it, expect, vi, beforeEach } from 'vitest';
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

describe('shell bridge (MDPRV-002)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('routes shell.openExternal to shell:openExternal with the URL only', async () => {
    await api.shell.openExternal('https://example.com/');
    expect(invoke.mock.calls).toEqual([[IPC.SHELL_OPEN_EXTERNAL, 'https://example.com/']]);
    expect(IPC.SHELL_OPEN_EXTERNAL).toBe('shell:openExternal');
  });
});
