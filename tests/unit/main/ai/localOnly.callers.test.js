// LOCLLM-001 (epic 43): "Local LLM only" through the provider settings IPC
// (aiIpc.js) and the LLM callers. The IPC reads and saves localLlmOnly and the
// privacy mode reports it (AC4). With the setting on and a remote provider
// forced into the store behind the setters' back, Ask, module summaries and
// the code map run each refuse without reaching the network: the injected
// fetch and CLI runner are never called and no guard_log row is written (AC5).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { createModuleSummaryService } from '../../../../src/main/ai/moduleSummaries.js';
import { createCodemapHandlers } from '../../../../src/main/ai/codemap/codemapIpc.js';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';
import { stubSpawn, installedAt } from './providers/cli/cliStub.js';

function stubLocal() {
  return {
    generate: vi.fn(),
    describe: () => ({ provider: 'embedded', model: 'qwen-3b', badge: 'Local · Embedded' }),
    status: async () => null,
    test: vi.fn(async () => ({ ok: true, modelAvailable: true })),
  };
}

function setup({ t, forced = null, localOnly = true, notifyPrivacyMode } = {}) {
  const env = remoteSetup();
  env.providerSettings.setActiveProvider('embedded');
  if (localOnly) env.providerSettings.setLocalLlmOnly(true);
  if (forced) Object.assign(env.settingsStore.data, forced);
  const fetch = vi.fn(env.fetch);
  const stub = stubSpawn((child) => child.finish('OK.'));
  const spawn = vi.fn(stub.spawn);
  const cli = { spawn, findCli: installedAt('/opt/bin/fake-cli'), platform: 'linux', processKill: () => {} };
  const guardedSend = createGuardedSend({ ...env, fetch, cli });
  const embedded = stubLocal();
  const ollama = stubLocal();
  const runAsk = vi.fn();
  const handlers = createAiHandlers({
    modelStore: { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'qwen-3b', getState: () => 'ready', setActiveModelId: (id) => id },
    modelsDir: 'C:\\models',
    providerSettings: env.providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    keyStore: env.keyStore,
    totalMemBytes: 8 * 1024 ** 3,
    currentRepo: () => (t ? { repoId: 'r1', path: t.repoPath, headSha: COMMIT_A } : null),
    openAskDb: () => (t ? openInsightDb(t.repoPath, { userDataPath: t.userDataPath }) : null),
    readHistory: () => [],
    runAsk,
    defer: (fn) => fn(),
    ...(notifyPrivacyMode ? { notifyPrivacyMode } : {}),
  });
  return { env, handlers, fetch, spawn, cli, runAsk, embedded, ollama };
}

const FORCED = [
  ['openrouter', { activeProvider: 'openrouter' }],
  ['direct', { activeProvider: 'direct' }],
  ['cli:claude', { activeProvider: 'cli:claude' }],
  ['remote ollama', { activeProvider: 'ollama', ollamaEndpoint: 'http://10.1.2.3:11434', ollamaModel: 'qwen' }],
];

describe('provider settings IPC: localLlmOnly (AC4)', () => {
  it('reads localLlmOnly (default false) in the provider settings', () => {
    const { handlers } = setup({ localOnly: false });
    expect(handlers.getProviderSettings().localLlmOnly).toBe(false);
  });

  it('saves localLlmOnly; turning it on moves a remote active provider to embedded', () => {
    const { handlers, env } = setup({ localOnly: false });
    expect(handlers.setProviderSettings({ activeProvider: 'openrouter' }).ok).toBe(true);
    const r = handlers.setProviderSettings({ localLlmOnly: true });
    expect(r).toMatchObject({ ok: true, settings: { localLlmOnly: true, activeProvider: 'embedded' } });
    expect(env.providerSettings.getLocalLlmOnly()).toBe(true);
    expect(handlers.getProviderSettings()).toMatchObject({ localLlmOnly: true, activeProvider: 'embedded' });
  });

  it('refuses a non-boolean localLlmOnly and saves nothing', () => {
    const { handlers, env } = setup({ localOnly: false });
    expect(handlers.setProviderSettings({ localLlmOnly: 'on', cpuOnly: true })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(env.providerSettings.getLocalLlmOnly()).toBe(false);
    expect(env.providerSettings.getCpuOnly()).toBe(false);
  });

  it.each([['openrouter'], ['direct'], ['cli:claude']])('while on, selecting %s is refused with local_only and nothing in the patch is saved', (id) => {
    const { handlers, env } = setup();
    const r = handlers.setProviderSettings({ activeProvider: id, cpuOnly: true, openRouter: { model: 'x/y' } });
    expect(r).toMatchObject({ ok: false, code: 'local_only' });
    expect(r.message).toMatch(/Local LLM only/);
    expect(env.providerSettings.getActiveProvider()).toBe('embedded');
    expect(env.providerSettings.getCpuOnly()).toBe(false);
    expect(env.providerSettings.getOpenRouterModel()).toBe('vendor/model-test');
  });

  it('while on, Ollama with a non-loopback endpoint is refused; a loopback one is fine', () => {
    const { handlers, env } = setup();
    expect(handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://10.0.0.5:11434' } })).toMatchObject({ ok: false, code: 'local_only' });
    expect(env.providerSettings.getActiveProvider()).toBe('embedded');
    expect(env.providerSettings.getOllamaEndpoint()).toBe('http://127.0.0.1:11434');
    expect(handlers.setProviderSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://localhost:11434' } }).ok).toBe(true);
    expect(handlers.setProviderSettings({ ollama: { endpoint: 'http://10.0.0.5:11434' } })).toMatchObject({ ok: false, code: 'local_only' });
  });

  it('turning it on and selecting a remote provider in one patch is refused', () => {
    const { handlers, env } = setup({ localOnly: false });
    expect(handlers.setProviderSettings({ localLlmOnly: true, activeProvider: 'openrouter' })).toMatchObject({ ok: false, code: 'local_only' });
    expect(env.providerSettings.getLocalLlmOnly()).toBe(false);
  });

  it('turning it off and selecting a remote provider in one patch works', () => {
    const { handlers, env } = setup();
    const r = handlers.setProviderSettings({ localLlmOnly: false, activeProvider: 'openrouter' });
    expect(r).toMatchObject({ ok: true, settings: { localLlmOnly: false, activeProvider: 'openrouter' } });
    expect(env.providerSettings.getActiveProvider()).toBe('openrouter');
  });

  it("main's privacy mode reports localLlmOnly, and turning it on notifies the change", () => {
    const notifyPrivacyMode = vi.fn();
    const { handlers } = setup({ localOnly: false, notifyPrivacyMode });
    handlers.setProviderSettings({ activeProvider: 'openrouter' });
    expect(handlers.privacyMode().localLlmOnly).toBeUndefined();
    notifyPrivacyMode.mockClear();
    handlers.setProviderSettings({ localLlmOnly: true });
    const mode = handlers.privacyMode();
    expect(mode).toMatchObject({ mode: 'local_embedded', remote: false, localLlmOnly: true });
    expect(notifyPrivacyMode).toHaveBeenCalledWith(expect.objectContaining({ mode: 'local_embedded', localLlmOnly: true }));
  });
});

describe('LLM callers refuse with Local LLM only on and a remote provider forced in (AC5)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [] });
    t.db.prepare(
      `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
       VALUES (?, 'lib', 1, 10, 0, 1, 1.0, 1, NULL)`,
    ).run(COMMIT_A);
    t.db.prepare(
      `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test)
       VALUES (?, 'lib/c.js', 'lib', 'javascript', 10, 1, 2, 2, 0)`,
    ).run(COMMIT_A);
  });
  afterEach(() => t.cleanup());

  it.each(FORCED)('Ask with %s forced: refused with local_only, no fetch, no CLI, no guard_log row', async (_name, forced) => {
    const { handlers, fetch, spawn, runAsk } = setup({ t, forced });
    const r = handlers.startAsk(null, { question: 'What does lib do?' });
    expect(r).toMatchObject({ ok: false, code: 'local_only' });
    expect(r.message).toMatch(/Local LLM only/);
    expect(await handlers.investigateSupport()).toMatchObject({ supported: false });
    expect(runAsk).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(guardLogRows(t.db)).toEqual([]);
  });

  it.each(FORCED)('module summaries with %s forced: refused with local_only, nothing sent or logged', async (_name, forced) => {
    const { handlers, fetch, spawn } = setup({ t, forced });
    const service = createModuleSummaryService({
      openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      resolveProvider: (opts) => handlers.resolveProvider(opts),
      currentRepo: () => ({ path: t.repoPath, repoId: 'r1', headSha: COMMIT_A }),
    });
    const regen = await service.regenerateModuleSummary('lib');
    expect(regen).toMatchObject({ ok: false, code: 'local_only' });
    const worker = await service.handleWorkerRequest(
      { kind: 'module_summary', commitSha: COMMIT_A, modulePath: 'lib' },
      { repoPath: t.repoPath, repoId: 'r1', headSha: COMMIT_A },
    );
    expect(worker).toMatchObject({ ok: false });
    expect(worker.error).toMatch(/Local LLM only/);
    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(guardLogRows(t.db)).toEqual([]);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM ai_module_summary').get().n).toBe(0);
  });

  it.each([['cli:claude'], ['cli:gemini']])('the code map run with %s forced: refused with local_only, no CLI spawned, no guard_log row', async (id) => {
    const { env, fetch } = setup({ t, forced: { activeProvider: id } });
    const stub = stubSpawn((child) => child.finish('{}'));
    const spawn = vi.fn(stub.spawn);
    const h = createCodemapHandlers({
      currentRepo: () => ({ repoId: 'r1', path: t.repoPath, headSha: COMMIT_A, name: 'repo' }),
      readDb: (fn) => fn(t.db),
      writeDb: (_repo, fn) => fn(t.db),
      detectClis: async () => [
        { id: 'cli:claude', displayName: 'Claude Code', installed: true },
        { id: 'cli:gemini', displayName: 'Gemini CLI', installed: true },
      ],
      providerSettings: env.providerSettings,
      guardSettings: { getGuardSettings: () => ({ keepFullSentText: false }) },
      gitState: async () => ({ headSha: COMMIT_A, dirty: false }),
      run: { spawn, findCli: installedAt('/usr/local/bin/cli'), platform: 'linux', processKill: () => {}, env: { PATH: '/usr/bin' } },
    });
    const r = await h.start({ provider: id });
    expect(r).toMatchObject({ ok: false, code: 'local_only' });
    expect(r.message).toMatch(/Local LLM only/);
    expect(await h.start()).toMatchObject({ ok: false, code: 'local_only' });
    expect(h.status()?.run ?? null).toBeNull();
    expect(spawn).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(guardLogRows(t.db)).toEqual([]);
  });
});
