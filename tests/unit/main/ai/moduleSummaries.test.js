// AIEXP-002 (FR-079, FR-081): the main-process module summary service. Each
// worker request goes through the active provider — for a remote provider the
// guarded send path with request_kind 'summary' — and writes ai_module_summary
// (commit_sha, module_path, provider, model, created_at, summary_md,
// guard_log_id). Existing summaries for the commit and module are reused;
// regenerateModuleSummary(modulePath) replaces the row. The service also
// counts the modules to be summarised, with an estimate, for the UI.
// Providers are stubbed (a stub local provider, and the real guarded send
// path over a stubbed fetch).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { createModuleSummaryService, readModuleFacts, MODULE_SUMMARY_REQUEST_KIND } from '../../../../src/main/ai/moduleSummaries.js';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { remoteSetup, guardLogRows, SECRET_KEY } from './guard/guardedSendHarness.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A, COMMIT_B } from '../queries/seedInsightDb.js';

function seedModules(db, commitSha, modules) {
  const insModule = db.prepare(
    `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
     VALUES (?, ?, ?, ?, 0, 1, 1.0, 1, NULL)`,
  );
  const insFile = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test)
     VALUES (?, ?, ?, 'javascript', ?, 1, 2, 2, 0)`,
  );
  for (const m of modules) {
    insModule.run(commitSha, m.path, m.files.length, m.files.length * 10);
    for (const f of m.files) insFile.run(commitSha, f, m.path, 10);
  }
}

function stubLocal(text = 'A local summary.') {
  const generate = vi.fn(() => {
    const result = Promise.resolve({ text, provider: 'ollama', model: 'llama-stub', cancelled: false });
    return { result, async *[Symbol.asyncIterator]() { yield text; } };
  });
  return { generate, describe: () => ({ provider: 'ollama', model: 'llama-stub', badge: 'Local · Ollama' }) };
}

const MODULES = [
  { path: 'src', files: ['src/a.js', 'src/b.js'] },
  { path: 'lib', files: ['lib/c.js'] },
];

describe('module summary service', () => {
  let t;
  let provider;
  let service;
  let clock;

  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [] });
    seedModules(t.db, COMMIT_A, MODULES);
    provider = stubLocal();
    clock = 1_800_000_000;
    service = createModuleSummaryService({
      openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      resolveProvider: () => ({ ok: true, provider }),
      currentRepo: () => ({ path: t.repoPath, repoId: 'r1', headSha: COMMIT_A }),
      now: () => clock++,
    });
  });
  afterEach(() => t.cleanup());

  const rows = () => t.db.prepare('SELECT * FROM ai_module_summary ORDER BY id').all();
  const run = { repoPath: 'ignored-uses-openDb', repoId: 'r1', headSha: COMMIT_A };
  const request = (modulePath, extra = {}) => ({ kind: 'module_summary', requestId: 'q1', runId: 1, repoId: 'r1', commitSha: COMMIT_A, modulePath, ...extra });

  it('handles a worker request and writes ai_module_summary with every column', async () => {
    const res = await service.handleWorkerRequest(request('src'), run);
    expect(res).toMatchObject({ ok: true, reused: false, provider: 'ollama', model: 'llama-stub', guardLogId: null });
    expect(provider.generate).toHaveBeenCalledTimes(1);
    const prompt = JSON.stringify(provider.generate.mock.calls[0][0].messages);
    expect(prompt).toContain('src');
    expect(prompt).toContain('src/a.js');
    expect(rows()).toEqual([
      {
        id: expect.any(Number),
        commit_sha: COMMIT_A,
        module_path: 'src',
        provider: 'ollama',
        model: 'llama-stub',
        created_at: 1_800_000_000,
        summary_md: 'A local summary.',
        guard_log_id: null,
      },
    ]);
  });

  it('reuses an existing summary for the same commit and module', async () => {
    await service.handleWorkerRequest(request('src'), run);
    const again = await service.handleWorkerRequest(request('src'), run);
    expect(again).toMatchObject({ ok: true, reused: true });
    expect(provider.generate).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(1);
  });

  it('does not reuse a summary of another commit', async () => {
    seedCommit(t.db, { commitSha: COMMIT_B, files: [] });
    seedModules(t.db, COMMIT_B, MODULES);
    await service.handleWorkerRequest(request('src'), run);
    const res = await service.handleWorkerRequest(request('src', { commitSha: COMMIT_B }), { ...run, headSha: COMMIT_B });
    expect(res.reused).toBe(false);
    expect(rows().map((r) => r.commit_sha)).toEqual([COMMIT_A, COMMIT_B]);
  });

  it('regenerateModuleSummary(modulePath) replaces the row for the current commit', async () => {
    await service.handleWorkerRequest(request('src'), run);
    const before = rows();
    provider = stubLocal('A newer summary.');
    const res = await service.regenerateModuleSummary('src');
    expect(res).toMatchObject({ ok: true, reused: false });
    const after = rows();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ module_path: 'src', summary_md: 'A newer summary.' });
    expect(after[0].created_at).toBeGreaterThan(before[0].created_at);
  });

  it('regenerateModuleSummary refuses a module that is not in the commit and needs an open repo', async () => {
    expect(await service.regenerateModuleSummary('nope')).toMatchObject({ ok: false, code: 'unknown_module' });
    expect(await service.regenerateModuleSummary('')).toMatchObject({ ok: false, code: 'bad_request' });
    const noRepo = createModuleSummaryService({ openDb: () => t.db, resolveProvider: () => ({ ok: true, provider }), currentRepo: () => null });
    expect(await noRepo.regenerateModuleSummary('src')).toMatchObject({ ok: false, code: 'no_repo' });
  });

  it('a provider failure answers ok:false with the message and writes nothing', async () => {
    provider = {
      describe: () => ({ provider: 'ollama', model: 'x' }),
      generate: () => {
        const result = Promise.reject(new Error('model offline'));
        result.catch(() => {});
        return { result, async *[Symbol.asyncIterator]() { await result; } };
      },
    };
    const res = await service.handleWorkerRequest(request('src'), run);
    expect(res).toMatchObject({ ok: false });
    expect(res.error).toMatch(/model offline/);
    expect(rows()).toEqual([]);
  });

  it('no usable provider answers ok:false with the reason', async () => {
    const s = createModuleSummaryService({
      openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      resolveProvider: () => ({ ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.' }),
      currentRepo: () => null,
    });
    expect(await s.handleWorkerRequest(request('src'), run)).toEqual({ ok: false, error: 'The model is not downloaded yet.' });
  });

  it('refuses a malformed request or one for another commit than the run', async () => {
    expect((await service.handleWorkerRequest({ ...request('src'), kind: 'other' }, run)).ok).toBe(false);
    expect((await service.handleWorkerRequest(request(''), run)).ok).toBe(false);
    expect((await service.handleWorkerRequest(request('src', { commitSha: COMMIT_B }), run)).ok).toBe(false);
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('exposes the number of modules to be summarised, with an estimate, before the first enabled run', async () => {
    const before = service.countModulesToSummarise();
    expect(before).toMatchObject({ commitSha: COMMIT_A, modules: 2, cached: 0, toSummarise: 2 });
    expect(before.estimatedPromptTokens).toBeGreaterThan(0);
    expect(before.estimatedOutputTokens).toBeGreaterThan(0);
    expect(provider.generate).not.toHaveBeenCalled();

    await service.handleWorkerRequest(request('src'), run);
    expect(service.countModulesToSummarise()).toMatchObject({ modules: 2, cached: 1, toSummarise: 1 });
    expect(service.countModulesToSummarise().estimatedPromptTokens).toBeLessThan(before.estimatedPromptTokens);
  });

  it('counts nothing when no repo is open or nothing is analysed', () => {
    const noRepo = createModuleSummaryService({ openDb: () => t.db, resolveProvider: () => ({ ok: true, provider }), currentRepo: () => null });
    expect(noRepo.countModulesToSummarise()).toMatchObject({ modules: 0, toSummarise: 0 });
  });
});

describe('module summaries through a remote provider (guarded, request_kind summary)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [] });
    seedModules(t.db, COMMIT_A, MODULES);
  });
  afterEach(() => t.cleanup());

  function remoteService() {
    const env = remoteSetup({ provider: 'openrouter', reply: 'Remote summary.' });
    const guardedSend = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch });
    const handlers = createAiHandlers({
      modelStore: { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'm', getState: () => 'ready' },
      modelsDir: 'C:\\models',
      providerSettings: env.providerSettings,
      providers: { embedded: stubLocal(), ollama: stubLocal() },
      guardedSend,
      keyStore: env.keyStore,
      totalMemBytes: 8 * 1024 ** 3,
      currentRepo: () => null,
      openAskDb: () => null,
      readHistory: () => [],
    });
    const service = createModuleSummaryService({
      openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      resolveProvider: (opts) => handlers.resolveProvider(opts),
      currentRepo: () => ({ path: t.repoPath, repoId: 'r1', headSha: COMMIT_A }),
    });
    return { env, service };
  }

  it('sends through the guarded path, logs request_kind summary and links the guard_log row', async () => {
    expect(MODULE_SUMMARY_REQUEST_KIND).toBe('summary');
    const { env, service } = remoteService();
    const res = await service.handleWorkerRequest(
      { kind: 'module_summary', requestId: 'q', runId: 1, repoId: 'r1', commitSha: COMMIT_A, modulePath: 'lib' },
      { repoPath: t.repoPath, repoId: 'r1', headSha: COMMIT_A },
    );
    expect(res).toMatchObject({ ok: true, reused: false, provider: 'openrouter', model: 'vendor/model-test' });
    expect(env.requests).toHaveLength(1);
    const logs = guardLogRows(t.db);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ request_kind: 'summary', provider: 'openrouter' });
    const row = t.db.prepare('SELECT * FROM ai_module_summary').get();
    expect(row).toMatchObject({ module_path: 'lib', provider: 'openrouter', model: 'vendor/model-test', summary_md: 'Remote summary.', guard_log_id: logs[0].id });
    expect(JSON.stringify(res)).not.toContain(SECRET_KEY);
  });
});

describe('readModuleFacts', () => {
  it('lists every function symbol of a file, nested ones included, not metric_file.function_count (SCORE-001)', () => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'x\n' }] });
      const blobSha = fakeBlobSha(`${COMMIT_A}:src/a.js`);
      const outer = seedSymbol(t.db, { blobSha, kind: 'function', name: 'outer', fn: {} });
      seedSymbol(t.db, { blobSha, kind: 'function', name: 'inner', parentId: outer, fn: {} });
      seedModules(t.db, COMMIT_A, [{ path: 'src', files: ['src/a.js'] }]); // metric_file.function_count = 1
      const facts = readModuleFacts(t.db, COMMIT_A, 'src');
      expect(facts.files.map((f) => [f.path, f.function_count])).toEqual([['src/a.js', 2]]);
    } finally {
      t.cleanup();
    }
  });
});
