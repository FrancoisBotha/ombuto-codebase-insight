// NAV-002 (epic 23 FR-156): main forwards the BrowserWindow app-command events
// browser-backward / browser-forward (mouse side buttons on Windows) to the
// renderer on NAV_COMMAND_EVENT, and the preload bridge exposes them.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { attachNavCommands, navDirection } from '../../../src/main/navCommands.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function fakeWindow() {
  const handlers = {};
  return {
    handlers,
    on: (name, fn) => { handlers[name] = fn; },
    isDestroyed: () => false,
    webContents: { send: vi.fn() },
  };
}

describe('navDirection', () => {
  it('maps the browser app-commands only', () => {
    expect(navDirection('browser-backward')).toBe('back');
    expect(navDirection('browser-forward')).toBe('forward');
    expect(navDirection('browser-refresh')).toBe(null);
    expect(navDirection(undefined)).toBe(null);
  });
});

describe('attachNavCommands', () => {
  it('forwards browser-backward / browser-forward to the window renderer', () => {
    const win = fakeWindow();
    attachNavCommands(win);
    expect(typeof win.handlers['app-command']).toBe('function');
    win.handlers['app-command']({}, 'browser-backward');
    win.handlers['app-command']({}, 'browser-forward');
    expect(win.webContents.send.mock.calls).toEqual([
      [IPC.NAV_COMMAND_EVENT, 'back'],
      [IPC.NAV_COMMAND_EVENT, 'forward'],
    ]);
  });

  it('ignores other app-commands and destroyed windows', () => {
    const win = fakeWindow();
    attachNavCommands(win);
    win.handlers['app-command']({}, 'media-play-pause');
    win.isDestroyed = () => true;
    win.handlers['app-command']({}, 'browser-backward');
    expect(win.webContents.send).not.toHaveBeenCalled();
  });

  it('is attached to the main window in main.js', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(text).toMatch(/attachNavCommands\(\s*win\s*\)/);
  });
});

describe('preload nav bridge', () => {
  it('exposes nav.onCommand subscribed to NAV_COMMAND_EVENT, returning an unsubscribe', () => {
    const exposed = {};
    const on = vi.fn();
    const removeListener = vi.fn();
    const electronMock = {
      contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
      ipcRenderer: { invoke: vi.fn(), send: vi.fn(), on, removeListener },
      webUtils: { getPathForFile: vi.fn() },
    };
    const require = createRequire(import.meta.url);
    const Module = require('node:module');
    const original = Module._load;
    const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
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
    const cb = vi.fn();
    const off = exposed.insight.nav.onCommand(cb);
    expect(on.mock.calls[0][0]).toBe(IPC.NAV_COMMAND_EVENT);
    on.mock.calls[0][1]({}, 'back');
    expect(cb).toHaveBeenCalledWith('back');
    off();
    expect(removeListener.mock.calls[0][0]).toBe(IPC.NAV_COMMAND_EVENT);
  });
});
