// AIEXP-003 (epic 12): the IPC handlers between the AIEXP-001 explanation
// service / AIEXP-002 module summary service and the renderer. The services
// are stubbed; cache reads go to a real temp insight.db. Every result carries
// the text, provider, model, commit, date and guard_log id, and nothing else
// (no keys, no prompts); generation errors come back as { ok: false, code,
// message } instead of a thrown IPC error.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createExplanationHandlers, EXPLANATION_KINDS } from '../../../../src/main/ai/explanationIpc.js';
import { ExplanationError } from '../../../../src/main/ai/explanations.js';
import { ProviderError } from '../../../../src/main/ai/providers/provider.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

const SHA = '1234567890abcdef1234567890abcdef12345678';

const EXPLANATION_KEYS = ['kind', 'target', 'bodyMd', 'provider', 'model', 'commitSha', 'createdAt', 'guardLogId', 'cached'];
const SUMMARY_KEYS = ['modulePath', 'summaryMd', 'provider', 'model', 'commitSha', 'createdAt', 'guardLogId'];

/** A stubbed explanation service row, as createExplanationService returns it (plus fields the renderer must not see). */
const serviceRow = (over = {}) => ({
  id: 9,
  commitSha: COMMIT_A,
  targetKind: 'hotspot',
  targetRef: 'src/a.js',
  provider: 'openrouter',
  model: 'some/model',
  createdAt: 1_800_000_000,
  bodyMd: 'Because it churns.\n\n💡 Suggestion: split it.',
  guardLogId: 4,
  cached: false,
  prompt: 'SECRET PROMPT',
  apiKey: 'sk-should-not-leak',
  ...over,
});

describe('explanation IPC handlers (AIEXP-003)', () => {
  let t;
  let repo;
  let service;
  let createService;
  let resolveProvider;
  let settingsStore;
  let moduleSummaries;
  let confirmSend;

  const make = (over = {}) =>
    createExplanationHandlers({
      currentRepo: () => repo,
      openDb: () => t.db,
      resolveProvider,
      confirmSend,
      createService,
      settings: settingsStore,
      moduleSummaries,
      ...over,
    });

  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'src/a.js', content: 'export const a = 1;\n' },
        { path: 'src/b.js', content: 'export const b = 2;\n' },
      ],
    });
    // Keep the temp db open across handler calls (handlers close what openDb gives them).
    const realClose = t.db.close.bind(t.db);
    t.db.close = vi.fn();
    t.realClose = realClose;
    repo = { repoId: 'r1', path: t.repoPath, headSha: COMMIT_A };
    service = {
      explainHotspot: vi.fn(async () => serviceRow()),
      explainCommit: vi.fn(async () => serviceRow({ targetKind: 'commit', targetRef: SHA })),
      summariseActivity: vi.fn(async () => serviceRow({ targetKind: 'activity', targetRef: '14d', files: ['src/a.js'] })),
    };
    createService = vi.fn(() => service);
    resolveProvider = vi.fn(() => ({ ok: true, provider: { describe: () => ({ provider: 'embedded', model: 'm' }) } }));
    confirmSend = vi.fn(async () => 'send_anyway');
    let stored = false;
    settingsStore = {
      getModuleSummaries: vi.fn(() => stored),
      setModuleSummaries: vi.fn((v) => {
        if (typeof v !== 'boolean') throw new TypeError('module summaries must be true or false');
        stored = v;
        return v;
      }),
    };
    moduleSummaries = {
      regenerateModuleSummary: vi.fn(async (modulePath) => {
        t.db
          .prepare(
            `INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md, guard_log_id)
             VALUES (?, ?, 'embedded', 'qwen', 1800000100, 'Fresh summary.', NULL)`,
          )
          .run(COMMIT_A, modulePath);
        return { ok: true, reused: false, id: 1, provider: 'embedded', model: 'qwen', guardLogId: null };
      }),
      countModulesToSummarise: vi.fn(() => ({
        commitSha: COMMIT_A,
        modules: 3,
        cached: 1,
        toSummarise: 2,
        estimatedPromptTokens: 400,
        estimatedOutputTokens: 600,
      })),
    };
  });

  afterEach(() => {
    t.db.close = t.realClose;
    t.cleanup();
  });

  it('exposes the explanation kinds (egress since EGRS-007)', () => {
    expect(EXPLANATION_KINDS).toEqual(['hotspot', 'commit', 'activity', 'egress']);
  });

  // --- get cached explanation ----------------------------------------------------

  describe('getExplanation', () => {
    const insert = (kind, ref, body = 'Cached body', guardLogId = null) =>
      t.db
        .prepare(
          `INSERT INTO ai_explanation (commit_sha, target_kind, target_ref, provider, model, created_at, body_md, guard_log_id)
           VALUES (?, ?, ?, 'ollama', 'llama3', 1800000000, ?, ?)`,
        )
        .run(COMMIT_A, kind, ref, body, guardLogId);

    it('returns the cached row for the open commit without an AI request, with only the renderer fields', async () => {
      insert('hotspot', 'src/a.js');
      const h = make();
      const r = await h.getExplanation({ kind: 'hotspot', target: ' src/a.js ' });
      expect(r).toEqual({
        ok: true,
        explanation: {
          kind: 'hotspot',
          target: 'src/a.js',
          bodyMd: 'Cached body',
          provider: 'ollama',
          model: 'llama3',
          commitSha: COMMIT_A,
          createdAt: 1_800_000_000,
          guardLogId: null,
          cached: true,
        },
      });
      expect(resolveProvider).not.toHaveBeenCalled();
      expect(createService).not.toHaveBeenCalled();
    });

    it('normalises commit shas and activity windows like the service does', async () => {
      insert('commit', SHA);
      insert('activity', '14d', 'Work on `src/b.js` and `src/a.js`.');
      const h = make();
      expect((await h.getExplanation({ kind: 'commit', target: SHA.toUpperCase() })).explanation.target).toBe(SHA);
      const activity = await h.getExplanation({ kind: 'activity' });
      expect(activity.explanation).toMatchObject({ kind: 'activity', target: '14d', files: ['src/b.js', 'src/a.js'] });
    });

    it('returns explanation: null when nothing is cached', async () => {
      await expect(make().getExplanation({ kind: 'hotspot', target: 'src/a.js' })).resolves.toEqual({ ok: true, explanation: null });
    });

    it('fails with a structured error for a bad request, no repo or no database', async () => {
      const h = make();
      await expect(h.getExplanation({ kind: 'risk', target: '1' })).resolves.toMatchObject({ ok: false, code: 'bad_request' });
      await expect(h.getExplanation({ kind: 'commit', target: 'not-a-sha' })).resolves.toMatchObject({ ok: false, code: 'bad_request' });
      await expect(h.getExplanation({ kind: 'activity', target: '999d' })).resolves.toMatchObject({ ok: false, code: 'bad_request' });
      await expect(h.getExplanation(null)).resolves.toMatchObject({ ok: false, code: 'bad_request' });
      repo = null;
      await expect(h.getExplanation({ kind: 'hotspot', target: 'src/a.js' })).resolves.toMatchObject({ ok: false, code: 'no_repo' });
      repo = { repoId: 'r1', path: t.repoPath, headSha: COMMIT_A };
      const noDb = make({ openDb: () => { throw new Error(`no insight.db at ${t.repoPath}`); } });
      const r = await noDb.getExplanation({ kind: 'hotspot', target: 'src/a.js' });
      expect(r).toMatchObject({ ok: false, code: 'no_database' });
      expect(r.message).not.toContain(t.repoPath);
    });
  });

  // --- generate / regenerate -------------------------------------------------------

  describe('generateExplanation', () => {
    it('routes each kind to its service call with regenerate and returns only the renderer fields', async () => {
      const h = make();
      const hot = await h.generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' });
      expect(service.explainHotspot).toHaveBeenCalledWith('src/a.js', { regenerate: false });
      expect(hot.ok).toBe(true);
      expect(Object.keys(hot.explanation).sort()).toEqual([...EXPLANATION_KEYS].sort());
      expect(hot.explanation).toMatchObject({
        bodyMd: expect.stringContaining('💡'),
        provider: 'openrouter',
        model: 'some/model',
        commitSha: COMMIT_A,
        createdAt: 1_800_000_000,
        guardLogId: 4,
      });
      expect(JSON.stringify(hot)).not.toMatch(/SECRET PROMPT|sk-should-not-leak/);

      await h.generateExplanation(null, { kind: 'commit', target: SHA, regenerate: true });
      expect(service.explainCommit).toHaveBeenCalledWith(SHA, { regenerate: true });

      const act = await h.generateExplanation(null, { kind: 'activity', target: '7d' });
      expect(service.summariseActivity).toHaveBeenCalledWith('7d', { regenerate: false });
      expect(act.explanation.files).toEqual(['src/a.js']);
    });

    it('builds the service for the open commit with a provider from resolveProvider, bound to the db, kind and window', async () => {
      const sender = { id: 3, send: vi.fn() };
      createService = vi.fn(({ getProvider }) => ({
        ...service,
        explainHotspot: vi.fn(async () => {
          const p = getProvider('explain');
          expect(p).toBeTruthy();
          return serviceRow();
        }),
      }));
      const h = make();
      await h.generateExplanation(sender, { kind: 'hotspot', target: 'src/a.js' });
      expect(createService).toHaveBeenCalledWith(expect.objectContaining({ db: t.db, commitSha: COMMIT_A }));
      expect(resolveProvider).toHaveBeenCalledWith(expect.objectContaining({ db: t.db, requestKind: 'explain', confirm: expect.any(Function) }));
      // The guard's confirmation goes to the window that asked.
      const { confirm } = resolveProvider.mock.calls[0][0];
      await confirm({ provider: 'openrouter' });
      expect(confirmSend).toHaveBeenCalledWith({ provider: 'openrouter' }, expect.objectContaining({ sender }));
      expect(t.db.close).toHaveBeenCalled();
    });

    it('returns the provider failure (e.g. model not downloaded) as a structured error', async () => {
      resolveProvider = vi.fn(() => ({ ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.' }));
      createService = vi.fn(({ getProvider }) => ({
        ...service,
        explainHotspot: vi.fn(async () => {
          if (!getProvider('explain')) throw new ExplanationError('No AI provider is available.', 'provider_unavailable');
          return serviceRow();
        }),
      }));
      const r = await make().generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' });
      expect(r).toEqual({ ok: false, code: 'model_not_downloaded', message: 'The model is not downloaded yet.', guardLogId: null });
    });

    it('returns a guard block as { ok: false, code: guard_blocked } with its guard_log id, not a throw', async () => {
      service.explainHotspot = vi.fn(async () => {
        throw new ProviderError('Blocked: a secret was found.', { code: 'guard_blocked', guardLogId: 12 });
      });
      const r = await make().generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' });
      expect(r).toEqual({ ok: false, code: 'guard_blocked', message: 'Blocked: a secret was found.', guardLogId: 12 });
    });

    it('returns a cancelled generation as { ok: false, code: cancelled }', async () => {
      service.explainCommit = vi.fn(async () => ({ cancelled: true, commitSha: COMMIT_A, targetKind: 'commit', targetRef: SHA, guardLogId: 5 }));
      const r = await make().generateExplanation(null, { kind: 'commit', target: SHA });
      expect(r).toMatchObject({ ok: false, code: 'cancelled', guardLogId: 5 });
      expect(typeof r.message).toBe('string');
    });

    it('returns a provider failure as { ok: false, code: provider_failed } with the repo path redacted', async () => {
      service.summariseActivity = vi.fn(async () => {
        throw new ProviderError(`Connection refused reading ${t.repoPath}`, { code: 'not_reachable' });
      });
      const r = await make().generateExplanation(null, { kind: 'activity' });
      expect(r).toMatchObject({ ok: false, code: 'provider_failed', providerCode: 'not_reachable', guardLogId: null });
      expect(r.message).not.toContain(t.repoPath);
      service.summariseActivity = vi.fn(async () => {
        throw new Error('boom');
      });
      await expect(make().generateExplanation(null, { kind: 'activity' })).resolves.toMatchObject({ ok: false, code: 'provider_failed' });
    });

    it('passes the service codes for unknown targets and bad requests through', async () => {
      service.explainHotspot = vi.fn(async () => {
        throw new ExplanationError('src/z.js is not a hotspot of the analysed commit.', 'not_found');
      });
      await expect(make().generateExplanation(null, { kind: 'hotspot', target: 'src/z.js' })).resolves.toMatchObject({ ok: false, code: 'not_found' });
      await expect(make().generateExplanation(null, { kind: 'nope', target: 'x' })).resolves.toMatchObject({ ok: false, code: 'bad_request' });
      repo = null;
      await expect(make().generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' })).resolves.toMatchObject({ ok: false, code: 'no_repo' });
    });

    it('refuses a second request for the same target while one is running', async () => {
      let release;
      service.explainHotspot = vi.fn(() => new Promise((resolve) => (release = () => resolve(serviceRow()))));
      const h = make();
      const first = h.generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' });
      await Promise.resolve();
      await expect(h.generateExplanation(null, { kind: 'hotspot', target: 'src/a.js' })).resolves.toMatchObject({ ok: false, code: 'busy' });
      await vi.waitFor(() => expect(release).toBeTypeOf('function'));
      release();
      await expect(first).resolves.toMatchObject({ ok: true });
    });
  });

  // --- module summaries ---------------------------------------------------------------

  describe('module summaries', () => {
    it('getModuleSummary returns the stored summary for the open commit with only the renderer fields', async () => {
      t.db
        .prepare(
          `INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md, guard_log_id)
           VALUES (?, 'src', 'ollama', 'llama3', 1800000000, 'Holds the sources.', NULL)`,
        )
        .run(COMMIT_A);
      const h = make();
      const r = await h.getModuleSummary('src');
      expect(r).toEqual({
        ok: true,
        summary: {
          modulePath: 'src',
          summaryMd: 'Holds the sources.',
          provider: 'ollama',
          model: 'llama3',
          commitSha: COMMIT_A,
          createdAt: 1_800_000_000,
          guardLogId: null,
        },
      });
      await expect(h.getModuleSummary('lib')).resolves.toEqual({ ok: true, summary: null });
      await expect(h.getModuleSummary('')).resolves.toMatchObject({ ok: false, code: 'bad_request' });
    });

    it('regenerateModuleSummary replaces through the service and returns the new row', async () => {
      const r = await make().regenerateModuleSummary('src');
      expect(moduleSummaries.regenerateModuleSummary).toHaveBeenCalledWith('src');
      expect(r.ok).toBe(true);
      expect(Object.keys(r.summary).sort()).toEqual([...SUMMARY_KEYS].sort());
      expect(r.summary).toMatchObject({ modulePath: 'src', summaryMd: 'Fresh summary.', provider: 'embedded', model: 'qwen', commitSha: COMMIT_A });
    });

    it('regenerateModuleSummary returns service failures as structured errors, never throws', async () => {
      moduleSummaries.regenerateModuleSummary = vi.fn(async () => ({ ok: false, code: 'guard_blocked', message: 'Blocked.', error: 'Blocked.' }));
      await expect(make().regenerateModuleSummary('src')).resolves.toEqual({ ok: false, code: 'guard_blocked', message: 'Blocked.', guardLogId: null });
      moduleSummaries.regenerateModuleSummary = vi.fn(async () => {
        throw new Error('exploded');
      });
      await expect(make().regenerateModuleSummary('src')).resolves.toMatchObject({ ok: false, code: 'provider_failed' });
      moduleSummaries.regenerateModuleSummary = vi.fn(async () => ({ ok: false, code: 'summary_failed', message: 'Empty.' }));
      await expect(make().regenerateModuleSummary('src')).resolves.toMatchObject({ ok: false, code: 'provider_failed', message: 'Empty.' });
    });

    it('moduleSummaryEstimate returns the module count and token estimate', async () => {
      await expect(make().moduleSummaryEstimate()).resolves.toEqual({
        commitSha: COMMIT_A,
        modules: 3,
        cached: 1,
        toSummarise: 2,
        estimatedPromptTokens: 400,
        estimatedOutputTokens: 600,
      });
      moduleSummaries.countModulesToSummarise = vi.fn(() => {
        throw new Error('x');
      });
      await expect(make().moduleSummaryEstimate()).resolves.toMatchObject({ modules: 0, toSummarise: 0 });
    });
  });

  // --- the "Module summaries (LLM)" setting ---------------------------------------------

  describe('Module summaries (LLM) setting', () => {
    it('gets and sets the switch; a non-boolean is a structured bad_request and keeps the stored value', () => {
      const h = make();
      expect(h.getModuleSummariesSetting()).toBe(false);
      expect(h.setModuleSummariesSetting(true)).toBe(true);
      expect(h.getModuleSummariesSetting()).toBe(true);
      expect(h.setModuleSummariesSetting('yes')).toMatchObject({ ok: false, code: 'bad_request' });
      expect(h.getModuleSummariesSetting()).toBe(true);
    });
  });

  it('requires its dependencies', () => {
    expect(() => createExplanationHandlers({})).toThrow(TypeError);
  });
});

describe('aiHandlers.resolveProvider with a confirm callback (AIEXP-003)', () => {
  it('passes confirm to the guarded wrapper only when one is given', async () => {
    const { createAiHandlers } = await import('../../../../src/main/ai/aiIpc.js');
    const wrapper = { describe: () => ({ provider: 'openrouter', model: 'm', remote: true }) };
    const guardedSend = { isRemoteActive: () => true, providerFor: vi.fn(() => wrapper) };
    const handlers = createAiHandlers({
      modelStore: { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'x', getState: () => 'ready' },
      modelsDir: 'C:\models',
      providerSettings: { getActiveProvider: () => 'openrouter' },
      providers: { embedded: {}, ollama: {} },
      guardedSend,
      currentRepo: () => null,
      openAskDb: () => null,
      readHistory: () => [],
    });
    const db = {};
    const confirm = vi.fn();
    expect(handlers.resolveProvider({ db, requestKind: 'explain', confirm })).toEqual({ ok: true, provider: wrapper });
    expect(guardedSend.providerFor).toHaveBeenLastCalledWith({ db, requestKind: 'explain', confirm });
    handlers.resolveProvider({ db, requestKind: 'summary' });
    expect(guardedSend.providerFor).toHaveBeenLastCalledWith({ db, requestKind: 'summary' });
  });
});
