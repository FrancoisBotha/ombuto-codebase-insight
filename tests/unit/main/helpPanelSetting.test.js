// HELP-006 (epic 21 FR-144): the help panel's open state and width are app
// settings, persisted in main with electron-store (createHelpPanelStore /
// openHelpPanelStore), read and saved over their own IPC channels, the preload
// bridge and the renderer data seam (plain arguments only).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';
import {
  HELP_PANEL_DEFAULT_WIDTH,
  HELP_PANEL_MIN_WIDTH,
  HELP_PANEL_MAX_WIDTH,
  clampHelpPanelWidth,
} from '../../../src/shared/help/helpPanel.js';
import { createHelpPanelStore, openHelpPanelStore } from '../../../src/main/settings/helpPanelStore.js';
import { getHelpPanel, saveHelpPanel } from '../../../src/renderer/data/insightData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('help panel width bounds', () => {
  it('defaults to 340 px and clamps to 280–560 px', () => {
    expect(HELP_PANEL_DEFAULT_WIDTH).toBe(340);
    expect(HELP_PANEL_MIN_WIDTH).toBe(280);
    expect(HELP_PANEL_MAX_WIDTH).toBe(560);
    expect(clampHelpPanelWidth(100)).toBe(280);
    expect(clampHelpPanelWidth(900)).toBe(560);
    expect(clampHelpPanelWidth(401.6)).toBe(402);
    expect(clampHelpPanelWidth('wide')).toBe(340);
    expect(clampHelpPanelWidth(Number.NaN)).toBe(340);
  });
});

describe('help panel store', () => {
  it('needs a get/set store', () => {
    expect(() => createHelpPanelStore({})).toThrow(TypeError);
  });

  it('defaults to closed at 340 px', () => {
    const s = createHelpPanelStore({ store: memoryStore() });
    expect(s.get()).toEqual({ open: false, width: 340 });
  });

  it('saves open and width separately, clamping the width', () => {
    const s = createHelpPanelStore({ store: memoryStore() });
    expect(s.set({ open: true })).toEqual({ open: true, width: 340 });
    expect(s.set({ width: 1000 })).toEqual({ open: true, width: 560 });
    expect(s.set({ width: 300 })).toEqual({ open: true, width: 300 });
    expect(s.get()).toEqual({ open: true, width: 300 });
  });

  it('rejects bad values, keeping the stored ones, and reads corrupt values as defaults', () => {
    const s = createHelpPanelStore({ store: memoryStore() });
    s.set({ open: true, width: 400 });
    expect(() => s.set({ open: 'yes' })).toThrow(TypeError);
    expect(() => s.set({ width: 'wide' })).toThrow(TypeError);
    expect(() => s.set(null)).toThrow(TypeError);
    expect(s.get()).toEqual({ open: true, width: 400 });
    const corrupt = createHelpPanelStore({ store: memoryStore({ helpPanel: { open: 'x', width: 'y' } }) });
    expect(corrupt.get()).toEqual({ open: false, width: 340 });
  });

  it('persists across a reopen of the electron-store file (restart)', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-help-panel-'));
    try {
      const first = await openHelpPanelStore({ cwd, name: 'help-panel-test' });
      first.set({ open: true, width: 420 });
      const reopened = await openHelpPanelStore({ cwd, name: 'help-panel-test' });
      expect(reopened.get()).toEqual({ open: true, width: 420 });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('help panel channels and preload bridge', () => {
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

  beforeEach(() => invoke.mockClear());

  it('defines the channels and documents them in the ipcChannels header', () => {
    expect(IPC.SETTINGS_HELP_PANEL_GET).toBe('settings:help-panel:get');
    expect(IPC.SETTINGS_HELP_PANEL_SET).toBe('settings:help-panel:set');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_HELP_PANEL_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_HELP_PANEL_SET\b/m);
  });

  it('routes helpPanel / setHelpPanel to their channels', async () => {
    const api = loadPreload();
    await api.settings.helpPanel();
    await api.settings.setHelpPanel({ open: true });
    expect(invoke.mock.calls).toEqual([[IPC.SETTINGS_HELP_PANEL_GET], [IPC.SETTINGS_HELP_PANEL_SET, { open: true }]]);
  });

  it('main opens the store and registers the handlers', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toMatch(/openHelpPanelStore\(/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_HELP_PANEL_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_HELP_PANEL_SET/);
  });
});

describe('help panel data seam', () => {
  const original = globalThis.window;
  afterEach(() => {
    globalThis.window = original;
  });

  it('reads the defaults without a bridge, on an error or a bad value', async () => {
    globalThis.window = undefined;
    expect(await getHelpPanel()).toEqual({ open: false, width: 340 });
    globalThis.window = { insight: { settings: { helpPanel: async () => { throw new Error('x'); } } } };
    expect(await getHelpPanel()).toEqual({ open: false, width: 340 });
    globalThis.window = { insight: { settings: { helpPanel: async () => ({ open: 'x', width: 9999 }) } } };
    expect(await getHelpPanel()).toEqual({ open: false, width: 560 });
    globalThis.window = { insight: { settings: { helpPanel: async () => ({ open: true, width: 400 }) } } };
    expect(await getHelpPanel()).toEqual({ open: true, width: 400 });
  });

  it('saves a plain copy and returns the stored value, null when it cannot', async () => {
    const setHelpPanel = vi.fn(async (v) => ({ open: true, width: 340, ...v }));
    globalThis.window = { insight: { settings: { setHelpPanel } } };
    expect(await saveHelpPanel({ width: 360, extra: () => 1 })).toEqual({ open: true, width: 360 });
    expect(setHelpPanel).toHaveBeenCalledWith({ width: 360 });
    globalThis.window = undefined;
    expect(await saveHelpPanel({ open: true })).toBeNull();
  });
});
