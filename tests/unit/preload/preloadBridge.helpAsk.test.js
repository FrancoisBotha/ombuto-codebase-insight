// HELP-008: the preload bridge exposes help.ask, help.cancel and help.onEvent
// over help:ask, help:cancel and the help:event stream.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');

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

describe('help chatbot bridge (HELP-008)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    on.mockClear();
    api = loadPreload();
  });

  it('routes help.ask and help.cancel to their channels', async () => {
    const request = { screen: 'hotspots', question: 'Why?', descriptor: { selection: null } };
    await api.help.ask(request);
    await api.help.cancel('help-1');
    expect(invoke.mock.calls).toEqual([
      [IPC.HELP_ASK, request],
      [IPC.HELP_CANCEL, 'help-1'],
    ]);
    expect(IPC.HELP_ASK).toBe('help:ask');
    expect(IPC.HELP_CANCEL).toBe('help:cancel');
  });

  it('subscribes help.onEvent to the help event channel', () => {
    const off = api.help.onEvent(() => {});
    expect(on.mock.calls[0][0]).toBe(IPC.HELP_EVENT);
    expect(typeof off).toBe('function');
  });
});
