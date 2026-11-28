// NPX-002: the preload bridge's launch-open calls. takeLaunchOpen invokes
// app:launch-open (main opens a waiting command-line path through openRepo);
// onLaunchOpen subscribes to the push that says a path is waiting.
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

describe('launch-open bridge (NPX-002)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    on.mockClear();
    removeListener.mockClear();
    api = loadPreload();
  });

  it('takeLaunchOpen invokes app:launch-open with no arguments', async () => {
    await api.repo.takeLaunchOpen();
    expect(invoke.mock.calls).toEqual([[IPC.APP_LAUNCH_OPEN]]);
  });

  it('onLaunchOpen subscribes to app:launch-open-event and returns an unsubscribe', () => {
    const cb = vi.fn();
    const off = api.repo.onLaunchOpen(cb);
    expect(on).toHaveBeenCalledWith(IPC.APP_LAUNCH_OPEN_EVENT, expect.any(Function));
    on.mock.calls[0][1]({}, undefined);
    expect(cb).toHaveBeenCalled();
    off();
    expect(removeListener).toHaveBeenCalledWith(IPC.APP_LAUNCH_OPEN_EVENT, on.mock.calls[0][1]);
  });
});
