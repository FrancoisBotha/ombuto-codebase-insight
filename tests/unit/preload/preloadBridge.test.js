// The preload bridge (NFR-002): exposes the typed, read-only `window.insight`
// API over the shared IPC channels, resolves dropped folders with
// webUtils.getPathForFile, and main keeps contextIsolation/sandbox on and
// nodeIntegration off. Electron is mocked; the preload must stay CommonJS.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const MAIN = path.join(ROOT, 'src/main/main.js');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const send = vi.fn();
const listeners = new Map();
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: {
    invoke,
    send,
    on: (ch, fn) => listeners.set(fn, ch),
    removeListener: (ch, fn) => listeners.delete(fn),
  },
  webUtils: { getPathForFile: vi.fn((file) => `/resolved/${file.name}`) },
};

function loadPreload() {
  // Load the CommonJS preload with the electron module swapped for the mock.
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

describe('preload bridge', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    send.mockClear();
    electronMock.webUtils.getPathForFile.mockClear();
    api = loadPreload();
  });

  it('keeps its channel names in sync with src/shared/ipcChannels.js', () => {
    const text = fs.readFileSync(PRELOAD, 'utf8');
    const block = /const IPC = \{([\s\S]*?)\n\};/.exec(text);
    expect(block).not.toBeNull();
    const pairs = [...block[1].matchAll(/^\s*([A-Z_]+):\s*'([^']+)'/gm)].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(pairs)).toEqual({ ...IPC });
  });

  it('exposes the window API with every query group', () => {
    expect(api).toBeDefined();
    expect(typeof api.getAppInfo).toBe('function');
    expect(typeof api.window.minimize).toBe('function');
    expect(typeof api.git.check).toBe('function');
    expect(typeof api.repo.openDialog).toBe('function');
    expect(typeof api.repo.openPath).toBe('function');
    expect(typeof api.repo.openDropped).toBe('function');
    expect(typeof api.repo.pathForFile).toBe('function');
    expect(typeof api.repo.refresh).toBe('function');
    expect(typeof api.repo.info).toBe('function');
    expect(typeof api.recents.list).toBe('function');
    expect(typeof api.recents.remove).toBe('function');
    expect(typeof api.run.status).toBe('function');
    expect(typeof api.run.onEvent).toBe('function');
    expect(typeof api.inventory.summary).toBe('function');
    expect(typeof api.files.tree).toBe('function');
    expect(typeof api.files.content).toBe('function');
    expect(typeof api.files.search).toBe('function');
    expect(typeof api.complexity.summary).toBe('function');
    expect(typeof api.files.metrics).toBe('function');
    expect(typeof api.inventory.symbols).toBe('function');
  });

  it('routes the epic 2 queries to their channels, passing options only when given', async () => {
    await api.complexity.summary();
    await api.complexity.summary({ warn: 15, critical: 30, limit: 20 });
    await api.files.metrics('src/a.js');
    await api.inventory.symbols();
    await api.inventory.symbols({ largestLimit: 6 });
    expect(invoke.mock.calls).toEqual([
      [IPC.COMPLEXITY],
      [IPC.COMPLEXITY, { warn: 15, critical: 30, limit: 20 }],
      [IPC.FILE_METRICS, 'src/a.js'],
      [IPC.INVENTORY_SYMBOLS],
      [IPC.INVENTORY_SYMBOLS, { largestLimit: 6 }],
    ]);
  });

  it('routes the epic 3 history queries to their channels, passing options only when given', async () => {
    expect(typeof api.hotspots.summary).toBe('function');
    expect(typeof api.hotspots.fileTimeline).toBe('function');
    expect(typeof api.files.history).toBe('function');
    expect(typeof api.history.status).toBe('function');
    await api.hotspots.summary();
    await api.hotspots.summary({ metric: 'churn', limit: 50 });
    await api.hotspots.fileTimeline('src/a.js');
    await api.files.history('src/a.js');
    await api.history.status();
    expect(invoke.mock.calls).toEqual([
      [IPC.HOTSPOTS],
      [IPC.HOTSPOTS, { metric: 'churn', limit: 50 }],
      [IPC.FILE_TIMELINE, 'src/a.js'],
      [IPC.FILE_HISTORY, 'src/a.js'],
      [IPC.HISTORY_STATUS],
    ]);
  });

  it('routes the epic 4 Commit History queries to their channels, passing options only when given', async () => {
    for (const fn of ['stats', 'heatmap', 'insights', 'commits', 'commit']) expect(typeof api.history[fn]).toBe('function');
    await api.history.stats();
    await api.history.stats({ tzOffsetMinutes: -600 });
    await api.history.heatmap();
    await api.history.heatmap({ tzOffsetMinutes: 60 });
    await api.history.insights();
    await api.history.commits();
    await api.history.commits({ offset: 100, limit: 50, firstParent: true });
    await api.history.commit('abc123');
    expect(invoke.mock.calls).toEqual([
      [IPC.HISTORY_STATS],
      [IPC.HISTORY_STATS, { tzOffsetMinutes: -600 }],
      [IPC.HISTORY_HEATMAP],
      [IPC.HISTORY_HEATMAP, { tzOffsetMinutes: 60 }],
      [IPC.HISTORY_INSIGHTS],
      [IPC.COMMIT_LIST],
      [IPC.COMMIT_LIST, { offset: 100, limit: 50, firstParent: true }],
      [IPC.COMMIT_DETAIL, 'abc123'],
    ]);
  });

  it('routes the epic 4 ownership and blame strip queries to their channels', async () => {
    expect(typeof api.hotspots.fileOwnership).toBe('function');
    expect(typeof api.files.blame).toBe('function');
    await api.hotspots.fileOwnership('src/a.js');
    await api.hotspots.fileOwnership('src/a.js', { limit: 5 });
    await api.files.blame('src/a.js');
    await api.hotspots.summary({ metric: 'ownership' });
    expect(invoke.mock.calls).toEqual([
      [IPC.FILE_OWNERSHIP, 'src/a.js'],
      [IPC.FILE_OWNERSHIP, 'src/a.js', { limit: 5 }],
      [IPC.BLAME_STRIP, 'src/a.js'],
      [IPC.HOTSPOTS, { metric: 'ownership' }],
    ]);
  });

  it('routes the epic 5 overview, risks, top hotspots and score queries to their channels', async () => {
    for (const fn of ['summary', 'risks', 'topHotspots']) expect(typeof api.overview[fn]).toBe('function');
    expect(typeof api.repo.score).toBe('function');
    await api.overview.summary();
    await api.overview.risks();
    await api.overview.risks({ limit: 5 });
    await api.overview.topHotspots();
    await api.overview.topHotspots({ limit: 5, treemapLimit: 100 });
    await api.repo.score();
    await api.repo.score('abc');
    expect(invoke.mock.calls).toEqual([
      [IPC.OVERVIEW],
      [IPC.RISKS],
      [IPC.RISKS, { limit: 5 }],
      [IPC.TOP_HOTSPOTS],
      [IPC.TOP_HOTSPOTS, { limit: 5, treemapLimit: 100 }],
      [IPC.HEALTH_SCORE],
      [IPC.HEALTH_SCORE, 'abc'],
    ]);
  });

  it('routes the epic 6 module graph, module detail, file dependencies and co-change queries to their channels', async () => {
    expect(typeof api.architecture.moduleGraph).toBe('function');
    expect(typeof api.architecture.module).toBe('function');
    expect(typeof api.files.dependencies).toBe('function');
    expect(typeof api.hotspots.cochange).toBe('function');
    await api.architecture.moduleGraph();
    await api.architecture.moduleGraph({ includeTestOnly: true });
    await api.architecture.module('src/a');
    await api.files.dependencies('src/a/one.js');
    await api.hotspots.cochange('src/a/one.js');
    await api.hotspots.cochange('src/a/one.js', { limit: 5 });
    expect(invoke.mock.calls).toEqual([
      [IPC.MODULE_GRAPH],
      [IPC.MODULE_GRAPH, { includeTestOnly: true }],
      [IPC.MODULE_DETAIL, 'src/a'],
      [IPC.FILE_DEPENDENCIES, 'src/a/one.js'],
      [IPC.COCHANGE, 'src/a/one.js'],
      [IPC.COCHANGE, 'src/a/one.js', { limit: 5 }],
    ]);
  });

  it('routes the epic 7 Code Quality queries to their channels, passing options only when given (CQUAL-007)', async () => {
    for (const fn of ['stats', 'duplication', 'duplicationEvidence', 'deadCode', 'smells', 'docsTodos', 'untested']) expect(typeof api.quality[fn]).toBe('function');
    await api.quality.stats();
    await api.quality.duplication();
    await api.quality.duplication({ limit: 50 });
    await api.quality.duplicationEvidence({ clusterId: 3, evidenceId: 2, maxTokens: 100 });
    await api.quality.deadCode();
    await api.quality.smells();
    await api.quality.smells({ rule: 'ts/any', language: 'typescript' });
    await api.quality.docsTodos();
    await api.quality.untested({ limit: 20 });
    expect(invoke.mock.calls).toEqual([
      [IPC.QUALITY_STATS],
      [IPC.QUALITY_DUPLICATION],
      [IPC.QUALITY_DUPLICATION, { limit: 50 }],
      [IPC.QUALITY_DUPLICATION_EVIDENCE, { clusterId: 3, evidenceId: 2, maxTokens: 100 }],
      [IPC.QUALITY_DEAD_CODE],
      [IPC.QUALITY_SMELLS],
      [IPC.QUALITY_SMELLS, { rule: 'ts/any', language: 'typescript' }],
      [IPC.QUALITY_DOCS_TODOS],
      [IPC.QUALITY_UNTESTED, { limit: 20 }],
    ]);
  });

  it('routes the epic 8 Dependencies queries to their channels, passing options only when given (DEPHL-008)', async () => {
    for (const fn of ['summary', 'list', 'advisories', 'usedIn']) expect(typeof api.dependencies[fn]).toBe('function');
    const pkg = { ecosystem: 'npm', package: 'lodash', version: '4.17.15' };
    await api.dependencies.summary();
    await api.dependencies.list();
    await api.dependencies.list({ filter: 'vulnerable', search: 'lo', limit: 50 });
    await api.dependencies.advisories(pkg);
    await api.dependencies.usedIn({ ecosystem: 'npm', package: 'lodash' });
    expect(invoke.mock.calls).toEqual([
      [IPC.DEPENDENCY_SUMMARY],
      [IPC.DEPENDENCY_LIST],
      [IPC.DEPENDENCY_LIST, { filter: 'vulnerable', search: 'lo', limit: 50 }],
      [IPC.DEPENDENCY_ADVISORIES, pkg],
      [IPC.DEPENDENCY_USED_IN, { ecosystem: 'npm', package: 'lodash' }],
    ]);
  });

  it('routes the epic 9 secret findings queries to their channels, passing options only when given (SECRT-005)', async () => {
    for (const fn of ['list', 'fileLines']) expect(typeof api.secrets[fn]).toBe('function');
    await api.secrets.list();
    await api.secrets.list({ limit: 50 });
    await api.secrets.fileLines('config/app.env');
    expect(invoke.mock.calls).toEqual([
      [IPC.SECRET_LIST],
      [IPC.SECRET_LIST, { limit: 50 }],
      [IPC.SECRET_FILE_LINES, 'config/app.env'],
    ]);
    expect(IPC.SECRET_LIST).toBe('secrets:list');
    expect(IPC.SECRET_FILE_LINES).toBe('secrets:file-lines');
  });

  it('registers main handlers for the epic 9 secret findings channels (SECRT-005)', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    expect(main).toContain('ipcMain.handle(IPC.SECRET_LIST');
    expect(main).toContain('ipcMain.handle(IPC.SECRET_FILE_LINES');
  });

  it('routes the epic 27 flow reach queries to their channels (FLOW-004)', async () => {
    for (const fn of ['reach', 'list', 'entryPoints']) expect(typeof api.flow[fn]).toBe('function');
    await api.flow.reach('src/users.js');
    await api.flow.list();
    await api.flow.entryPoints();
    expect(invoke.mock.calls).toEqual([
      [IPC.FLOW_REACH, 'src/users.js'],
      [IPC.FLOW_REACH_LIST],
      [IPC.FLOW_ENTRY_POINTS],
    ]);
    expect(IPC.FLOW_REACH).toBe('flow:reach');
    expect(IPC.FLOW_REACH_LIST).toBe('flow:reach-list');
    expect(IPC.FLOW_ENTRY_POINTS).toBe('flow:entry-points');
  });

  it('registers main handlers for the epic 27 flow reach channels (FLOW-004)', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    expect(main).toContain('ipcMain.handle(IPC.FLOW_REACH,');
    expect(main).toContain('ipcMain.handle(IPC.FLOW_REACH_LIST');
    expect(main).toContain('ipcMain.handle(IPC.FLOW_ENTRY_POINTS');
  });

  it('routes the epic 29 security findings queries to their channels, passing options only when given (SECF-010)', async () => {
    for (const fn of ['stats', 'findings', 'finding', 'fileLines']) expect(typeof api.security[fn]).toBe('function');
    await api.security.stats();
    await api.security.findings();
    await api.security.findings({ severity: 'high', suppressed: true, limit: 50 });
    await api.security.finding(7);
    await api.security.fileLines('src/users.js');
    expect(invoke.mock.calls).toEqual([
      [IPC.SECURITY_STATS],
      [IPC.SECURITY_FINDINGS],
      [IPC.SECURITY_FINDINGS, { severity: 'high', suppressed: true, limit: 50 }],
      [IPC.SECURITY_FINDING, 7],
      [IPC.SECURITY_FILE_LINES, 'src/users.js'],
    ]);
  });

  it('routes the epic 41 anti-pattern finding queries to their channels, passing options only when given (XLAP-020)', async () => {
    for (const fn of ['stats', 'findings', 'groups']) expect(typeof api.antipatterns[fn]).toBe('function');
    await api.antipatterns.stats();
    await api.antipatterns.stats({ includeAudit: true });
    await api.antipatterns.findings();
    await api.antipatterns.findings({ includeAudit: true, limit: 50 });
    await api.antipatterns.groups();
    await api.antipatterns.groups({ includeAudit: true });
    expect(invoke.mock.calls).toEqual([
      [IPC.ANTIPATTERN_STATS],
      [IPC.ANTIPATTERN_STATS, { includeAudit: true }],
      [IPC.ANTIPATTERN_FINDINGS],
      [IPC.ANTIPATTERN_FINDINGS, { includeAudit: true, limit: 50 }],
      [IPC.ANTIPATTERN_GROUPS],
      [IPC.ANTIPATTERN_GROUPS, { includeAudit: true }],
    ]);
  });

  it('registers main handlers for the epic 41 anti-pattern finding channels (XLAP-020)', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    expect(main).toContain('ipcMain.handle(IPC.ANTIPATTERN_STATS');
    expect(main).toContain('ipcMain.handle(IPC.ANTIPATTERN_FINDINGS');
    expect(main).toContain('ipcMain.handle(IPC.ANTIPATTERN_GROUPS');
  });

  it('registers main handlers for the epic 29 security findings channels (SECF-010)', () => {
    const main = fs.readFileSync(MAIN, 'utf8');
    expect(main).toContain('ipcMain.handle(IPC.SECURITY_STATS');
    expect(main).toContain('ipcMain.handle(IPC.SECURITY_FINDINGS,');
    expect(main).toContain('ipcMain.handle(IPC.SECURITY_FINDING,');
    expect(main).toContain('ipcMain.handle(IPC.SECURITY_FILE_LINES');
  });

  it('routes the Complexity thresholds setting to main (FR-014)', async () => {
    expect(typeof api.settings.thresholds).toBe('function');
    expect(typeof api.settings.setThresholds).toBe('function');
    await api.settings.thresholds();
    await api.settings.setThresholds('15/30');
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_THRESHOLDS_GET],
      [IPC.SETTINGS_THRESHOLDS_SET, '15/30'],
    ]);
  });

  it('routes the analysis exclusions get / set to main (epic 15 FR-093)', async () => {
    expect(typeof api.settings.exclusions).toBe('function');
    expect(typeof api.settings.setExclusions).toBe('function');
    await api.settings.exclusions();
    await api.settings.setExclusions(['vendor/', '*.min.js']);
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_EXCLUSIONS_GET],
      [IPC.SETTINGS_EXCLUSIONS_SET, ['vendor/', '*.min.js']],
    ]);
  });

  it('routes the online dependency lookups get / set to main (epic 8 FR-054)', async () => {
    expect(typeof api.settings.onlineLookups).toBe('function');
    expect(typeof api.settings.setOnlineLookups).toBe('function');
    await api.settings.onlineLookups();
    await api.settings.setOnlineLookups(false);
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_ONLINE_LOOKUPS_GET],
      [IPC.SETTINGS_ONLINE_LOOKUPS_SET, false],
    ]);
    const text = fs.readFileSync(PRELOAD, 'utf8');
    expect(text).toMatch(/onlineLookups: \(\) => Promise<boolean>/);
    expect(text).toMatch(/setOnlineLookups: \(enabled: boolean\) => Promise<boolean>/);
  });

  it('routes the secret scan get / set to main (epic 9 FR-060)', async () => {
    expect(typeof api.settings.secretScan).toBe('function');
    expect(typeof api.settings.setSecretScan).toBe('function');
    await api.settings.secretScan();
    await api.settings.setSecretScan(false);
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_SECRET_SCAN_GET],
      [IPC.SETTINGS_SECRET_SCAN_SET, false],
    ]);
    const text = fs.readFileSync(PRELOAD, 'utf8');
    expect(text).toMatch(/secretScan: \(\) => Promise<boolean>/);
    expect(text).toMatch(/setSecretScan: \(enabled: boolean\) => Promise<boolean>/);
  });

  it('routes the epic 10 models, providers and Ask calls to their channels (ASK-007)', async () => {
    await api.models.list();
    await api.models.download('qwen-3b');
    await api.models.cancel('qwen-3b');
    await api.models.delete('qwen-3b');
    await api.models.select('qwen-3b');
    await api.providers.settings();
    await api.providers.setSettings({ activeProvider: 'ollama' });
    await api.providers.test();
    await api.providers.test({ endpoint: 'http://127.0.0.1:11434', model: 'm' });
    await api.providers.runtimeStatus();
    await api.ask.start({ question: 'where?', scope: { path: 'src/a.js' } });
    await api.ask.cancel('ask-1');
    await api.ask.history();
    await api.ask.history({ limit: 20 });
    expect(invoke.mock.calls).toEqual([
      [IPC.MODELS_LIST],
      [IPC.MODEL_DOWNLOAD, 'qwen-3b'],
      [IPC.MODEL_DOWNLOAD_CANCEL, 'qwen-3b'],
      [IPC.MODEL_DELETE, 'qwen-3b'],
      [IPC.MODEL_SELECT, 'qwen-3b'],
      [IPC.PROVIDER_SETTINGS_GET],
      [IPC.PROVIDER_SETTINGS_SET, { activeProvider: 'ollama' }],
      [IPC.PROVIDER_TEST],
      [IPC.PROVIDER_TEST, { endpoint: 'http://127.0.0.1:11434', model: 'm' }],
      [IPC.PROVIDER_RUNTIME_STATUS],
      [IPC.ASK_START, { question: 'where?', scope: { path: 'src/a.js' } }],
      [IPC.ASK_CANCEL, 'ask-1'],
      [IPC.ASK_HISTORY],
      [IPC.ASK_HISTORY, { limit: 20 }],
    ]);
  });

  it('routes the epic 11 provider, key, privacy mode, guard and guard log calls to their channels (GUARD-005)', async () => {
    await api.providers.keyStatus();
    await api.providers.setKey('openrouter', 'sk-typed-by-the-user');
    await api.providers.removeKey('openai');
    await api.providers.openRouterModels();
    await api.providers.privacyMode();
    await api.guard.settings();
    await api.guard.setSettings({ keepFullSentText: true });
    await api.guard.respond('guard-1', 'send_redacted');
    await api.guard.log();
    await api.guard.log({ offset: 50, limit: 25 });
    await api.guard.logEntry(7);
    await api.guard.logIdForAnswer(3);
    expect(invoke.mock.calls).toEqual([
      [IPC.PROVIDER_KEY_STATUS],
      [IPC.PROVIDER_KEY_SET, 'openrouter', 'sk-typed-by-the-user'],
      [IPC.PROVIDER_KEY_REMOVE, 'openai'],
      [IPC.PROVIDER_OPENROUTER_MODELS],
      [IPC.PRIVACY_MODE_GET],
      [IPC.GUARD_SETTINGS_GET],
      [IPC.GUARD_SETTINGS_SET, { keepFullSentText: true }],
      [IPC.GUARD_DECISION_RESPOND, 'guard-1', 'send_redacted'],
      [IPC.GUARD_LOG_LIST],
      [IPC.GUARD_LOG_LIST, { offset: 50, limit: 25 }],
      [IPC.GUARD_LOG_ENTRY, 7],
      [IPC.GUARD_LOG_FOR_ANSWER, 3],
    ]);
  });

  it('models.onDownloadEvent, ask.onEvent, providers.onPrivacyMode and guard.onDecision subscribe to their push channels and return an unsubscribe', () => {
    for (const [subscribe, channel] of [
      [api.models.onDownloadEvent, IPC.MODEL_DOWNLOAD_EVENT],
      [api.ask.onEvent, IPC.ASK_EVENT],
      [api.providers.onPrivacyMode, IPC.PRIVACY_MODE_EVENT],
      [api.guard.onDecision, IPC.GUARD_DECISION_EVENT],
    ]) {
      listeners.clear();
      const cb = vi.fn();
      const off = subscribe(cb);
      const [[fn, ch]] = [...listeners];
      expect(ch).toBe(channel);
      fn({ sender: 'ignored' }, { type: 'token', token: 'x' });
      expect(cb).toHaveBeenCalledWith({ type: 'token', token: 'x' });
      off();
      expect(listeners.size).toBe(0);
    }
  });

  it('documents the exclusions API with JSDoc types', () => {
    const text = fs.readFileSync(PRELOAD, 'utf8');
    expect(text).toMatch(/@typedef\s*\{[\s\S]*?patterns: string\[\][\s\S]*?\}\s*ExclusionsState/);
    expect(text).toMatch(/exclusions: \(\) => Promise<ExclusionsState\|null>/);
    expect(text).toMatch(/setExclusions: \(patterns: string\[\]\) => Promise<SetExclusionsResult>/);
  });

  it('routes each call to its channel with its arguments', async () => {
    await api.git.check();
    await api.repo.openDialog();
    await api.repo.openPath('C:\\code\\x');
    await api.recents.list();
    await api.recents.remove('abc');
    await api.run.status();
    await api.repo.refresh();
    await api.repo.info();
    await api.inventory.summary();
    await api.files.tree();
    await api.files.content('src/a.js');
    await api.files.search('app', 10);
    expect(invoke.mock.calls).toEqual([
      [IPC.GIT_CHECK],
      [IPC.REPO_OPEN_DIALOG],
      [IPC.REPO_OPEN_PATH, 'C:\\code\\x'],
      [IPC.RECENTS_LIST],
      [IPC.RECENTS_REMOVE, 'abc'],
      [IPC.RUN_STATUS],
      [IPC.REPO_REFRESH],
      [IPC.REPO_INFO],
      [IPC.INVENTORY],
      [IPC.FILE_TREE],
      [IPC.FILE_CONTENT, 'src/a.js'],
      [IPC.FILE_SEARCH, 'app', 10],
    ]);
  });

  it('resolves dropped folders with webUtils.getPathForFile, never a File path property', async () => {
    const file = { name: 'harbor-api', path: 'should-not-be-used' };
    expect(api.repo.pathForFile(file)).toBe('/resolved/harbor-api');
    await api.repo.openDropped(file);
    expect(electronMock.webUtils.getPathForFile).toHaveBeenCalledWith(file);
    expect(invoke).toHaveBeenCalledWith(IPC.REPO_OPEN_PATH, '/resolved/harbor-api');
  });

  it('run.onEvent subscribes to run events, hands the callback the payload only, and returns an unsubscribe', () => {
    const got = [];
    const off = api.run.onEvent((e) => got.push(e));
    expect(listeners.size).toBe(1);
    const [fn, channel] = [...listeners.entries()][0];
    expect(channel).toBe(IPC.RUN_EVENT);
    fn({ sender: 'ipc-event' }, { type: 'run:started', runId: 1 });
    expect(got).toEqual([{ type: 'run:started', runId: 1 }]);
    off();
    expect(listeners.size).toBe(0);
  });

  it('is CommonJS and never exposes ipcRenderer or Node directly', () => {
    const text = fs.readFileSync(PRELOAD, 'utf8');
    expect(text).toMatch(/require\('electron'\)/);
    expect(text).not.toMatch(/^\s*import\s/m);
    expect(api.ipcRenderer).toBeUndefined();
    expect(api.require).toBeUndefined();
  });
});

describe('main process hardening and handlers (text contract; main.js needs Electron to load)', () => {
  const text = fs.readFileSync(MAIN, 'utf8');

  it('keeps contextIsolation and sandbox on and nodeIntegration off', () => {
    expect(text).toMatch(/contextIsolation:\s*true/);
    expect(text).toMatch(/sandbox:\s*true/);
    expect(text).toMatch(/nodeIntegration:\s*false/);
  });

  it('registers a handler for every renderer → main query channel', () => {
    // *_EVENT channels are main → renderer pushes, not handlers.
    const queryChannels = Object.keys(IPC).filter((k) => !k.startsWith('WINDOW_') && !k.endsWith('_EVENT'));
    for (const key of queryChannels) {
      expect(text, `ipcMain.handle(IPC.${key}`).toMatch(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
    }
    expect(text).toMatch(/IPC\.RUN_EVENT/);
  });

  it('wires the epic 10 handlers to aiHandlers, passing the requesting window for streamed calls (ASK-007)', () => {
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n', start));
    };
    for (const key of ['MODEL_DOWNLOAD', 'ASK_START', 'ASK_CANCEL']) expect(handler(key)).toMatch(/aiHandlers\.\w+\(e\.sender,/);
    for (const key of ['MODELS_LIST', 'MODEL_DOWNLOAD_CANCEL', 'MODEL_DELETE', 'MODEL_SELECT', 'PROVIDER_SETTINGS_GET', 'PROVIDER_SETTINGS_SET', 'PROVIDER_TEST', 'PROVIDER_RUNTIME_STATUS', 'ASK_HISTORY']) {
      expect(handler(key)).toMatch(/aiHandlers\.\w+\(/);
    }
    // Epic 11 (GUARD-005): keys, the OpenRouter model list and privacy mode go
    // to aiHandlers; guard settings, the log and decision answers to
    // guardHandlers, with the answering window for decisions.
    for (const key of ['PROVIDER_KEY_STATUS', 'PROVIDER_KEY_SET', 'PROVIDER_KEY_REMOVE', 'PROVIDER_OPENROUTER_MODELS', 'PRIVACY_MODE_GET']) {
      expect(handler(key)).toMatch(/aiHandlers\.\w+\(/);
    }
    for (const key of ['GUARD_SETTINGS_GET', 'GUARD_SETTINGS_SET', 'GUARD_LOG_LIST', 'GUARD_LOG_ENTRY', 'GUARD_LOG_FOR_ANSWER']) {
      expect(handler(key)).toMatch(/guardHandlers\.\w+\(/);
    }
    expect(handler('GUARD_DECISION_RESPOND')).toMatch(/guardHandlers\.\w+\(e\.sender,/);
    expect(text).toMatch(/confirmSend:\s*\(?[^\n]*guardDecisions\.confirm/);
    expect(text).toMatch(/notifyPrivacyMode:[^\n]*IPC\.PRIVACY_MODE_EVENT/);
    expect(text).toMatch(/guardDecisions\?\.dispose\(\)/);
    // Downloads are by registry id only: main never calls the URL entry point.
    expect(text).not.toMatch(/downloadUrl/);
    // The inference host is its own utilityProcess and is shut down on quit.
    expect(text).toMatch(/utilityProcess\.fork\([^)]*inference\/host\.js/);
    expect(text).toMatch(/inferenceClient\?\.dispose\(\)/);
    expect(text).toMatch(/aiHandlers\?\.dispose\(\)/);
  });

  it('wires the exclusions handlers without starting a run (EXCL-004)', () => {
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf(');', start) + 2);
    };
    for (const key of ['SETTINGS_EXCLUSIONS_GET', 'SETTINGS_EXCLUSIONS_SET']) {
      expect(handler(key)).toMatch(/exclusionsHandlers/);
      expect(handler(key)).not.toMatch(/refresh|startRun|launchRun/);
    }
  });

  it('wires the online lookups setting to the settings store and passes it with every run (epic 8 FR-054)', () => {
    expect(text).toMatch(/ipcMain\.handle\(\s*IPC\.SETTINGS_ONLINE_LOOKUPS_GET,[^\n]*settings\.getOnlineDependencyLookups\(\)/);
    expect(text).toMatch(/ipcMain\.handle\(\s*IPC\.SETTINGS_ONLINE_LOOKUPS_SET,[^\n]*settings\.setOnlineDependencyLookups\(/);
    // The opener's startRun reads the flag at run time, not once at start-up. Since epic 33
    // it comes from the repo's preferences through runFlagsFor (repoRunFlags.js).
    expect(text).toMatch(/startRun: \(msg\) =>\s*workerManager\.startRun\(\{\s*\.\.\.msg,[\s\S]*?\.\.\.runFlagsFor\(repoPreferences, msg\.repoId\),\s*\}\)/);
  });

  it('wires the secret scan setting to the settings store and passes it with every run (epic 9 FR-060)', () => {
    expect(text).toMatch(/ipcMain\.handle\(\s*IPC\.SETTINGS_SECRET_SCAN_GET,[^\n]*settings\.getSecretScan\(\)/);
    expect(text).toMatch(/ipcMain\.handle\(\s*IPC\.SETTINGS_SECRET_SCAN_SET,[^\n]*settings\.setSecretScan\(/);
    // START_RUN carries secretScan alongside onlineLookups, read at run time. Since epic 33
    // both come from the repo's preferences through runFlagsFor (repoRunFlags.js).
    expect(text).toMatch(/startRun: \(msg\) =>\s*workerManager\.startRun\(\{\s*\.\.\.msg,[\s\S]*?\.\.\.runFlagsFor\(repoPreferences, msg\.repoId\),\s*\}\)/);
  });
});

describe('AI explanations, module summaries and the summaries switch (epic 12 AIEXP-003)', () => {
  const NEW_CHANNELS = {
    EXPLANATION_GET: 'explanations:get',
    EXPLANATION_GENERATE: 'explanations:generate',
    MODULE_SUMMARY_GET: 'module-summaries:get',
    MODULE_SUMMARY_REGENERATE: 'module-summaries:regenerate',
    MODULE_SUMMARY_ESTIMATE: 'module-summaries:estimate',
    SETTINGS_MODULE_SUMMARIES_GET: 'settings:module-summaries:get',
    SETTINGS_MODULE_SUMMARIES_SET: 'settings:module-summaries:set',
  };

  it('defines the channels and documents them in the ipcChannels header', () => {
    for (const [key, name] of Object.entries(NEW_CHANNELS)) expect(IPC[key], key).toBe(name);
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of Object.keys(NEW_CHANNELS)) expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
  });

  it('exposes them as narrow preload functions over their channels', async () => {
    invoke.mockClear();
    const api = loadPreload();
    await api.explanations.get({ kind: 'hotspot', target: 'src/a.js' });
    await api.explanations.generate({ kind: 'commit', target: 'abc1234', regenerate: true });
    await api.moduleSummaries.get('src');
    await api.moduleSummaries.regenerate('src');
    await api.moduleSummaries.estimate();
    await api.settings.moduleSummaries();
    await api.settings.setModuleSummaries(true);
    expect(invoke.mock.calls).toEqual([
      [IPC.EXPLANATION_GET, { kind: 'hotspot', target: 'src/a.js' }],
      [IPC.EXPLANATION_GENERATE, { kind: 'commit', target: 'abc1234', regenerate: true }],
      [IPC.MODULE_SUMMARY_GET, 'src'],
      [IPC.MODULE_SUMMARY_REGENERATE, 'src'],
      [IPC.MODULE_SUMMARY_ESTIMATE],
      [IPC.SETTINGS_MODULE_SUMMARIES_GET],
      [IPC.SETTINGS_MODULE_SUMMARIES_SET, true],
    ]);
    expect(Object.keys(api.explanations).sort()).toEqual(['generate', 'get']);
    expect(Object.keys(api.moduleSummaries).sort()).toEqual(['estimate', 'get', 'regenerate']);
  });

  it('wires main to explanationHandlers, passing the requesting window for generation', () => {
    const text = fs.readFileSync(MAIN, 'utf8');
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n', start));
    };
    expect(handler('EXPLANATION_GENERATE')).toMatch(/explanationHandlers\.generateExplanation\(e\.sender,/);
    for (const key of ['EXPLANATION_GET', 'MODULE_SUMMARY_GET', 'MODULE_SUMMARY_REGENERATE', 'MODULE_SUMMARY_ESTIMATE', 'SETTINGS_MODULE_SUMMARIES_GET', 'SETTINGS_MODULE_SUMMARIES_SET']) {
      expect(handler(key)).toMatch(/explanationHandlers\.\w+\(/);
    }
  });
});
