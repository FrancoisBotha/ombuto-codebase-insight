// REPSET-002 (epic 33 §3 "Main reads per-repo values", FR-192, NFR-064): every
// main-process reader of the Analysis options takes the value of the repo
// concerned from repoPreferencesStore, not the app-wide settings (which now
// only mean "defaults for new repositories"):
// - START_RUN's onlineLookups, secretScan, moduleSummaries, historyMonths and
//   semanticSearch (runFlagsFor, which main.js spreads into its one startRun);
// - the head-change monitor's auto re-analyse, for the repo whose HEAD moved;
// - Ask's default retrieval mode and semantic search gate (aiIpc.js);
// - the module summary gate (explanationIpc.js);
// - the report's secret-scan flag (reportIpc.js);
// - the stage-switch resolver's globalSetting (stageSwitches.js).
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettingsStore, historyRangeMonths } from '../../../src/main/settings/settingsStore.js';
import {
  createRepoPreferencesStore,
  migrateRepoPreferences,
  newRepoDefaults,
} from '../../../src/main/settings/repoPreferencesStore.js';
import { runFlagsFor, repoRunFlags } from '../../../src/main/settings/repoRunFlags.js';
import { createHeadChangeMonitor } from '../../../src/main/repo/headChangeMonitor.js';
import { createAiHandlers, RETRIEVAL_MODE_UNAVAILABLE } from '../../../src/main/ai/aiIpc.js';
import { createExplanationHandlers } from '../../../src/main/ai/explanationIpc.js';
import { createReportHandlers } from '../../../src/main/report/reportIpc.js';
import { createReportSettingsStore } from '../../../src/main/report/reportSettingsStore.js';
import {
  resolveSwitches,
  resolveRepoSwitches,
  stageGlobalsFromPreferences,
  SWITCH_STATE,
  OFF_IN_SETTINGS_REASON,
} from '../../../src/shared/pipeline/stageSwitches.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { createDepsSecretsStage } from '../../../src/worker/stages/depsSecrets.js';
import { aiEnrichmentStage, SUMMARIES_OFF_REASON } from '../../../src/worker/stages/aiEnrichment.js';
import { createEmbedCodeStage, NO_EMBEDDING_MODEL_REASON } from '../../../src/worker/stages/embedCode.js';
import { makeTempDb, seedCommit, COMMIT_A } from './queries/seedInsightDb.js';
import { buildReportFixture, CURRENT } from './report/reportFixture.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

/** A settings store and a repo preferences store whose defaults are its values, as main wires them. */
function stores(settingsData = {}) {
  const settings = createSettingsStore({ store: memoryStore(settingsData) });
  const repoPreferences = createRepoPreferencesStore({ store: memoryStore(), defaults: () => newRepoDefaults(settings) });
  return { settings, repoPreferences };
}

/** START_RUN's five analysis flags as main.js built them before epic 33 (from the global settings). */
const preUpgradeFlags = (settings) => ({
  onlineLookups: settings.getOnlineDependencyLookups(),
  secretScan: settings.getSecretScan(),
  moduleSummaries: settings.getModuleSummaries(),
  historyMonths: settings.getHistoryMonths(),
  semanticSearch: settings.getSemanticSearch(),
});

const FLAG_KEYS = ['onlineLookups', 'secretScan', 'moduleSummaries', 'historyMonths', 'semanticSearch'];
const pickFlags = (msg) => Object.fromEntries(FLAG_KEYS.map((k) => [k, msg[k]]));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** main.js's startRun, as checked below: the message, the per-run extras, then the repo's own flags. */
const createRunStarter = ({ startRun, repoPreferences, perRun = () => ({}) }) => (msg) =>
  startRun({ ...msg, ...perRun(msg), ...runFlagsFor(repoPreferences, msg.repoId) });

describe('START_RUN flags come from the repo being analysed', () => {
  it('main.js\'s one startRun spreads the analysed repo\'s flags and reads none of them from the global settings', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    const startRun = /startRun: \(msg\) =>\s*workerManager\.startRun\(\{([\s\S]*?)\}\),/.exec(main);
    expect(startRun).not.toBeNull();
    expect(startRun[1]).toMatch(/\.\.\.runFlagsFor\(repoPreferences, msg\.repoId\),\s*$/);
    for (const key of FLAG_KEYS) expect(startRun[1]).not.toMatch(new RegExp(`\\b${key}:`));
    expect(startRun[1]).not.toMatch(/settings\./);
    expect(main.match(/workerManager\.startRun\(/g)).toHaveLength(1);
  });

  it('main.js wires every other reader to the repo\'s preferences', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    const block = (name) => new RegExp(`${name}\\(\\{([\\s\\S]*?)\\n  \\}\\);`).exec(main)?.[1] ?? '';
    expect(block('createHeadChangeMonitor')).toMatch(/autoReanalyse: \(repoId\) => repoPreferences\.resolve\(repoId\)\.autoReanalyseOnBranchSwitch/);
    expect(block('createHeadChangeMonitor')).not.toMatch(/\bsettings\b/);
    expect(block('createReportHandlers')).toMatch(/secretScan: \(repo\) => repoPreferences\.resolve\(repo\.repoId\)\.secretScan/);
    expect(block('createAiHandlers')).toMatch(/repoPreferences: \(repoId\) => repoPreferences\?\.resolve\(repoId\)/);
    expect(block('createExplanationHandlers')).toMatch(/repoPreferences: \(repoId\) => repoPreferences\?\.resolve\(repoId\)/);
    // The only settings getters left for the moved keys are the Settings IPC (the new-repo defaults).
    const getters = main.match(/settings\??\.get(OnlineDependencyLookups|SecretScan|ModuleSummaries|HistoryMonths|SemanticSearch|DefaultRetrievalMode|AutoReanalyseOnBranchSwitch)\(/g) ?? [];
    expect(getters.sort()).toEqual(['settings.getAutoReanalyseOnBranchSwitch(', 'settings.getOnlineDependencyLookups(', 'settings.getSecretScan(']);
  });

  it('repoRunFlags maps a repo\'s preferences to the five START_RUN flags', () => {
    expect(
      repoRunFlags({
        onlineDependencyLookups: false,
        secretScan: true,
        moduleSummaries: true,
        historyRange: '12',
        semanticSearch: false,
      }),
    ).toEqual({ onlineLookups: false, secretScan: true, moduleSummaries: true, historyMonths: 12, semanticSearch: false });
    expect(repoRunFlags({ historyRange: 'all' }).historyMonths).toBe(historyRangeMonths('all'));
  });

  it('two repos with different values each get their own flags, and the global settings are not read', () => {
    const { settings, repoPreferences } = stores();
    repoPreferences.set('repo-a', { onlineDependencyLookups: false, secretScan: false, moduleSummaries: true, historyRange: '6', semanticSearch: true });
    repoPreferences.set('repo-b', { onlineDependencyLookups: true, secretScan: true, moduleSummaries: false, historyRange: 'all', semanticSearch: false });
    // Changing a default afterwards never changes an existing repo.
    settings.setOnlineDependencyLookups(true);
    settings.setModuleSummaries(false);
    for (const getter of ['getOnlineDependencyLookups', 'getSecretScan', 'getModuleSummaries', 'getHistoryMonths', 'getSemanticSearch']) {
      vi.spyOn(settings, getter);
    }

    const startRun = vi.fn();
    const start = createRunStarter({ startRun, repoPreferences, perRun: (msg) => ({ stages: { tag: msg.repoId } }) });
    start({ repoId: 'repo-a', repoPath: '/a', headSha: 'a'.repeat(40) });
    start({ repoId: 'repo-b', repoPath: '/b', headSha: 'b'.repeat(40) });

    expect(startRun).toHaveBeenCalledTimes(2);
    const [a, b] = startRun.mock.calls.map(([msg]) => msg);
    expect(pickFlags(a)).toEqual({ onlineLookups: false, secretScan: false, moduleSummaries: true, historyMonths: 6, semanticSearch: true });
    expect(pickFlags(b)).toEqual({ onlineLookups: true, secretScan: true, moduleSummaries: false, historyMonths: null, semanticSearch: false });
    // The message and the per-run extras are kept.
    expect(a).toMatchObject({ repoId: 'repo-a', repoPath: '/a', stages: { tag: 'repo-a' } });
    expect(b).toMatchObject({ repoId: 'repo-b', repoPath: '/b', stages: { tag: 'repo-b' } });
    for (const getter of ['getOnlineDependencyLookups', 'getSecretScan', 'getModuleSummaries', 'getHistoryMonths', 'getSemanticSearch']) {
      expect(settings[getter]).not.toHaveBeenCalled();
    }
  });

  it('NFR-064: on a migrated settings file the first run\'s START_RUN flags equal the pre-upgrade flags', () => {
    // Non-default global values and three recent repos.
    const { settings, repoPreferences } = stores({
      onlineDependencyLookups: false,
      secretScan: false,
      moduleSummaries: true,
      historyRange: '24',
      autoReanalyseOnBranchSwitch: true,
      semanticSearch: true,
      defaultRetrievalMode: 'semantic',
    });
    const before = preUpgradeFlags(settings);
    const recents = { list: () => [{ repoId: 'r1' }, { repoId: 'r2' }, { repoId: 'r3' }] };
    expect(migrateRepoPreferences({ repoPreferences, recents }).seeded).toEqual(['r1', 'r2', 'r3']);

    const startRun = vi.fn();
    const start = createRunStarter({ startRun, repoPreferences });
    for (const repoId of ['r1', 'r2', 'r3']) start({ repoId, repoPath: `/${repoId}`, headSha: 'c'.repeat(40) });
    for (const [msg] of startRun.mock.calls) expect(pickFlags(msg)).toEqual(before);
    expect(before).toEqual({ onlineLookups: false, secretScan: false, moduleSummaries: true, historyMonths: 24, semanticSearch: true });
  });

  it('NFR-064: with default global values the migrated flags also equal the pre-upgrade ones', () => {
    const { settings, repoPreferences } = stores();
    const before = preUpgradeFlags(settings);
    migrateRepoPreferences({ repoPreferences, recents: { list: () => [{ repoId: 'r1' }] } });
    const startRun = vi.fn();
    createRunStarter({ startRun, repoPreferences })({ repoId: 'r1' });
    expect(pickFlags(startRun.mock.calls[0][0])).toEqual(before);
  });
});

describe('a newly opened repo whose matching defaults are off (NFR-064)', () => {
  let t;
  afterEach(() => t?.cleanup());

  it('makes no online dependency lookup and no remote AI (module summary) request on its first run', async () => {
    const { repoPreferences } = stores({ onlineDependencyLookups: false, moduleSummaries: false });
    // An older repo with lookups and summaries on must not leak into the new one.
    repoPreferences.set('old-repo', { onlineDependencyLookups: true, moduleSummaries: true });

    // openRepo seeds before the first START_RUN (REPSET-001).
    repoPreferences.seed('new-repo');
    const startRun = vi.fn();
    createRunStarter({ startRun, repoPreferences })({ repoId: 'new-repo', repoPath: '/new', headSha: COMMIT_A });
    const msg = startRun.mock.calls[0][0];
    expect(msg.onlineLookups).toBe(false);
    expect(msg.moduleSummaries).toBe(false);

    // The worker runs with those flags: deps_secrets with real lockfiles and a
    // lookup wired in never calls it…
    t = makeTempDb();
    seedCommit(t.db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'requirements.txt', content: 'requests==2.28.0\nflask==2.0.0\n' },
        { path: 'src/app.py', content: 'print(1)\n' },
      ],
      runStatus: null,
    });
    const lookupAdvisories = vi.fn(() => {
      throw new Error('no advisory lookup may be made');
    });
    const lookupRegistries = vi.fn(() => {
      throw new Error('no registry lookup may be made');
    });
    const result = runPipeline({
      db: t.db,
      stages: [createDepsSecretsStage({ lookupAdvisories, lookupRegistries })],
      startRun: { ...msg, repoPath: t.repoPath, repoId: 'r'.repeat(32), branch: 'main' },
    });
    expect(result.status).toBe('done');
    expect(t.db.prepare('SELECT count(*) AS n FROM raw_lockfile_entry').get().n).toBeGreaterThan(0);
    expect(lookupAdvisories).not.toHaveBeenCalled();
    expect(lookupRegistries).not.toHaveBeenCalled();

    // …and the AI enrichment stage sends no module summary request.
    const requestAi = vi.fn(async () => ({ ok: true }));
    const ai = aiEnrichmentStage.run({ ...msg, db: t.db, commitSha: COMMIT_A, requestAi, progress: () => {} });
    expect(ai).toEqual({ skipped: SUMMARIES_OFF_REASON });
    expect(requestAi).not.toHaveBeenCalled();
  });
});

describe('semantic search on with no embedding model downloaded', () => {
  it('keeps today\'s Embed code skip reason', () => {
    const { repoPreferences } = stores();
    repoPreferences.set('r1', { semanticSearch: true });
    const startRun = vi.fn();
    // main adds the downloaded embedding model, if any, per run; none here.
    createRunStarter({ startRun, repoPreferences, perRun: () => ({ embeddingModel: null }) })({ repoId: 'r1' });
    const msg = startRun.mock.calls[0][0];
    expect(msg.semanticSearch).toBe(true);
    const requestAi = vi.fn();
    expect(createEmbedCodeStage().run({ ...msg, requestAi })).toEqual({ skipped: NO_EMBEDDING_MODEL_REASON });
    expect(requestAi).not.toHaveBeenCalled();
  });
});

describe('head-change monitor reads the repo whose HEAD moved', () => {
  const opener = (repoId) => ({
    checkHead: vi.fn(async () => ({ changed: true, repoId, previousSha: 'a'.repeat(40), headSha: 'b'.repeat(40), branch: 'x', hasSnapshot: false })),
    reanalyse: vi.fn(async () => ({ ok: true })),
  });

  it('auto re-analyses only for the repo whose own value is on (two repos)', async () => {
    const { repoPreferences } = stores({ autoReanalyseOnBranchSwitch: false });
    repoPreferences.set('repo-on', { autoReanalyseOnBranchSwitch: true });
    repoPreferences.set('repo-off', { autoReanalyseOnBranchSwitch: false });
    // The focused window's repo is irrelevant: only the moved repo's value counts.
    const autoReanalyse = vi.fn((repoId) => repoPreferences.resolve(repoId).autoReanalyseOnBranchSwitch);

    const onOpener = opener('repo-on');
    const emitted = [];
    const onMonitor = createHeadChangeMonitor({ opener: onOpener, autoReanalyse, isRunning: () => false, emit: (e) => emitted.push(e) });
    const on = await onMonitor.check();
    expect(autoReanalyse).toHaveBeenLastCalledWith('repo-on');
    expect(on).toMatchObject({ repoId: 'repo-on', autoReanalyse: true, started: true });
    expect(onOpener.reanalyse).toHaveBeenCalledTimes(1);

    const offOpener = opener('repo-off');
    const offMonitor = createHeadChangeMonitor({ opener: offOpener, autoReanalyse, isRunning: () => false, emit: (e) => emitted.push(e) });
    const off = await offMonitor.check();
    expect(autoReanalyse).toHaveBeenLastCalledWith('repo-off');
    expect(off).toMatchObject({ repoId: 'repo-off', autoReanalyse: false, started: false });
    expect(offOpener.reanalyse).not.toHaveBeenCalled();
    expect(emitted.map((e) => e.repoId)).toEqual(['repo-on', 'repo-off']);
  });

  it('the per-repo reader wins over the settings store when both are given', async () => {
    const settings = { getAutoReanalyseOnBranchSwitch: vi.fn(() => true) };
    const o = opener('repo-off');
    const monitor = createHeadChangeMonitor({ opener: o, settings, autoReanalyse: () => false, isRunning: () => false, emit: () => {} });
    expect(await monitor.check()).toMatchObject({ autoReanalyse: false, started: false });
    expect(settings.getAutoReanalyseOnBranchSwitch).not.toHaveBeenCalled();
  });
});

describe('Ask uses the repo\'s default retrieval mode and semantic search gate', () => {
  const EMBED_ID = 'embed-model';
  function ai({ repo, prefs, settings }) {
    const states = { big: 'ready', [EMBED_ID]: 'ready' };
    const runs = [];
    const handlers = createAiHandlers({
      modelStore: {
        registry: { models: [{ id: 'big', kind: 'chat', default: true }], embeddingModels: [{ id: EMBED_ID, kind: 'embedding', dimensions: 8 }] },
        listModels: () => [],
        listEmbeddingModels: () => [],
        getEmbeddingModel: () => ({ id: EMBED_ID, name: 'E', state: states[EMBED_ID] }),
        getActiveModelId: () => 'big',
        getState: (id) => states[id],
      },
      modelsDir: '/models',
      providerSettings: { getActiveProvider: () => 'embedded', getOllamaConfig: () => ({}), getOllamaModel: () => '', getCpuOnly: () => false },
      providers: { embedded: { describe: () => ({ provider: 'embedded', model: 'big' }), generate: vi.fn() }, ollama: { describe: () => ({}) } },
      totalMemBytes: 16 * 1024 ** 3,
      currentRepo: () => repo,
      openAskDb: () => ({ close: () => {}, open: true }),
      readHistory: () => [],
      runAsk: async (opts) => {
        runs.push(opts);
        return { status: 'done', answerId: 1, question: opts.question, retrievalMode: opts.retrievalMode, citations: [], snippets: [] };
      },
      tokenBudget: () => 1000,
      defer: (fn) => fn(),
      settings,
      repoPreferences: (repoId) => prefs[repoId] ?? null,
      embed: async (texts) => texts.map(() => new Float32Array(8)),
      countVectors: () => 5,
    });
    return { handlers, runs };
  }
  const globals = (over = {}) => ({ getSemanticSearch: () => true, getDefaultRetrievalMode: () => 'semantic', ...over });
  const sender = () => ({ id: 1, send: vi.fn(), isDestroyed: () => false, once: vi.fn() });

  it('a repo with semantic search off gets the disabled reason even when the default is on', () => {
    const { handlers } = ai({ repo: { repoId: 'a', path: '/a', headSha: 'a'.repeat(40) }, prefs: { a: { semanticSearch: false, defaultRetrievalMode: 'semantic' } }, settings: globals() });
    const modes = handlers.retrievalModes();
    expect(modes.semanticSearchEnabled).toBe(false);
    expect(modes.modes.semantic).toEqual({ available: false, reason: RETRIEVAL_MODE_UNAVAILABLE.disabled });
    expect(modes.defaultMode).toBe('lexical');
  });

  it('two repos: each gets its own default mode and gate on Ask', async () => {
    const prefs = { a: { semanticSearch: true, defaultRetrievalMode: 'semantic' }, b: { semanticSearch: false, defaultRetrievalMode: null } };
    const A = ai({ repo: { repoId: 'a', path: '/a', headSha: 'a'.repeat(40) }, prefs, settings: globals({ getSemanticSearch: () => false, getDefaultRetrievalMode: () => null }) });
    expect(A.handlers.retrievalModes()).toMatchObject({ semanticSearchEnabled: true, savedDefaultMode: 'semantic', defaultMode: 'semantic' });
    expect(A.handlers.startAsk(sender(), { question: 'q?' })).toMatchObject({ ok: true, retrievalMode: 'semantic' });
    await new Promise((r) => setImmediate(r));
    expect(A.runs[0].semantic?.modelId).toBe(EMBED_ID);

    const B = ai({ repo: { repoId: 'b', path: '/b', headSha: 'b'.repeat(40) }, prefs, settings: globals() });
    expect(B.handlers.retrievalModes()).toMatchObject({ semanticSearchEnabled: false, savedDefaultMode: null, defaultMode: 'lexical' });
    expect(B.handlers.startAsk(sender(), { question: 'q?' })).toMatchObject({ ok: true, retrievalMode: 'lexical' });
    await new Promise((r) => setImmediate(r));
    expect(B.runs[0].semantic).toBeNull();
  });

  it('the Settings getters stay the new-repo defaults', () => {
    const { handlers } = ai({ repo: { repoId: 'a', path: '/a', headSha: 'a'.repeat(40) }, prefs: { a: { semanticSearch: false, defaultRetrievalMode: 'lexical' } }, settings: globals() });
    expect(handlers.semanticSearch()).toBe(true);
    expect(handlers.defaultRetrievalMode()).toBe('semantic');
  });
});

describe('module summaries gate on the repo\'s moduleSummaries value (explanationIpc)', () => {
  function explanations({ repo, prefs, globalOn = true }) {
    const moduleSummaries = { regenerateModuleSummary: vi.fn(async () => ({ ok: true })), countModulesToSummarise: vi.fn(async () => ({})) };
    const handlers = createExplanationHandlers({
      currentRepo: () => repo,
      openDb: () => {
        throw new Error('no db');
      },
      resolveProvider: () => ({ ok: true, provider: {} }),
      settings: { getModuleSummaries: () => globalOn, setModuleSummaries: (v) => v },
      repoPreferences: (repoId) => prefs[repoId] ?? null,
      moduleSummaries,
    });
    return { handlers, moduleSummaries };
  }

  it('a repo with module summaries off sends no module summary request', async () => {
    const { handlers, moduleSummaries } = explanations({ repo: { repoId: 'off', path: '/off', headSha: 'a'.repeat(40) }, prefs: { off: { moduleSummaries: false } } });
    expect(handlers.repoModuleSummaries()).toBe(false);
    expect(await handlers.regenerateModuleSummary('src')).toMatchObject({ ok: false, code: 'module_summaries_off' });
    expect(moduleSummaries.regenerateModuleSummary).not.toHaveBeenCalled();
  });

  it('a repo with module summaries on reaches the service, while the global default is off', async () => {
    const { handlers, moduleSummaries } = explanations({ repo: { repoId: 'on', path: '/on', headSha: 'a'.repeat(40) }, prefs: { on: { moduleSummaries: true } }, globalOn: false });
    expect(handlers.repoModuleSummaries()).toBe(true);
    await handlers.regenerateModuleSummary('src');
    expect(moduleSummaries.regenerateModuleSummary).toHaveBeenCalledWith('src');
    // The Settings getter stays the new-repo default.
    expect(handlers.getModuleSummariesSetting()).toBe(false);
  });
});

describe('the report uses the repo\'s secretScan flag', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('two repos over the same data: only the one with the scan off reports it off', async () => {
    fx = await buildReportFixture();
    const prefs = { on: { secretScan: true }, off: { secretScan: false } };
    let repo = null;
    const h = createReportHandlers({
      query: (fn) => fn(fx.db, repo),
      currentRepo: () => repo,
      reportSettings: createReportSettingsStore({ store: memoryStore() }),
      secretScan: (open) => prefs[open.repoId].secretScan,
    });
    repo = { repoId: 'off', headSha: CURRENT, name: 'x' };
    expect(JSON.stringify(h.model().sections.secrets)).toContain('The secret scan is off');
    repo = { repoId: 'on', headSha: CURRENT, name: 'x' };
    expect(JSON.stringify(h.model().sections.secrets)).not.toContain('The secret scan is off');
  });
});

describe('stage switches resolve globalSetting against the repo\'s preference value', () => {
  it('stageGlobalsFromPreferences picks each switch\'s globalSetting from the repo\'s preferences', () => {
    expect(stageGlobalsFromPreferences({ secretScan: false, moduleSummaries: true, semanticSearch: false, onlineDependencyLookups: false })).toEqual({
      secretScan: false,
      moduleSummaries: true,
      semanticSearch: false,
    });
    expect(stageGlobalsFromPreferences(null)).toEqual({});
  });

  it('resolveRepoSwitches equals resolveSwitches against those globals, per repo', () => {
    const { repoPreferences } = stores();
    repoPreferences.set('a', { secretScan: false, moduleSummaries: true, semanticSearch: true });
    repoPreferences.set('b', { secretScan: true, moduleSummaries: false, semanticSearch: true });
    const a = resolveRepoSwitches({}, repoPreferences.resolve('a'));
    const b = resolveRepoSwitches({}, repoPreferences.resolve('b'));
    expect(a.secret_scan).toEqual({ run: false, state: SWITCH_STATE.OFF_GLOBAL, reason: OFF_IN_SETTINGS_REASON });
    expect(a.ai_enrichment.run).toBe(true);
    expect(b.secret_scan.run).toBe(true);
    expect(b.ai_enrichment.state).toBe(SWITCH_STATE.OFF_GLOBAL);
    expect(a).toEqual(resolveSwitches({}, stageGlobalsFromPreferences(repoPreferences.resolve('a'))));
  });

  it('the START_RUN flags the worker resolves against are the repo\'s stage globals', () => {
    const { repoPreferences } = stores();
    repoPreferences.set('a', { secretScan: false, moduleSummaries: true, semanticSearch: false });
    const flags = repoRunFlags(repoPreferences.resolve('a'));
    const { secretScan, moduleSummaries, semanticSearch } = flags;
    expect({ secretScan, moduleSummaries, semanticSearch }).toEqual(stageGlobalsFromPreferences(repoPreferences.resolve('a')));
  });
});
