// SECF-008 (epic 29 FR-177): the per-repo security suppression rules (rule id
// and optional path glob), stored in main's electron-store next to the repo's
// exclusions (the same `exclusions` file, keyed by repoId), listed, added and
// removed over their own IPC channels, the preload bridge and insightData, and
// passed to every run as START_RUN.securitySuppressions. Transform applies
// them; they are not a rebuild key, so changing them re-matches no blob.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createSecuritySuppressionsStore, openSecuritySuppressionsStore } from '../../../src/main/settings/securitySuppressionsStore.js';
import { createSecuritySuppressionsHandlers } from '../../../src/main/settings/securitySuppressionsIpc.js';
import { openExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('security suppressions store', () => {
  it('needs a get/set store', () => {
    expect(() => createSecuritySuppressionsStore({})).toThrow(TypeError);
    expect(() => createSecuritySuppressionsStore()).toThrow(TypeError);
  });

  it('adds and removes rules per repo, normalised, and returns [] when unset', () => {
    const s = createSecuritySuppressionsStore({ store: memoryStore() });
    expect(s.get(REPO_A)).toEqual([]);
    expect(s.add(REPO_A, { ruleId: 'js-eval' })).toEqual([{ ruleId: 'js-eval', path: null }]);
    expect(s.add(REPO_A, { ruleId: 'js-weak-hash', path: './test/' })).toEqual([
      { ruleId: 'js-eval', path: null },
      { ruleId: 'js-weak-hash', path: 'test/' },
    ]);
    // Adding the same rule again is a no-op.
    expect(s.add(REPO_A, { ruleId: 'js-weak-hash', path: 'test/' })).toHaveLength(2);
    expect(s.get(REPO_B)).toEqual([]);
    expect(s.remove(REPO_A, { ruleId: 'js-weak-hash', path: 'test/' })).toEqual([{ ruleId: 'js-eval', path: null }]);
    expect(s.remove(REPO_A, { ruleId: 'not-there' })).toEqual([{ ruleId: 'js-eval', path: null }]);
    s.clear(REPO_A);
    expect(s.get(REPO_A)).toEqual([]);
  });

  it('rejects an invalid rule, storing nothing', () => {
    const s = createSecuritySuppressionsStore({ store: memoryStore() });
    expect(() => s.add(REPO_A, { ruleId: 'bad id' })).toThrow(TypeError);
    expect(() => s.add(REPO_A, { ruleId: 'ok', path: '../up/' })).toThrow(TypeError);
    expect(() => s.add('', { ruleId: 'ok' })).toThrow(TypeError);
    expect(s.get(REPO_A)).toEqual([]);
  });

  it('reads a corrupt stored value as [] and drops corrupt entries', () => {
    expect(createSecuritySuppressionsStore({ store: memoryStore({ securitySuppressions: 'oops' }) }).get(REPO_A)).toEqual([]);
    const s = createSecuritySuppressionsStore({
      store: memoryStore({ securitySuppressions: { [REPO_A]: [{ ruleId: 'ok' }, 5, { ruleId: '' }] } }),
    });
    expect(s.get(REPO_A)).toEqual([{ ruleId: 'ok', path: null }]);
  });

  it('persists across restarts in the exclusions file, next to the exclusions, without disturbing them', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secf008-'));
    try {
      const exclusions = await openExclusionsStore({ cwd });
      exclusions.set(REPO_A, ['vendor/']);
      const first = await openSecuritySuppressionsStore({ cwd });
      first.add(REPO_A, { ruleId: 'js-eval', path: 'test/' });

      // A "restart": fresh store objects over the same files.
      const second = await openSecuritySuppressionsStore({ cwd });
      expect(second.get(REPO_A)).toEqual([{ ruleId: 'js-eval', path: 'test/' }]);
      const exclusionsAgain = await openExclusionsStore({ cwd });
      expect(exclusionsAgain.get(REPO_A)).toEqual(['vendor/']);

      // One file holds both lists.
      expect(fs.readdirSync(cwd)).toEqual(['exclusions.json']);
      const onDisk = JSON.parse(fs.readFileSync(path.join(cwd, 'exclusions.json'), 'utf8'));
      expect(onDisk.exclusions[REPO_A]).toEqual(['vendor/']);
      expect(onDisk.securitySuppressions[REPO_A]).toEqual([{ ruleId: 'js-eval', path: 'test/' }]);

      // Saving exclusions afterwards keeps the suppressions.
      exclusionsAgain.set(REPO_A, ['vendor/', 'dist/']);
      expect((await openSecuritySuppressionsStore({ cwd })).get(REPO_A)).toEqual([{ ruleId: 'js-eval', path: 'test/' }]);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('security suppressions IPC handlers', () => {
  const setup = ({ repo = { repoId: REPO_A } } = {}) => {
    const store = createSecuritySuppressionsStore({ store: memoryStore() });
    const handlers = createSecuritySuppressionsHandlers({ suppressions: store, currentRepo: () => repo });
    return { store, handlers };
  };

  it('needs the store and currentRepo', () => {
    expect(() => createSecuritySuppressionsHandlers({})).toThrow(TypeError);
    expect(() => createSecuritySuppressionsHandlers({ suppressions: createSecuritySuppressionsStore({ store: memoryStore() }) })).toThrow(TypeError);
  });

  it('returns null / an error with no repo open', () => {
    const { handlers } = setup({ repo: null });
    expect(handlers.list()).toBeNull();
    expect(handlers.add({ ruleId: 'js-eval' })).toEqual({ ok: false, message: expect.any(String) });
    expect(handlers.remove({ ruleId: 'js-eval' })).toEqual({ ok: false, message: expect.any(String) });
  });

  it('lists, adds and removes the open repo rules; a change is pending until re-analysis', () => {
    const { handlers, store } = setup();
    expect(handlers.list()).toEqual({ rules: [] });
    expect(handlers.add({ ruleId: 'js-eval', path: 'test/' })).toEqual({ ok: true, rules: [{ ruleId: 'js-eval', path: 'test/' }], pending: true });
    expect(store.get(REPO_A)).toEqual([{ ruleId: 'js-eval', path: 'test/' }]);
    expect(handlers.list()).toEqual({ rules: [{ ruleId: 'js-eval', path: 'test/' }] });
    expect(handlers.remove({ ruleId: 'js-eval', path: 'test/' })).toEqual({ ok: true, rules: [], pending: true });
  });

  it('returns the validation message for an invalid rule', () => {
    const { handlers } = setup();
    expect(handlers.add({ ruleId: 'x', path: '../up/' })).toEqual({ ok: false, message: expect.stringMatching(/up/) });
  });
});

describe('security suppressions wiring (text contracts)', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('defines the IPC channels and documents them in the ipcChannels header', () => {
    expect(IPC.SETTINGS_SECURITY_SUPPRESSIONS_LIST).toBe('settings:security-suppressions:list');
    expect(IPC.SETTINGS_SECURITY_SUPPRESSIONS_ADD).toBe('settings:security-suppressions:add');
    expect(IPC.SETTINGS_SECURITY_SUPPRESSIONS_REMOVE).toBe('settings:security-suppressions:remove');
    const text = read('src/shared/ipcChannels.js');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_SECURITY_SUPPRESSIONS_LIST\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_SECURITY_SUPPRESSIONS_ADD\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_SECURITY_SUPPRESSIONS_REMOVE\b/m);
    expect(text).toMatch(/securitySuppressions\?/);
  });

  it('exposes list/add/remove on the preload bridge and handles the channels in main, passing the rules to every run', () => {
    const preload = read('src/preload/preload.cjs');
    expect(preload).toMatch(/securitySuppressions:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_LIST\)/);
    expect(preload).toMatch(/addSecuritySuppression:\s*\(rule\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_ADD, rule\)/);
    expect(preload).toMatch(/removeSecuritySuppression:\s*\(rule\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_REMOVE, rule\)/);
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_LIST/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_ADD/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_SECURITY_SUPPRESSIONS_REMOVE/);
    expect(main).toMatch(/securitySuppressions:\s*securitySuppressions\.get\(msg\.repoId\)/);
    expect(read('src/worker/pipeline.js')).toMatch(/securitySuppressions/);
    expect(read('src/worker/stageRunner.js')).toMatch(/securitySuppressions/);
  });
});
