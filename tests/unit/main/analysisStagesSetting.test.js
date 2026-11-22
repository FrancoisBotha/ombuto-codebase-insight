// PIPE-003 (epic 32 §3): the per-repo pipeline stage switches, stored in
// main's electron-store keyed by repoId (never in insight.db), read and saved
// over their own IPC channels and the preload bridge, and passed to every run
// as START_RUN.stages (first analysis, ⌘R re-analyse, refresh and the
// head-change monitor's automatic re-analysis).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { simpleGit } from 'simple-git';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { SWITCH_IDS, defaultSwitches } from '../../../src/shared/pipeline/stageSwitches.js';
import { createAnalysisStagesStore, openAnalysisStagesStore } from '../../../src/main/settings/analysisStagesStore.js';
import { createAnalysisStagesHandlers } from '../../../src/main/settings/analysisStagesIpc.js';
import { createRepoOpener } from '../../../src/main/repo/openRepo.js';
import { createHeadChangeMonitor } from '../../../src/main/repo/headChangeMonitor.js';
import { createRecentsStore } from '../../../src/main/repo/recentsStore.js';
import { createExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('analysis stages store', () => {
  it('needs a get/set store', () => {
    expect(() => createAnalysisStagesStore({})).toThrow(TypeError);
  });

  it('returns every switch on (defaultSwitches) for a repo with nothing stored', () => {
    const backing = memoryStore();
    const s = createAnalysisStagesStore({ store: backing });
    expect(s.get(REPO_A)).toEqual(defaultSwitches());
    expect(Object.keys(s.get(REPO_A)).sort()).toEqual([...SWITCH_IDS].sort());
    expect(Object.values(s.get(REPO_A)).every((v) => v === true)).toBe(true);
    expect(backing.data).toEqual({});
  });

  it('round-trips get/set per repo and keeps repos isolated', () => {
    const backing = memoryStore();
    const s = createAnalysisStagesStore({ store: backing });
    const stored = s.set(REPO_A, { embed_code: false, dependencies: false });
    expect(stored).toEqual({ ...defaultSwitches(), embed_code: false, dependencies: false });
    expect(s.get(REPO_A)).toEqual(stored);
    expect(s.get(REPO_B)).toEqual(defaultSwitches());

    s.set(REPO_B, { secret_scan: false });
    expect(s.get(REPO_B)).toEqual({ ...defaultSwitches(), secret_scan: false });
    expect(s.get(REPO_A)).toEqual(stored);

    // A later set is a patch on what the repo already has.
    expect(s.set(REPO_A, { embed_code: true })).toEqual({ ...defaultSwitches(), dependencies: false });
    expect(Object.keys(backing.data.analysisStages).sort()).toEqual([REPO_A, REPO_B].sort());
  });

  it('rejects unknown switch ids, non-boolean values and a missing repoId, storing nothing', () => {
    const backing = memoryStore();
    const s = createAnalysisStagesStore({ store: backing });
    expect(() => s.set(REPO_A, { extract_files: false })).toThrow(TypeError);
    expect(() => s.set(REPO_A, { nope: false, embed_code: false })).toThrow(TypeError);
    expect(() => s.set(REPO_A, { embed_code: 'off' })).toThrow(TypeError);
    expect(() => s.set(REPO_A, null)).toThrow(TypeError);
    expect(() => s.set(REPO_A, [false])).toThrow(TypeError);
    expect(() => s.set('', { embed_code: false })).toThrow(TypeError);
    expect(backing.data).toEqual({});
    expect(s.get(REPO_A)).toEqual(defaultSwitches());
  });

  it('applies the needs relation: Extract history off stores Extract blame off', () => {
    const backing = memoryStore();
    const s = createAnalysisStagesStore({ store: backing });
    const stored = s.set(REPO_A, { extract_history: false });
    expect(stored.extract_history).toBe(false);
    expect(stored.extract_blame).toBe(false);
    expect(backing.data.analysisStages[REPO_A].extract_blame).toBe(false);
    // Blame cannot be turned on while history is off.
    expect(s.set(REPO_A, { extract_blame: true }).extract_blame).toBe(false);
    expect(s.set(REPO_A, { extract_history: false, extract_blame: true }).extract_blame).toBe(false);
    // Turning history back on leaves blame as stored until it is turned on.
    expect(s.set(REPO_A, { extract_history: true })).toMatchObject({ extract_history: true, extract_blame: false });
    expect(s.set(REPO_A, { extract_blame: true })).toMatchObject({ extract_history: true, extract_blame: true });
  });

  it('reads corrupt or unknown stored values as on, and ignores stray ids', () => {
    const s = createAnalysisStagesStore({
      store: memoryStore({ analysisStages: { [REPO_A]: { embed_code: 'nope', bogus: false, dependencies: false }, [REPO_B]: 7 } }),
    });
    expect(s.get(REPO_A)).toEqual({ ...defaultSwitches(), dependencies: false });
    expect(s.get(REPO_B)).toEqual(defaultSwitches());
    expect(createAnalysisStagesStore({ store: memoryStore({ analysisStages: 'x' }) }).get(REPO_A)).toEqual(defaultSwitches());
  });

  it('remove() puts the repo back to defaults', () => {
    const s = createAnalysisStagesStore({ store: memoryStore() });
    s.set(REPO_A, { embed_code: false });
    s.remove(REPO_A);
    expect(s.get(REPO_A)).toEqual(defaultSwitches());
  });

  it('persists per repo in the user-data settings JSON across a reopen', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-stages-'));
    try {
      const first = await openAnalysisStagesStore({ cwd, name: 'stages-test' });
      first.set(REPO_A, { embed_code: false });
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'stages-test.json'), 'utf8'));
      expect(json.analysisStages[REPO_A].embed_code).toBe(false);
      const reopened = await openAnalysisStagesStore({ cwd, name: 'stages-test' });
      expect(reopened.get(REPO_A)).toEqual({ ...defaultSwitches(), embed_code: false });
      expect(reopened.get(REPO_B)).toEqual(defaultSwitches());
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('defaults the file name to analysis-stages and never touches insight.db', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/main/settings/analysisStagesStore.js'), 'utf8');
    expect(text).toMatch(/name = 'analysis-stages'/);
    const imports = text.match(/^import .*$/gm) ?? [];
    expect(imports.join('\n')).not.toMatch(/insightDb|better-sqlite3|node:sqlite/);
  });
});

describe('analysis stages IPC handlers', () => {
  it('get returns the open repo switches, null without a repo', () => {
    const store = createAnalysisStagesStore({ store: memoryStore() });
    let repo = { repoId: REPO_A };
    const h = createAnalysisStagesHandlers({ analysisStages: store, currentRepo: () => repo });
    expect(h.get()).toEqual(defaultSwitches());
    store.set(REPO_A, { embed_code: false });
    expect(h.get()).toEqual({ ...defaultSwitches(), embed_code: false });
    repo = { repoId: REPO_B };
    expect(h.get()).toEqual(defaultSwitches());
    repo = null;
    expect(h.get()).toBeNull();
  });

  it('set validates and saves for the open repo only', () => {
    const store = createAnalysisStagesStore({ store: memoryStore() });
    let repo = { repoId: REPO_A };
    const h = createAnalysisStagesHandlers({ analysisStages: store, currentRepo: () => repo });
    expect(h.set({ extract_history: false })).toEqual({
      ok: true,
      switches: { ...defaultSwitches(), extract_history: false, extract_blame: false },
    });
    expect(store.get(REPO_B)).toEqual(defaultSwitches());
    expect(h.set({ unknown_stage: false })).toMatchObject({ ok: false });
    expect(store.get(REPO_A).extract_history).toBe(false);
    repo = null;
    expect(h.set({ embed_code: false })).toMatchObject({ ok: false });
  });
});

describe('analysis stages channels and preload bridge', () => {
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
    expect(IPC.SETTINGS_ANALYSIS_STAGES_GET).toBe('settings:analysis-stages:get');
    expect(IPC.SETTINGS_ANALYSIS_STAGES_SET).toBe('settings:analysis-stages:set');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_ANALYSIS_STAGES_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_ANALYSIS_STAGES_SET\b/m);
    expect(text).toMatch(/stages\?/);
  });

  it('routes analysisStages / setAnalysisStages to their channels with plain arguments', async () => {
    const api = loadPreload();
    await api.settings.analysisStages();
    await api.settings.setAnalysisStages({ embed_code: false });
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_ANALYSIS_STAGES_GET],
      [IPC.SETTINGS_ANALYSIS_STAGES_SET, { embed_code: false }],
    ]);
  });

  it('main registers the handlers and adds stages to the one startRun every run goes through', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_ANALYSIS_STAGES_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_ANALYSIS_STAGES_SET/);
    expect(main).toMatch(/openAnalysisStagesStore\(\)/);
    const startRun = /startRun: \(msg\) =>\s*workerManager\.startRun\(\{([\s\S]*?)\}\),/.exec(main);
    expect(startRun).not.toBeNull();
    expect(startRun[1]).toMatch(/stages:\s*analysisStages\.get\(msg\.repoId\)/);
    // There is no other START_RUN sender in main.
    expect(main.match(/workerManager\.startRun\(/g)).toHaveLength(1);
  });
});

describe('START_RUN carries the repo stages on every run', () => {
  let dir;
  let git;
  let userDataPath;
  let posted;
  let analysisStages;
  let opener;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-stages-repo-'));
    git = simpleGit(dir);
    await git.init(['--initial-branch=main']);
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
    await git.add('.');
    await git.commit('one');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-stages-ud-'));
    posted = [];
    analysisStages = createAnalysisStagesStore({ store: memoryStore() });
    // Mirrors main.js: the switches are read at run start and added as `stages`.
    opener = createRepoOpener({
      recents: createRecentsStore({ store: memoryStore() }),
      exclusions: createExclusionsStore({ store: memoryStore() }),
      userDataPath,
      startRun: async (msg) => {
        posted.push({ ...msg, stages: analysisStages.get(msg.repoId) });
      },
    });
  });
  afterEach(async () => {
    await git.checkout('main');
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('first analysis, ⌘R re-analyse and refresh carry the switches read at run start', async () => {
    const opened = await opener.open(dir);
    expect(opened.status).toBe('indexing');
    expect(posted).toHaveLength(1);
    expect(posted[0].stages).toEqual(defaultSwitches());

    analysisStages.set(opened.repo.repoId, { embed_code: false });
    expect((await opener.reanalyse()).ok).toBe(true);
    expect(posted[1].stages).toEqual({ ...defaultSwitches(), embed_code: false });

    analysisStages.set(opened.repo.repoId, { extract_history: false });
    expect((await opener.refresh()).ok).toBe(true);
    expect(posted[2].stages).toMatchObject({ embed_code: false, extract_history: false, extract_blame: false });
  });

  it("the head-change monitor's automatic re-analysis carries the same stages", async () => {
    const opened = await opener.open(dir);
    analysisStages.set(opened.repo.repoId, { dependencies: false });
    posted.length = 0;
    await git.checkoutLocalBranch('topic');
    fs.writeFileSync(path.join(dir, 'b.js'), 'const b = 2;\n');
    await git.add('.');
    await git.commit('two');

    const monitor = createHeadChangeMonitor({
      opener,
      settings: { getAutoReanalyseOnBranchSwitch: () => true },
      isRunning: () => false,
      emit: () => {},
    });
    const result = await monitor.check();
    expect(result).toMatchObject({ changed: true, started: true });
    expect(posted).toHaveLength(1);
    expect(posted[0].stages).toEqual({ ...defaultSwitches(), dependencies: false });
    await git.checkout('main');
    await git.deleteLocalBranch('topic', true);
  });
});
