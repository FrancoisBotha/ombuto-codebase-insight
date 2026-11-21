// FLOW-002 (epic 27 FR-167): the per-repo "Entry points" setting. User entry
// points (a file path or path#symbol) are stored in main's electron-store
// keyed by repoId, read and saved over their own IPC channels and the preload
// bridge, and passed to every run as START_RUN.userEntryPoints, where
// Transform applies them (no rebuild: extraction is reused, so changing them
// re-runs Transform's work only). Unknown paths and symbols are kept and
// reported as unresolved from the head commit's metric_entry_point_user rows.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import {
  MAX_USER_ENTRY_POINTS,
  normaliseUserEntryPoint,
  normaliseUserEntryPoints,
} from '../../../src/shared/files/userEntryPoints.js';
import { createEntryPointsStore } from '../../../src/main/settings/entryPointsStore.js';
import { createEntryPointsHandlers } from '../../../src/main/settings/entryPointsIpc.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('normaliseUserEntryPoint', () => {
  it('accepts a file path or path#symbol, with forward slashes and no leading ./', () => {
    expect(normaliseUserEntryPoint('src/cli.js')).toEqual({ ok: true, value: 'src/cli.js' });
    expect(normaliseUserEntryPoint(' .\\src\\jobs\\run.py#Runner.start ')).toEqual({ ok: true, value: 'src/jobs/run.py#Runner.start' });
    expect(normaliseUserEntryPoint('/src/a.go#')).toEqual({ ok: true, value: 'src/a.go' });
  });

  it('rejects empty, non-string, parent-folder and symbol-only entries', () => {
    for (const bad of ['', '   ', '#main', '../x.js', 'a/../../x.js', 42, null]) {
      expect(normaliseUserEntryPoint(bad).ok, String(bad)).toBe(false);
    }
  });

  it('normalises a list, dropping duplicates and invalid entries in order', () => {
    expect(normaliseUserEntryPoints(['b.js', './a.js#f', 'b.js', '', 7])).toEqual(['b.js', 'a.js#f']);
    expect(normaliseUserEntryPoints('nope')).toEqual([]);
    expect(MAX_USER_ENTRY_POINTS).toBeGreaterThanOrEqual(100);
  });
});

describe('entry points store', () => {
  it('needs a get/set store', () => {
    expect(() => createEntryPointsStore({})).toThrow(TypeError);
  });

  it('stores lists per repo, normalised, and returns [] when unset', () => {
    const backing = memoryStore();
    const s = createEntryPointsStore({ store: backing });
    expect(s.get(REPO_A)).toEqual([]);
    expect(s.set(REPO_A, ['./src/cli.js', 'src/app.py#main'])).toEqual(['src/cli.js', 'src/app.py#main']);
    expect(s.get(REPO_A)).toEqual(['src/cli.js', 'src/app.py#main']);
    expect(s.get(REPO_B)).toEqual([]);
    s.remove(REPO_A);
    expect(s.get(REPO_A)).toEqual([]);
  });

  it('rejects an invalid entry, storing nothing, and keeps unknown-but-valid paths', () => {
    const backing = memoryStore();
    const s = createEntryPointsStore({ store: backing });
    expect(() => s.set(REPO_A, ['ok.js', '../bad.js'])).toThrow(/bad\.js/);
    expect(s.get(REPO_A)).toEqual([]);
    expect(s.set(REPO_A, ['does/not/exist.rs#nothing'])).toEqual(['does/not/exist.rs#nothing']);
  });

  it('reads a corrupt stored value as []', () => {
    const s = createEntryPointsStore({ store: memoryStore({ entryPoints: { [REPO_A]: 'oops' } }) });
    expect(s.get(REPO_A)).toEqual([]);
  });
});

describe('entry points IPC handlers', () => {
  const setup = ({ repo = { repoId: REPO_A }, applied = null } = {}) => {
    const store = createEntryPointsStore({ store: memoryStore() });
    const handlers = createEntryPointsHandlers({ entryPoints: store, currentRepo: () => repo, readApplied: () => applied });
    return { store, handlers };
  };

  it('returns null / an error with no repo open', () => {
    const { handlers } = setup({ repo: null });
    expect(handlers.get()).toBeNull();
    expect(handlers.set(['a.js'])).toEqual({ ok: false, message: expect.any(String) });
  });

  it('saves and reports each entry with its status from the head commit, unresolved ones kept', () => {
    const applied = [
      { spec: 'src/cli.js', status: 'resolved', entryId: 'user:src/cli.js#<module>' },
      { spec: 'src/gone.js', status: 'unknown_path', entryId: null },
    ];
    const { handlers, store } = setup({ applied });
    const saved = handlers.set(['src/cli.js', 'src/gone.js', 'src/new.py#main']);
    expect(saved).toEqual({ ok: true, entries: ['src/cli.js', 'src/gone.js', 'src/new.py#main'], pending: true });
    expect(store.get(REPO_A)).toEqual(['src/cli.js', 'src/gone.js', 'src/new.py#main']);
    expect(handlers.get()).toEqual({
      entries: [
        { spec: 'src/cli.js', status: 'resolved', resolved: true },
        { spec: 'src/gone.js', status: 'unknown_path', resolved: false },
        { spec: 'src/new.py#main', status: 'pending', resolved: null },
      ],
      pending: true,
    });
  });

  it('is not pending once the head commit applied the saved list', () => {
    const { handlers } = setup({ applied: [{ spec: 'a.js', status: 'resolved', entryId: 'user:a.js#<module>' }] });
    handlers.set(['a.js']);
    expect(handlers.get()).toEqual({ entries: [{ spec: 'a.js', status: 'resolved', resolved: true }], pending: false });
  });

  it('returns the validation message for an invalid entry', () => {
    const { handlers } = setup();
    expect(handlers.set(['../x.js'])).toEqual({ ok: false, message: expect.stringMatching(/x\.js/) });
  });
});

describe('entry points wiring (text contracts)', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('defines the IPC channels and documents them in the ipcChannels header', () => {
    expect(IPC.SETTINGS_ENTRY_POINTS_GET).toBe('settings:entry-points:get');
    expect(IPC.SETTINGS_ENTRY_POINTS_SET).toBe('settings:entry-points:set');
    const text = read('src/shared/ipcChannels.js');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_ENTRY_POINTS_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_ENTRY_POINTS_SET\b/m);
    expect(text).toMatch(/userEntryPoints/);
  });

  it('exposes get/save on the preload bridge and handles both channels in main, passing the list to every run', () => {
    const preload = read('src/preload/preload.cjs');
    expect(preload).toMatch(/entryPoints:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_ENTRY_POINTS_GET\)/);
    expect(preload).toMatch(/setEntryPoints:\s*\(entries\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_ENTRY_POINTS_SET, entries\)/);
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_ENTRY_POINTS_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_ENTRY_POINTS_SET/);
    expect(main).toMatch(/userEntryPoints:\s*entryPoints\.get\(msg\.repoId\)/);
    expect(read('src/worker/pipeline.js')).toMatch(/userEntryPoints/);
  });
});
