// OVHS-006 (epic 5, FR-150): the per-repo "single-owner risks" setting,
// stored in main's electron-store keyed by repoId ('auto' = nothing stored),
// read and saved over its own IPC channels, the preload bridge and the
// renderer data seam (plain arguments only), and passed to every run.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createOwnershipRisksStore, openOwnershipRisksStore } from '../../../src/main/settings/ownershipRisksStore.js';
import { createOwnershipRisksHandlers } from '../../../src/main/settings/ownershipRisksIpc.js';
import { getOwnershipRisks, saveOwnershipRisks } from '../../../src/renderer/data/insightData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('ownership risks store', () => {
  it('needs a get/set store', () => {
    expect(() => createOwnershipRisksStore({})).toThrow(TypeError);
  });

  it("defaults to 'auto' with nothing stored", () => {
    const backing = memoryStore();
    const s = createOwnershipRisksStore({ store: backing });
    expect(s.get(REPO_A)).toBe('auto');
    expect(backing.data).toEqual({});
  });

  it('stores true / false per repo, and auto removes the entry', () => {
    const backing = memoryStore();
    const s = createOwnershipRisksStore({ store: backing });
    expect(s.set(REPO_A, false)).toBe(false);
    expect(s.set(REPO_B, true)).toBe(true);
    expect(s.get(REPO_A)).toBe(false);
    expect(s.get(REPO_B)).toBe(true);
    expect(s.get('c'.repeat(32))).toBe('auto');
    expect(s.set(REPO_A, 'auto')).toBe('auto');
    expect(s.get(REPO_A)).toBe('auto');
    expect(Object.keys(backing.data.ownershipRisks)).toEqual([REPO_B]);
  });

  it('rejects anything else, and reads a corrupt value as auto', () => {
    const s = createOwnershipRisksStore({ store: memoryStore() });
    expect(() => s.set(REPO_A, 'yes')).toThrow(TypeError);
    expect(() => s.set('', true)).toThrow(TypeError);
    expect(s.get(REPO_A)).toBe('auto');
    const corrupt = createOwnershipRisksStore({ store: memoryStore({ ownershipRisks: { [REPO_A]: 'nope' } }) });
    expect(corrupt.get(REPO_A)).toBe('auto');
  });

  it('persists per repo across a reopen of the electron-store file', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-ownership-'));
    try {
      const first = await openOwnershipRisksStore({ cwd, name: 'ownership-test' });
      first.set(REPO_A, false);
      const reopened = await openOwnershipRisksStore({ cwd, name: 'ownership-test' });
      expect(reopened.get(REPO_A)).toBe(false);
      expect(reopened.get(REPO_B)).toBe('auto');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('ownership risks IPC handlers', () => {
  it('get returns the open repo setting, null without a repo', () => {
    const store = createOwnershipRisksStore({ store: memoryStore() });
    let repo = { repoId: REPO_A };
    const h = createOwnershipRisksHandlers({ ownershipRisks: store, currentRepo: () => repo });
    expect(h.get()).toBe('auto');
    store.set(REPO_A, true);
    expect(h.get()).toBe(true);
    repo = null;
    expect(h.get()).toBeNull();
  });

  it('set validates and saves for the open repo only', () => {
    const store = createOwnershipRisksStore({ store: memoryStore() });
    let repo = { repoId: REPO_A };
    const h = createOwnershipRisksHandlers({ ownershipRisks: store, currentRepo: () => repo });
    expect(h.set(false)).toEqual({ ok: true, setting: false });
    expect(store.get(REPO_A)).toBe(false);
    expect(store.get(REPO_B)).toBe('auto');
    expect(h.set('maybe')).toMatchObject({ ok: false });
    expect(store.get(REPO_A)).toBe(false);
    repo = null;
    expect(h.set(true)).toMatchObject({ ok: false });
  });
});

describe('ownership risks channels and preload bridge', () => {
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
    expect(IPC.SETTINGS_OWNERSHIP_RISKS_GET).toBe('settings:ownership-risks:get');
    expect(IPC.SETTINGS_OWNERSHIP_RISKS_SET).toBe('settings:ownership-risks:set');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_OWNERSHIP_RISKS_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_OWNERSHIP_RISKS_SET\b/m);
  });

  it('routes ownershipRisks / setOwnershipRisks to their channels with plain arguments', async () => {
    const api = loadPreload();
    await api.settings.ownershipRisks();
    await api.settings.setOwnershipRisks(false);
    expect(invoke.mock.calls).toEqual([[IPC.SETTINGS_OWNERSHIP_RISKS_GET], [IPC.SETTINGS_OWNERSHIP_RISKS_SET, false]]);
  });

  it('main registers the handlers and passes the setting to every run', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_OWNERSHIP_RISKS_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_OWNERSHIP_RISKS_SET/);
    expect(main).toMatch(/ownershipRisks:\s*ownershipRisks\.get\(msg\.repoId\)/);
  });
});

describe('ownership risks data seam', () => {
  const original = globalThis.window;
  afterEach(() => {
    globalThis.window = original;
  });

  it("reads 'auto' without a bridge or on a bad value", async () => {
    globalThis.window = undefined;
    expect(await getOwnershipRisks()).toBe('auto');
    globalThis.window = { insight: { settings: { ownershipRisks: async () => 'garbage' } } };
    expect(await getOwnershipRisks()).toBe('auto');
    globalThis.window = { insight: { settings: { ownershipRisks: async () => false } } };
    expect(await getOwnershipRisks()).toBe(false);
  });

  it('saves with a plain argument and returns the result', async () => {
    const setOwnershipRisks = vi.fn(async (v) => ({ ok: true, setting: v }));
    globalThis.window = { insight: { settings: { setOwnershipRisks } } };
    expect(await saveOwnershipRisks(true)).toEqual({ ok: true, setting: true });
    expect(setOwnershipRisks).toHaveBeenCalledWith(true);
    globalThis.window = undefined;
    expect(await saveOwnershipRisks(true)).toMatchObject({ ok: false });
  });
});
