// DBTAB-002 (epic 37 FR-205, NFR-071): one main-side implementation for every
// repo-data delete. deleteRepoData removes <userData>/repos/<id> only;
// forgetRepo also removes the recents entry and every per-repo setting.
// Deletion is confined to <userData>/repos/<32-hex id> and is refused for
// anything else (bad ids, traversal, symlinked / junctioned folders).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import * as repoForgetModule from '../../../src/main/repo/repoForget.js';
import { createRepoForget, isValidRepoDataId } from '../../../src/main/repo/repoForget.js';
import { createRecentsStore } from '../../../src/main/repo/recentsStore.js';
import { createExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';
import { createOwnershipRisksStore } from '../../../src/main/settings/ownershipRisksStore.js';
import { createEntryPointsStore } from '../../../src/main/settings/entryPointsStore.js';
import { createAnalysisStagesStore } from '../../../src/main/settings/analysisStagesStore.js';
import { createRepoPreferencesStore } from '../../../src/main/settings/repoPreferencesStore.js';
import { createEgressAllowlistStore } from '../../../src/main/settings/egressAllowlistStore.js';
import { createSecuritySuppressionsStore } from '../../../src/main/settings/securitySuppressionsStore.js';
import { createReportSettingsStore } from '../../../src/main/report/reportSettingsStore.js';
import { SETTINGS_SWATCHES } from '../../../src/shared/settings/titleBarSwatches.js';

const ID = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);

function memoryStore() {
  const data = new Map();
  return {
    get: (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    set: (key, value) => data.set(key, structuredClone(value)),
  };
}

function makeStores() {
  return {
    exclusions: createExclusionsStore({ store: memoryStore() }),
    ownershipRisks: createOwnershipRisksStore({ store: memoryStore() }),
    entryPoints: createEntryPointsStore({ store: memoryStore() }),
    analysisStages: createAnalysisStagesStore({ store: memoryStore() }),
    repoPreferences: createRepoPreferencesStore({ store: memoryStore(), defaults: () => ({}) }),
    egressAllowlist: createEgressAllowlistStore({ store: memoryStore() }),
    securitySuppressions: createSecuritySuppressionsStore({ store: memoryStore() }),
    reportSettings: createReportSettingsStore({ store: memoryStore() }),
  };
}

function fillSettings(stores, id) {
  stores.exclusions.set(id, ['dist/**']);
  stores.ownershipRisks.set(id, true);
  stores.entryPoints.set(id, ['src/cli.js']);
  stores.analysisStages.set(id, { embed_code: false });
  stores.repoPreferences.set(id, { titleBarColor: SETTINGS_SWATCHES[0] });
  stores.egressAllowlist.add(id, { kind: 'host', value: 'api.example.com' });
  stores.securitySuppressions.add(id, { ruleId: 'js-eval' });
  stores.reportSettings.set(id, { includeNames: true });
}

/** What every store returns for `id`, plus repoPreferences.has(id). */
function snapshot(stores, id) {
  const out = {};
  for (const [name, store] of Object.entries(stores)) out[name] = store.get(id);
  out.repoPreferencesHas = stores.repoPreferences.has(id);
  return out;
}

let tmp;
let userData;
let reposRoot;
let outside;
let analysedRepo;
let recents;
let stores;
let running;
let session;
let opener;

function writeDb(id) {
  const dir = path.join(reposRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'insight.db'), 'db');
  fs.writeFileSync(path.join(dir, 'insight.db-wal'), 'wal');
  return dir;
}

function make(overrides = {}) {
  return createRepoForget({
    userDataPath: userData,
    recents,
    stores,
    isRunning: (id) => running.has(id),
    session,
    opener,
    sleep: () => Promise.resolve(),
    ...overrides,
  });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-forget-'));
  userData = path.join(tmp, 'userData');
  reposRoot = path.join(userData, 'repos');
  outside = path.join(tmp, 'outside');
  analysedRepo = path.join(tmp, 'my-repo');
  fs.mkdirSync(reposRoot, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
  fs.mkdirSync(analysedRepo, { recursive: true });
  fs.writeFileSync(path.join(analysedRepo, 'README.md'), 'source');
  recents = createRecentsStore({ store: memoryStore() });
  stores = makeStores();
  running = new Set();
  let sessionId = null;
  session = { repoId: vi.fn(() => sessionId), close: vi.fn(() => { sessionId = null; }), _set: (v) => { sessionId = v; } };
  let current = null;
  opener = { current: vi.fn(() => current), close: vi.fn(() => { current = null; }), _set: (v) => { current = v; } };
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('repoForget module', () => {
  it('exports deleteRepoData(repoId) and forgetRepo(repoId)', () => {
    expect(typeof repoForgetModule.deleteRepoData).toBe('function');
    expect(typeof repoForgetModule.forgetRepo).toBe('function');
    expect(typeof repoForgetModule.configureRepoForget).toBe('function');
  });

  it('the module-level functions use the configured dependencies', async () => {
    writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    repoForgetModule.configureRepoForget({
      userDataPath: userData, recents, stores, isRunning: () => false, session, opener, sleep: () => Promise.resolve(),
    });
    expect(await repoForgetModule.deleteRepoData(ID)).toMatchObject({ ok: true });
    expect(fs.existsSync(path.join(reposRoot, ID))).toBe(false);
    expect(recents.get(ID)).not.toBeNull();
    writeDb(ID);
    expect(await repoForgetModule.forgetRepo(ID)).toMatchObject({ ok: true });
    expect(recents.get(ID)).toBeNull();
  });
});

describe('path safety (NFR-071)', () => {
  it.each(['deleteRepoData', 'forgetRepo'])('%s refuses a redirected repos root', async (operation) => {
    const outsideRepo = path.join(outside, ID);
    fs.mkdirSync(outsideRepo);
    fs.writeFileSync(path.join(outsideRepo, 'precious.txt'), 'keep me');
    fs.rmdirSync(reposRoot);
    fs.symlinkSync(outside, reposRoot, process.platform === 'win32' ? 'junction' : 'dir');
    const result = await make()[operation](ID);
    expect(result).toMatchObject({ ok: false, reason: 'unsafe-path' });
    expect(fs.readFileSync(path.join(outsideRepo, 'precious.txt'), 'utf8')).toBe('keep me');
  });

  it.each(['deleteRepoData', 'forgetRepo'])('%s rechecks containment after a lock retry', async (operation) => {
    writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const before = snapshot(stores, ID);
    const outsideRepo = path.join(outside, ID);
    fs.mkdirSync(outsideRepo);
    fs.writeFileSync(path.join(outsideRepo, 'precious.txt'), 'keep me');
    const rm = vi.fn().mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }))
      .mockImplementation((...args) => fs.promises.rm(...args));
    const sleep = async () => {
      fs.renameSync(reposRoot, path.join(userData, 'original-repos'));
      fs.symlinkSync(outside, reposRoot, process.platform === 'win32' ? 'junction' : 'dir');
    };
    const result = await make({ rm, sleep })[operation](ID);
    expect(result).toMatchObject({ ok: false, reason: 'unsafe-path' });
    expect(rm).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(outsideRepo, 'precious.txt'), 'utf8')).toBe('keep me');
    expect(recents.get(ID)).not.toBeNull();
    expect(snapshot(stores, ID)).toEqual(before);
  });

  const badIds = [
    ['too short', 'a'.repeat(31)],
    ['too long', 'a'.repeat(33)],
    ['16 hex (valid for insightDb, not here)', 'a'.repeat(16)],
    ['non-hex', 'g'.repeat(32)],
    ['upper-case hex', 'A'.repeat(32)],
    ['dot dot', '..'],
    ['traversal', `../${'a'.repeat(29)}`],
    ['traversal to outside', '../../outside'],
    ['forward slash', `${'a'.repeat(16)}/${'a'.repeat(15)}`],
    ['back slash', `${'a'.repeat(16)}\\${'a'.repeat(15)}`],
    ['absolute path', outsidePathPlaceholder()],
    ['empty', ''],
    ['not a string', 42],
    ['null', null],
  ];

  function outsidePathPlaceholder() {
    return path.join(os.tmpdir(), 'x');
  }

  it.each(badIds)('refuses a %s id and deletes nothing', async (_label, id) => {
    writeDb(ID);
    const forget = make();
    for (const fn of [forget.deleteRepoData, forget.forgetRepo]) {
      const result = await fn(id);
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('invalid-id');
      expect(result.message).toMatch(/repository id/i);
    }
    expect(fs.existsSync(path.join(outside, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(reposRoot, ID, 'insight.db'))).toBe(true);
    expect(fs.existsSync(path.join(analysedRepo, 'README.md'))).toBe(true);
  });

  it('isValidRepoDataId accepts exactly 32 lower-case hex characters', () => {
    expect(isValidRepoDataId(ID)).toBe(true);
    expect(isValidRepoDataId('0123456789abcdef0123456789abcdef')).toBe(true);
    for (const [, id] of badIds) expect(isValidRepoDataId(id)).toBe(false);
  });

  it('refuses a repo folder that is a symlink / junction pointing outside repos/', async () => {
    fs.symlinkSync(outside, path.join(reposRoot, ID), process.platform === 'win32' ? 'junction' : 'dir');
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const before = snapshot(stores, ID);
    const forget = make();

    const del = await forget.deleteRepoData(ID);
    expect(del).toMatchObject({ ok: false, reason: 'unsafe-path' });
    const fg = await forget.forgetRepo(ID);
    expect(fg).toMatchObject({ ok: false, reason: 'unsafe-path' });

    expect(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8')).toBe('keep me');
    // A refused forget keeps the recents entry and the settings so nothing is half done.
    expect(recents.get(ID)).not.toBeNull();
    expect(snapshot(stores, ID)).toEqual(before);
  });

  it('refuses a repo folder that is a symlink to another repo folder inside repos/', async () => {
    const otherDir = writeDb(OTHER);
    fs.symlinkSync(otherDir, path.join(reposRoot, ID), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await make().deleteRepoData(ID);
    expect(result).toMatchObject({ ok: false, reason: 'unsafe-path' });
    expect(fs.existsSync(path.join(otherDir, 'insight.db'))).toBe(true);
  });

  it('refuses a repo "folder" that is a plain file', async () => {
    fs.writeFileSync(path.join(reposRoot, ID), 'not a folder');
    const result = await make().deleteRepoData(ID);
    expect(result).toMatchObject({ ok: false, reason: 'unsafe-path' });
    expect(fs.existsSync(path.join(reposRoot, ID))).toBe(true);
  });

  it('a link inside the repo folder is removed without following it', async () => {
    const dir = writeDb(ID);
    fs.symlinkSync(outside, path.join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = await make().deleteRepoData(ID);
    expect(result.ok).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8')).toBe('keep me');
  });

  it('works when <userData>/repos is itself reached through a link (realpath of both sides)', async () => {
    const realData = path.join(tmp, 'real-data');
    fs.mkdirSync(path.join(realData, 'repos'), { recursive: true });
    const linkedUserData = path.join(tmp, 'linked-userData');
    fs.symlinkSync(realData, linkedUserData, process.platform === 'win32' ? 'junction' : 'dir');
    const dir = path.join(realData, 'repos', ID);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'insight.db'), 'db');
    const result = await make({ userDataPath: linkedUserData }).deleteRepoData(ID);
    expect(result.ok).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('only the data folder goes; the analysed repository folder is never touched', async () => {
    writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    const forget = make();
    expect((await forget.forgetRepo(ID)).ok).toBe(true);
    expect(fs.readFileSync(path.join(analysedRepo, 'README.md'), 'utf8')).toBe('source');
    expect(fs.existsSync(reposRoot)).toBe(true);
  });

  it('a missing data folder is not an error', async () => {
    const result = await make().deleteRepoData(ID);
    expect(result.ok).toBe(true);
  });
});

describe('guards and handle closing', () => {
  it('both refuse while the worker reports the repo running, and close nothing', async () => {
    writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    running.add(ID);
    session._set(ID);
    opener._set({ repoId: ID });
    const forget = make();
    for (const fn of [forget.deleteRepoData, forget.forgetRepo]) {
      const result = await fn(ID);
      expect(result).toMatchObject({ ok: false, reason: 'running' });
      expect(result.message).toMatch(/being analysed/i);
    }
    expect(session.close).not.toHaveBeenCalled();
    expect(opener.close).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(reposRoot, ID, 'insight.db'))).toBe(true);
    expect(recents.get(ID)).not.toBeNull();
  });

  it('another repo running does not block', async () => {
    writeDb(ID);
    running.add(OTHER);
    expect((await make().deleteRepoData(ID)).ok).toBe(true);
  });

  it.each(['deleteRepoData', 'forgetRepo'])('%s closes the session DB and the opener current repo before deleting', async (fnName) => {
    const dir = writeDb(ID);
    session._set(ID);
    opener._set({ repoId: ID });
    const order = [];
    session.close.mockImplementation(() => order.push(['session', fs.existsSync(dir)]));
    opener.close.mockImplementation(() => order.push(['opener', fs.existsSync(dir)]));
    const result = await make()[fnName](ID);
    expect(result.ok).toBe(true);
    expect(order).toEqual([['session', true], ['opener', true]]);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('leaves another repo open and its session alone', async () => {
    writeDb(ID);
    session._set(OTHER);
    opener._set({ repoId: OTHER });
    await make().forgetRepo(ID);
    expect(session.close).not.toHaveBeenCalled();
    expect(opener.close).not.toHaveBeenCalled();
  });
});

describe('retries on Windows file locks', () => {
  it.each(['deleteRepoData', 'forgetRepo'])('%s refuses if analysis starts during a lock retry', async (operation) => {
    const dir = writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const before = snapshot(stores, ID);
    const rm = vi.fn().mockRejectedValueOnce(lockError('EBUSY'))
      .mockImplementation((...args) => fs.promises.rm(...args));
    const sleep = async () => { running.add(ID); };

    const result = await make({ rm, sleep })[operation](ID);

    expect(result).toMatchObject({ ok: false, reason: 'running' });
    expect(rm).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(path.join(dir, 'insight.db'))).toBe(true);
    expect(recents.get(ID)).not.toBeNull();
    expect(snapshot(stores, ID)).toEqual(before);
  });

  function lockError(code) {
    return Object.assign(new Error(`${code}: resource busy or locked`), { code });
  }

  it.each(['EBUSY', 'EPERM'])('retries briefly on %s and succeeds when the lock goes', async (code) => {
    writeDb(ID);
    const realRm = fs.promises.rm;
    let calls = 0;
    const rm = vi.fn(async (...args) => {
      calls += 1;
      if (calls < 3) throw lockError(code);
      return realRm(...args);
    });
    const sleep = vi.fn(() => Promise.resolve());
    const result = await make({ rm, sleep }).deleteRepoData(ID);
    expect(result.ok).toBe(true);
    expect(rm).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('gives up after a few tries with a clear error and keeps recents and settings (forget)', async () => {
    writeDb(ID);
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const before = snapshot(stores, ID);
    const rm = vi.fn(async () => { throw lockError('EBUSY'); });
    const result = await make({ rm }).forgetRepo(ID);
    expect(result).toMatchObject({ ok: false, reason: 'locked' });
    expect(result.message).toMatch(/in use/i);
    expect(result.message).toMatch(/try again/i);
    expect(rm.mock.calls.length).toBeGreaterThan(1);
    expect(rm.mock.calls.length).toBeLessThanOrEqual(10);
    expect(recents.get(ID)).not.toBeNull();
    expect(snapshot(stores, ID)).toEqual(before);
  });

  it('does not retry other errors', async () => {
    writeDb(ID);
    const rm = vi.fn(async () => { throw Object.assign(new Error('boom'), { code: 'EIO' }); });
    const result = await make({ rm }).deleteRepoData(ID);
    expect(result).toMatchObject({ ok: false, reason: 'error' });
    expect(result.message).toMatch(/boom/);
    expect(rm).toHaveBeenCalledTimes(1);
  });
});

describe('delete data versus forget repository', () => {
  it('every per-repo store has remove(repoId) that resets the repo to its default', () => {
    const fresh = makeStores();
    fillSettings(stores, ID);
    for (const [name, store] of Object.entries(stores)) {
      expect(typeof store.remove, name).toBe('function');
      store.remove(ID);
      expect(store.get(ID), name).toEqual(fresh[name].get(ID));
    }
  });

  it('the item-level remove(repoId, entry) of the egress and suppressions stores still removes one entry', () => {
    stores.egressAllowlist.add(ID, { kind: 'host', value: 'a.com' });
    stores.egressAllowlist.add(ID, { kind: 'host', value: 'b.com' });
    expect(stores.egressAllowlist.remove(ID, { kind: 'host', value: 'a.com' })).toEqual([{ kind: 'host', value: 'b.com' }]);
    expect(() => stores.egressAllowlist.remove(ID, undefined)).toThrow(TypeError);
    stores.securitySuppressions.add(ID, { ruleId: 'js-eval' });
    stores.securitySuppressions.add(ID, { ruleId: 'js-weak-hash' });
    expect(stores.securitySuppressions.remove(ID, { ruleId: 'js-eval' })).toEqual([{ ruleId: 'js-weak-hash', path: null }]);
    expect(stores.securitySuppressions.remove(ID, undefined)).toEqual([{ ruleId: 'js-weak-hash', path: null }]);
  });

  it('deleteRepoData removes only the data folder; recents and every store are unchanged', async () => {
    const dir = writeDb(ID);
    writeDb(OTHER);
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const before = snapshot(stores, ID);
    const recentsBefore = recents.list();

    const result = await make().deleteRepoData(ID);
    expect(result.ok).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.existsSync(path.join(reposRoot, OTHER, 'insight.db'))).toBe(true);
    expect(recents.list()).toEqual(recentsBefore);
    expect(snapshot(stores, ID)).toEqual(before);
  });

  it('forgetRepo removes the folder, the recents entry and every per-repo setting (each store back to its default)', async () => {
    const dir = writeDb(ID);
    writeDb(OTHER);
    recents.upsert({ path: analysedRepo, repoId: ID });
    recents.upsert({ path: path.join(tmp, 'other'), repoId: OTHER });
    fillSettings(stores, ID);
    fillSettings(stores, OTHER);
    const otherBefore = snapshot(stores, OTHER);
    const defaults = snapshot(makeStores(), ID);

    const result = await make().forgetRepo(ID);
    expect(result.ok).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(recents.get(ID)).toBeNull();
    expect(snapshot(stores, ID)).toEqual(defaults);
    expect(stores.repoPreferences.has(ID)).toBe(false);
    expect(stores.repoPreferences.get(ID)).toEqual(defaults.repoPreferences);
    // Another repo keeps everything.
    expect(recents.get(OTHER)).not.toBeNull();
    expect(snapshot(stores, OTHER)).toEqual(otherBefore);
    expect(fs.existsSync(path.join(reposRoot, OTHER, 'insight.db'))).toBe(true);
  });

  it('forgetRepo works for an orphan id that is not in recents', async () => {
    const dir = writeDb(ID);
    fillSettings(stores, ID);
    expect(recents.get(ID)).toBeNull();
    const result = await make().forgetRepo(ID);
    expect(result.ok).toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    expect(snapshot(stores, ID)).toEqual(snapshot(makeStores(), ID));
  });

  it('forgetRepo still clears settings and recents when there is no data folder', async () => {
    recents.upsert({ path: analysedRepo, repoId: ID });
    fillSettings(stores, ID);
    const result = await make().forgetRepo(ID);
    expect(result.ok).toBe(true);
    expect(recents.get(ID)).toBeNull();
    expect(snapshot(stores, ID)).toEqual(snapshot(makeStores(), ID));
  });

  it('a store whose remove throws is reported, and the other stores are still cleared', async () => {
    writeDb(ID);
    fillSettings(stores, ID);
    const broken = { get: () => 'x', remove: () => { throw new Error('disk full'); } };
    const result = await make({ stores: { ...stores, broken } }).forgetRepo(ID);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/broken/);
    expect(result.message).toMatch(/disk full/);
    expect(snapshot(stores, ID)).toEqual(snapshot(makeStores(), ID));
  });
});

describe('IPC wiring', () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('defines databases:delete-data and databases:forget, documented in the header', () => {
    expect(IPC.DATABASES_DELETE_DATA).toBe('databases:delete-data');
    expect(IPC.DATABASES_FORGET).toBe('databases:forget');
    const text = read('src/shared/ipcChannels.js');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+DATABASES_DELETE_DATA\b/m);
    expect(header).toMatch(/^\/\/\s+DATABASES_FORGET\b/m);
  });

  it('main.js registers both handlers and RECENTS_REMOVE delegates to forgetRepo', () => {
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.DATABASES_DELETE_DATA/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.DATABASES_FORGET/);
    const start = main.indexOf('ipcMain.handle(IPC.RECENTS_REMOVE');
    const body = main.slice(start, main.indexOf('\n});', start));
    expect(body).toMatch(/forgetRepo\(/);
    expect(body).not.toMatch(/removeRepoData|closeSessionDb|opener\.close/);
    expect(body).toMatch(/recents: recents\.list\(\)/);
  });
});
