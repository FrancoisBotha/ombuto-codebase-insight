// REPSET-001 (epic 33 §3 Migration, §7, §10, NFR-064): the per-repo
// preferences store (title bar colour and the Analysis options), keyed by
// repoId in main's user-data electron-store (never insight.db). Values follow
// settingsStore.js's rules. settingsStore's keys now mean "defaults for new
// repositories": a repo copies them the first time it is opened (before its
// first START_RUN), and a one-time start-up migration seeds every recent repo
// with the old global values.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { simpleGit } from 'simple-git';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { SETTINGS_SWATCHES } from '../../../src/shared/settings/titleBarSwatches.js';
import {
  createSettingsStore,
  openSettingsStore,
  DEFAULT_HISTORY_RANGE,
  DEFAULT_ONLINE_DEPENDENCY_LOOKUPS,
  DEFAULT_SECRET_SCAN,
  DEFAULT_MODULE_SUMMARIES,
  DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH,
  DEFAULT_SEMANTIC_SEARCH,
  DEFAULT_RETRIEVAL_MODE_SETTING,
} from '../../../src/main/settings/settingsStore.js';
import {
  REPO_PREFERENCE_KEYS,
  createRepoPreferencesStore,
  openRepoPreferencesStore,
  newRepoDefaults,
  migrateRepoPreferences,
} from '../../../src/main/settings/repoPreferencesStore.js';
import { createRepoPreferencesHandlers } from '../../../src/main/settings/repoPreferencesIpc.js';
import { createRepoOpener } from '../../../src/main/repo/openRepo.js';
import { createRecentsStore, openRecentsStore } from '../../../src/main/repo/recentsStore.js';
import { createExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';
import { SETTINGS_SWATCHES as RENDERER_SWATCHES } from '../../../src/renderer/mock/screens/settings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const MAIN = path.join(ROOT, 'src/main/main.js');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);
const REPO_C = 'c'.repeat(32);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

/** The values settingsStore resolves to with nothing stored. */
const FACTORY = Object.freeze({
  titleBarColor: null,
  historyRange: DEFAULT_HISTORY_RANGE,
  onlineDependencyLookups: DEFAULT_ONLINE_DEPENDENCY_LOOKUPS,
  secretScan: DEFAULT_SECRET_SCAN,
  moduleSummaries: DEFAULT_MODULE_SUMMARIES,
  autoReanalyseOnBranchSwitch: DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH,
  semanticSearch: DEFAULT_SEMANTIC_SEARCH,
  defaultRetrievalMode: DEFAULT_RETRIEVAL_MODE_SETTING,
});

/** Every key away from its factory default. */
const NON_DEFAULT_GLOBALS = Object.freeze({
  historyRange: '6',
  onlineDependencyLookups: false,
  secretScan: false,
  moduleSummaries: true,
  autoReanalyseOnBranchSwitch: true,
  semanticSearch: true,
  defaultRetrievalMode: 'semantic',
});

function setup({ globals = {} } = {}) {
  const settings = createSettingsStore({ store: memoryStore(globals) });
  const backing = memoryStore();
  const prefs = createRepoPreferencesStore({ store: backing, defaults: () => newRepoDefaults(settings) });
  return { settings, backing, prefs };
}

describe('the shared title bar swatches', () => {
  it('are the Settings swatches the renderer shows (one list)', () => {
    expect(SETTINGS_SWATCHES.length).toBeGreaterThan(0);
    expect(RENDERER_SWATCHES).toEqual(SETTINGS_SWATCHES);
    for (const c of SETTINGS_SWATCHES) expect(c).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('repo preferences store', () => {
  it('needs a get/set store and a defaults() source', () => {
    expect(() => createRepoPreferencesStore({})).toThrow(TypeError);
    expect(() => createRepoPreferencesStore({ store: memoryStore() })).toThrow(TypeError);
  });

  it('stores exactly the eight per-repo keys', () => {
    expect([...REPO_PREFERENCE_KEYS].sort()).toEqual(Object.keys(FACTORY).sort());
  });

  it('newRepoDefaults reads the settingsStore values, with no title bar colour', () => {
    expect(newRepoDefaults(createSettingsStore({ store: memoryStore() }))).toEqual(FACTORY);
    expect(newRepoDefaults(createSettingsStore({ store: memoryStore(NON_DEFAULT_GLOBALS) }))).toEqual({
      titleBarColor: null,
      ...NON_DEFAULT_GLOBALS,
    });
  });

  it('get is null for a repo with nothing stored; resolve falls back to the new-repo defaults', () => {
    const { prefs, backing } = setup({ globals: { secretScan: false } });
    expect(prefs.has(REPO_A)).toBe(false);
    expect(prefs.get(REPO_A)).toBeNull();
    expect(prefs.resolve(REPO_A)).toEqual({ ...FACTORY, secretScan: false });
    expect(backing.data).toEqual({});
  });

  it('set is a partial patch per repo and keeps repos isolated', () => {
    const { prefs } = setup();
    const a = prefs.set(REPO_A, { titleBarColor: SETTINGS_SWATCHES[5], moduleSummaries: true });
    expect(a).toEqual({ ...FACTORY, titleBarColor: SETTINGS_SWATCHES[5], moduleSummaries: true });
    expect(prefs.get(REPO_A)).toEqual(a);
    expect(prefs.get(REPO_B)).toBeNull();

    prefs.set(REPO_B, { historyRange: '12' });
    expect(prefs.get(REPO_B)).toEqual({ ...FACTORY, historyRange: '12' });
    expect(prefs.get(REPO_A)).toEqual(a);

    // A later patch keeps the other values.
    expect(prefs.set(REPO_A, { titleBarColor: null })).toEqual({ ...FACTORY, moduleSummaries: true });
    expect(prefs.set(REPO_A, { defaultRetrievalMode: 'hybrid' }).defaultRetrievalMode).toBe('hybrid');
    expect(prefs.set(REPO_A, { defaultRetrievalMode: null }).defaultRetrievalMode).toBeNull();
  });

  it('accepts every value settingsStore accepts', () => {
    const { prefs } = setup();
    for (const range of ['all', '24', '12', '6', '3']) expect(prefs.set(REPO_A, { historyRange: range }).historyRange).toBe(range);
    for (const mode of ['lexical', 'semantic', 'hybrid', null]) {
      expect(prefs.set(REPO_A, { defaultRetrievalMode: mode }).defaultRetrievalMode).toBe(mode);
    }
    for (const key of ['onlineDependencyLookups', 'secretScan', 'moduleSummaries', 'autoReanalyseOnBranchSwitch', 'semanticSearch']) {
      expect(prefs.set(REPO_A, { [key]: true })[key]).toBe(true);
      expect(prefs.set(REPO_A, { [key]: false })[key]).toBe(false);
    }
    for (const c of SETTINGS_SWATCHES) expect(prefs.set(REPO_A, { titleBarColor: c }).titleBarColor).toBe(c);
  });

  it('rejects what settingsStore rejects (same TypeError message), storing nothing', () => {
    const { prefs, backing } = setup();
    const settings = createSettingsStore({ store: memoryStore() });
    const cases = [
      ['historyRange', '9', (v) => settings.setHistoryRange(v)],
      ['historyRange', 12, (v) => settings.setHistoryRange(v)],
      ['onlineDependencyLookups', 'yes', (v) => settings.setOnlineDependencyLookups(v)],
      ['secretScan', 1, (v) => settings.setSecretScan(v)],
      ['moduleSummaries', null, (v) => settings.setModuleSummaries(v)],
      ['autoReanalyseOnBranchSwitch', 'on', (v) => settings.setAutoReanalyseOnBranchSwitch(v)],
      ['semanticSearch', undefined, (v) => settings.setSemanticSearch(v)],
      ['defaultRetrievalMode', 'fuzzy', (v) => settings.setDefaultRetrievalMode(v)],
    ];
    for (const [key, value, globalSet] of cases) {
      let expected;
      try {
        globalSet(value);
      } catch (err) {
        expected = err;
      }
      expect(expected, `${key}=${String(value)} is rejected by settingsStore`).toBeInstanceOf(TypeError);
      expect(() => prefs.set(REPO_A, { [key]: value })).toThrow(TypeError);
      expect(() => prefs.set(REPO_A, { [key]: value })).toThrow(expected.message);
    }
    expect(backing.data).toEqual({});
  });

  it('rejects an invalid titleBarColor, an unknown key, a bad patch or repoId, atomically', () => {
    const { prefs, backing } = setup();
    for (const bad of ['#123456', 'teal', '', 7, true, {}, SETTINGS_SWATCHES[0].toUpperCase()]) {
      expect(() => prefs.set(REPO_A, { titleBarColor: bad }), String(bad)).toThrow(TypeError);
    }
    expect(() => prefs.set(REPO_A, { theme: 'dark' })).toThrow(TypeError);
    // One bad key rejects the whole patch.
    expect(() => prefs.set(REPO_A, { secretScan: false, titleBarColor: '#000001' })).toThrow(TypeError);
    expect(() => prefs.set(REPO_A, null)).toThrow(TypeError);
    expect(() => prefs.set(REPO_A, [true])).toThrow(TypeError);
    expect(() => prefs.set('', { secretScan: false })).toThrow(TypeError);
    expect(() => prefs.set(undefined, { secretScan: false })).toThrow(TypeError);
    expect(backing.data).toEqual({});
    expect(prefs.get(REPO_A)).toBeNull();
  });

  it('coerces corrupt stored values exactly as settingsStore does (to the factory default)', () => {
    const corrupt = {
      titleBarColor: 'chartreuse',
      historyRange: '9',
      onlineDependencyLookups: 'no',
      secretScan: 0,
      moduleSummaries: 'yes',
      autoReanalyseOnBranchSwitch: null,
      semanticSearch: 1,
      defaultRetrievalMode: 'fuzzy',
      stray: 42,
    };
    const settingsView = createSettingsStore({ store: memoryStore(corrupt) });
    const prefs = createRepoPreferencesStore({
      store: memoryStore({ repoPreferences: { [REPO_A]: corrupt, [REPO_B]: 'x' } }),
      defaults: () => ({ ...FACTORY, secretScan: false }),
    });
    expect(prefs.get(REPO_A)).toEqual({
      titleBarColor: null,
      historyRange: settingsView.getHistoryRange(),
      onlineDependencyLookups: settingsView.getOnlineDependencyLookups(),
      secretScan: settingsView.getSecretScan(),
      moduleSummaries: settingsView.getModuleSummaries(),
      autoReanalyseOnBranchSwitch: settingsView.getAutoReanalyseOnBranchSwitch(),
      semanticSearch: settingsView.getSemanticSearch(),
      defaultRetrievalMode: settingsView.getDefaultRetrievalMode(),
    });
    expect(prefs.get(REPO_A)).toEqual(FACTORY);
    // A non-object entry counts as nothing stored.
    expect(prefs.has(REPO_B)).toBe(false);
    expect(prefs.resolve(REPO_B)).toEqual({ ...FACTORY, secretScan: false });
  });

  it('seed copies the current defaults once and never overwrites a stored repo', () => {
    const { prefs, settings } = setup();
    settings.setOnlineDependencyLookups(false);
    expect(prefs.seed(REPO_A)).toEqual({ seeded: true, preferences: { ...FACTORY, onlineDependencyLookups: false } });
    prefs.set(REPO_A, { moduleSummaries: true });
    expect(prefs.seed(REPO_A)).toEqual({ seeded: false, preferences: { ...FACTORY, onlineDependencyLookups: false, moduleSummaries: true } });
  });

  it('after seeding, changing a default in settingsStore never changes the repo', () => {
    const { prefs, settings } = setup();
    prefs.seed(REPO_A);
    const before = prefs.get(REPO_A);
    settings.setHistoryRange('3');
    settings.setOnlineDependencyLookups(false);
    settings.setSecretScan(false);
    settings.setModuleSummaries(true);
    settings.setAutoReanalyseOnBranchSwitch(true);
    settings.setSemanticSearch(true);
    settings.setDefaultRetrievalMode('lexical');
    expect(prefs.get(REPO_A)).toEqual(before);
    expect(prefs.resolve(REPO_A)).toEqual(FACTORY);
    // A repo never seeded follows the new defaults.
    expect(prefs.resolve(REPO_B)).toEqual({ titleBarColor: null, historyRange: '3', onlineDependencyLookups: false, secretScan: false, moduleSummaries: true, autoReanalyseOnBranchSwitch: true, semanticSearch: true, defaultRetrievalMode: 'lexical' });
  });

  it('remove deletes the repo entry (no-op when there is none)', () => {
    const { prefs } = setup();
    prefs.set(REPO_A, { secretScan: false });
    prefs.set(REPO_B, { secretScan: false });
    prefs.remove(REPO_A);
    prefs.remove(REPO_C);
    expect(prefs.has(REPO_A)).toBe(false);
    expect(prefs.get(REPO_B)).toMatchObject({ secretScan: false });
  });

  it('persists in the user-data JSON across a reopen, named repo-preferences, never insight.db', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repoprefs-'));
    try {
      const defaults = () => FACTORY;
      const first = await openRepoPreferencesStore({ cwd, name: 'prefs-test', defaults });
      first.set(REPO_A, { titleBarColor: SETTINGS_SWATCHES[6] });
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'prefs-test.json'), 'utf8'));
      expect(json.repoPreferences[REPO_A].titleBarColor).toBe(SETTINGS_SWATCHES[6]);
      const reopened = await openRepoPreferencesStore({ cwd, name: 'prefs-test', defaults });
      expect(reopened.get(REPO_A)).toEqual({ ...FACTORY, titleBarColor: SETTINGS_SWATCHES[6] });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
    const text = fs.readFileSync(path.join(ROOT, 'src/main/settings/repoPreferencesStore.js'), 'utf8');
    expect(text).toMatch(/name = 'repo-preferences'/);
    const imports = text.match(/^import .*$/gm) ?? [];
    expect(imports.join('\n')).not.toMatch(/insightDb|better-sqlite3|node:sqlite/);
    // The only test here that opens the real store: its first import can take longer than
    // the default 5 s on a loaded Windows runner.
  }, 30_000);
});

describe('start-up migration', () => {
  function recentsWith(ids) {
    const recents = createRecentsStore({ store: memoryStore() });
    ids.forEach((id, i) => recents.upsert({ path: `/repos/r${i}`, repoId: id }));
    return recents;
  }

  it('copies the global values into every recent repo and writes a marker', () => {
    const { prefs, backing } = setup({ globals: NON_DEFAULT_GLOBALS });
    const recents = recentsWith([REPO_A, REPO_B]);
    const result = migrateRepoPreferences({ repoPreferences: prefs, recents });
    expect(result.migrated).toBe(true);
    expect(result.seeded.sort()).toEqual([REPO_A, REPO_B].sort());
    for (const id of [REPO_A, REPO_B]) expect(prefs.get(id)).toEqual({ titleBarColor: null, ...NON_DEFAULT_GLOBALS });
    expect(prefs.isMigrated()).toBe(true);
    expect(backing.data.repoPreferencesMigration).toBeTruthy();
  });

  it('running start-up again neither re-seeds nor overwrites edited repo values', () => {
    const { prefs, settings } = setup({ globals: NON_DEFAULT_GLOBALS });
    const recents = recentsWith([REPO_A, REPO_B]);
    migrateRepoPreferences({ repoPreferences: prefs, recents });
    prefs.set(REPO_A, { secretScan: true, titleBarColor: SETTINGS_SWATCHES[1] });
    prefs.remove(REPO_B);
    settings.setHistoryRange('24');
    recents.upsert({ path: '/repos/new', repoId: REPO_C });

    const again = migrateRepoPreferences({ repoPreferences: prefs, recents });
    expect(again).toEqual({ migrated: false, seeded: [] });
    expect(prefs.get(REPO_A)).toEqual({ ...NON_DEFAULT_GLOBALS, titleBarColor: SETTINGS_SWATCHES[1], secretScan: true });
    // Not re-seeded: B and C stay unseeded until they are opened.
    expect(prefs.has(REPO_B)).toBe(false);
    expect(prefs.has(REPO_C)).toBe(false);
  });

  it('keeps a repo that already has stored values on the first migration', () => {
    const { prefs } = setup({ globals: NON_DEFAULT_GLOBALS });
    prefs.set(REPO_A, { historyRange: '3' });
    const result = migrateRepoPreferences({ repoPreferences: prefs, recents: recentsWith([REPO_A, REPO_B]) });
    expect(result.seeded).toEqual([REPO_B]);
    expect(prefs.get(REPO_A).historyRange).toBe('3');
  });

  it('NFR-064: a settings file with non-default globals and three recent repos migrates to exactly the old values', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-nfr064-'));
    try {
      // The files as a user of the previous version has them on disk.
      fs.writeFileSync(path.join(cwd, 'settings.json'), JSON.stringify({ complexityThresholds: '15/30', ...NON_DEFAULT_GLOBALS }));
      const entries = [REPO_A, REPO_B, REPO_C].map((repoId, i) => ({
        path: path.join(cwd, `repo${i}`),
        repoId,
        displayName: `repo${i}`,
        lastAnalysedAt: '2026-11-01T00:00:00.000Z',
        lastOpenedAt: `2026-11-0${i + 1}T00:00:00.000Z`,
      }));
      fs.writeFileSync(path.join(cwd, 'recents.json'), JSON.stringify({ recents: entries }));

      const settings = await openSettingsStore({ cwd });
      const recents = await openRecentsStore({ cwd });
      const old = {
        historyRange: settings.getHistoryRange(),
        onlineDependencyLookups: settings.getOnlineDependencyLookups(),
        secretScan: settings.getSecretScan(),
        moduleSummaries: settings.getModuleSummaries(),
        autoReanalyseOnBranchSwitch: settings.getAutoReanalyseOnBranchSwitch(),
        semanticSearch: settings.getSemanticSearch(),
        defaultRetrievalMode: settings.getDefaultRetrievalMode(),
      };
      expect(old).toEqual(NON_DEFAULT_GLOBALS);

      const prefs = await openRepoPreferencesStore({ cwd, defaults: () => newRepoDefaults(settings) });
      expect(migrateRepoPreferences({ repoPreferences: prefs, recents }).seeded.sort()).toEqual([REPO_A, REPO_B, REPO_C].sort());

      // A later start (fresh store objects over the same files) resolves the same.
      const reopened = await openRepoPreferencesStore({ cwd, defaults: () => newRepoDefaults(settings) });
      expect(migrateRepoPreferences({ repoPreferences: reopened, recents }).migrated).toBe(false);
      for (const id of [REPO_A, REPO_B, REPO_C]) {
        expect(reopened.resolve(id)).toEqual({ titleBarColor: null, ...old });
      }
      // The globals stay as they were: they are now the new-repo defaults.
      expect(newRepoDefaults(await openSettingsStore({ cwd }))).toEqual({ titleBarColor: null, ...old });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('repo preferences IPC handlers', () => {
  it('get(repoId) resolves a repo, current() the open repo (null when none), set patches', () => {
    const { prefs } = setup();
    let repo = { repoId: REPO_A };
    const h = createRepoPreferencesHandlers({ repoPreferences: prefs, currentRepo: () => repo });
    expect(h.get(REPO_B)).toEqual(FACTORY);
    expect(h.set(REPO_B, { titleBarColor: SETTINGS_SWATCHES[2] })).toEqual({
      ok: true,
      preferences: { ...FACTORY, titleBarColor: SETTINGS_SWATCHES[2] },
    });
    expect(h.get(REPO_B).titleBarColor).toBe(SETTINGS_SWATCHES[2]);
    expect(h.current()).toEqual(FACTORY);
    repo = { repoId: REPO_B };
    expect(h.current().titleBarColor).toBe(SETTINGS_SWATCHES[2]);
    repo = null;
    expect(h.current()).toBeNull();
  });

  it('set reports invalid values and repo ids as { ok: false, message } and stores nothing', () => {
    const { prefs } = setup();
    const h = createRepoPreferencesHandlers({ repoPreferences: prefs, currentRepo: () => null });
    expect(h.set(REPO_A, { titleBarColor: '#abcdef' })).toMatchObject({ ok: false, message: expect.any(String) });
    expect(h.set(REPO_A, { historyRange: '7' })).toMatchObject({ ok: false });
    expect(h.set('', { secretScan: false })).toMatchObject({ ok: false });
    expect(h.get('')).toBeNull();
    expect(h.get(42)).toBeNull();
    expect(prefs.has(REPO_A)).toBe(false);
  });
});

describe('repo preferences channels, preload bridge and main wiring', () => {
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

  it('defines the channels in the shared list and documents them in its header', () => {
    expect(IPC.SETTINGS_REPO_PREFERENCES_GET).toBe('settings:repo-preferences:get');
    expect(IPC.SETTINGS_REPO_PREFERENCES_SET).toBe('settings:repo-preferences:set');
    expect(IPC.SETTINGS_REPO_PREFERENCES_CURRENT).toBe('settings:repo-preferences:current');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['SETTINGS_REPO_PREFERENCES_GET', 'SETTINGS_REPO_PREFERENCES_SET', 'SETTINGS_REPO_PREFERENCES_CURRENT']) {
      expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });

  it('routes the preload methods to their channels with plain arguments', async () => {
    const api = loadPreload();
    await api.settings.repoPreferences(REPO_A);
    await api.settings.setRepoPreferences(REPO_A, { secretScan: false });
    await api.settings.currentRepoPreferences();
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_REPO_PREFERENCES_GET, REPO_A],
      [IPC.SETTINGS_REPO_PREFERENCES_SET, REPO_A, { secretScan: false }],
      [IPC.SETTINGS_REPO_PREFERENCES_CURRENT],
    ]);
  });

  it('main registers the handlers, migrates at start-up, seeds on open and removes with the repo', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_REPO_PREFERENCES_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_REPO_PREFERENCES_SET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_REPO_PREFERENCES_CURRENT/);
    // Opened with the settingsStore values as the new-repo defaults, then the
    // migration, before the opener (and so before any run) exists.
    const ready = main.slice(main.indexOf('app.whenReady()'));
    const openAt = ready.search(/openRepoPreferencesStore\(\{[^}]*newRepoDefaults\(settings\)/);
    const migrateAt = ready.search(/migrateRepoPreferences\(\{\s*repoPreferences,\s*recents\s*\}\)/);
    const openerAt = ready.indexOf('createRepoOpener(');
    expect(openAt).toBeGreaterThan(-1);
    expect(migrateAt).toBeGreaterThan(openAt);
    expect(openerAt).toBeGreaterThan(migrateAt);
    expect(ready.slice(openerAt)).toMatch(/seedPreferences:\s*\(repoId\)\s*=>\s*repoPreferences\.seed\(repoId\)/);
    // RECENTS_REMOVE (repoStore.remove) is Forget repository (DBTAB-002): forgetRepo
    // drops the repo's preferences with every other per-repo store
    // (behaviour covered in tests/unit/main/repoForget.test.js).
    const start = main.indexOf('ipcMain.handle(IPC.RECENTS_REMOVE');
    const remove = main.slice(start, main.indexOf('\n});', start));
    expect(remove).toMatch(/await forgetRepo\(repoId\)/);
    expect(ready).toMatch(/configureRepoForget\(\{[\s\S]*stores:\s*\{[\s\S]*repoPreferences,[\s\S]*\}/);
  });
});

describe('first open seeds the preferences before the first START_RUN', () => {
  let dir;
  let userDataPath;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repoprefs-repo-'));
    const git = simpleGit(dir);
    await git.init(['--initial-branch=main']);
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
    await git.add('.');
    await git.commit('one');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repoprefs-ud-'));
  });
  afterEach(() => fs.rmSync(userDataPath, { recursive: true, force: true }));

  function makeOpener({ prefs, events }) {
    return createRepoOpener({
      recents: createRecentsStore({ store: memoryStore() }),
      exclusions: createExclusionsStore({ store: memoryStore() }),
      userDataPath,
      seedPreferences: (repoId) => {
        events.push({ type: 'seed', repoId });
        return prefs.seed(repoId);
      },
      startRun: async (msg) => {
        // What main's startRun would read for the flags at this moment.
        events.push({ type: 'start', repoId: msg.repoId, stored: prefs.get(msg.repoId) });
      },
    });
  }

  it('a repo with no stored preferences is seeded from the current defaults, then START_RUN is sent', async () => {
    const { prefs, settings } = setup();
    settings.setOnlineDependencyLookups(false);
    settings.setModuleSummaries(false);
    const events = [];
    const opener = makeOpener({ prefs, events });

    const opened = await opener.open(dir);
    expect(opened).toMatchObject({ ok: true, status: 'indexing' });
    expect(events.map((e) => e.type)).toEqual(['seed', 'start']);
    expect(events[1].stored).toEqual({ ...FACTORY, onlineDependencyLookups: false });
    expect(prefs.get(opened.repo.repoId)).toEqual({ ...FACTORY, onlineDependencyLookups: false });

    // Re-opening keeps the stored values even when the defaults changed meanwhile.
    prefs.set(opened.repo.repoId, { secretScan: false });
    settings.setOnlineDependencyLookups(true);
    events.length = 0;
    await opener.open(dir);
    expect(events.map((e) => e.type)).toEqual(['seed', 'start']);
    expect(events[1].stored).toEqual({ ...FACTORY, onlineDependencyLookups: false, secretScan: false });
  });

  it('seeding is optional for callers that do not pass it', async () => {
    const started = [];
    const opener = createRepoOpener({
      recents: createRecentsStore({ store: memoryStore() }),
      exclusions: createExclusionsStore({ store: memoryStore() }),
      userDataPath,
      startRun: async (msg) => started.push(msg),
    });
    expect((await opener.open(dir)).ok).toBe(true);
    expect(started).toHaveLength(1);
  });
});
