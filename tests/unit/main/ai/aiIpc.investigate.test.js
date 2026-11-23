// TOOLS-008 (epic 36 FR-202, FR-203): Ask's Investigate mode behind the Ask
// IPC handlers. ASK_START with investigate: true runs the Investigate graph
// (not the Ask graph) with the scoped registry and the tools' connection
// context main gives; its step events stream to the window; the done result's
// steps carry their stored result rows (for the Steps list's result table).
// ASK_INVESTIGATE_SUPPORT says whether the active provider and model take
// tools, with the provider's reason when not. Stored investigate answers come
// back from history with their steps. Every service is a stub except the
// answer store test at the end, which uses a real insight.db.
import { describe, it, expect, vi } from 'vitest';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { insertAnswer, listAnswers, getAnswer } from '../../../../src/main/ai/answerStore.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

const MODELS_DIR = 'C:\\Users\\me\\AppData\\Roaming\\insight\\models';
const REPO = { repoId: 'repo-1', path: 'C:\\code\\secret-repo', headSha: 'a'.repeat(40) };
const CHAT = { id: 'big', name: 'Big', default: true, filename: 'big.gguf', url: 'https://x/big.gguf', sizeBytes: 200, sha256: 'c'.repeat(64), licence: 'Qwen', minRamMb: 1, contextLength: 32768 };

function fakeSender(id = 1) {
  const sender = { id, sent: [], send: vi.fn((channel, payload) => sender.sent.push([channel, payload])), isDestroyed: () => false, once: vi.fn() };
  return sender;
}

const STEP_1 = { seq: 1, tool: 'list_chokepoints', args: { limit: 20 }, status: 'ok', rows: 2, truncated: false, guardDecision: null, guardLogId: null, durationMs: 4, label: 'Step 1 · list_chokepoints · 2 rows' };
const ROWS = [{ path: 'src/a.js', chokepointCount: 3 }, { path: 'src/b.js', chokepointCount: 1 }];

function setup({ active = 'embedded', embeddedTools = { supported: true, reason: null }, ollamaTools = { supported: true, reason: null }, guardedSend = null, investigateTools, ollamaModel = 'qwen3', ...overrides } = {}) {
  const modelStore = {
    registry: { models: [CHAT] },
    listModels: () => [{ ...CHAT, state: 'ready', active: true }],
    getActiveModelId: () => 'big',
    setActiveModelId: vi.fn(),
    getState: () => 'ready',
    download: vi.fn(),
    cancel: vi.fn(),
    delete: vi.fn(),
  };
  const providerSettings = {
    getActiveProvider: () => active,
    getOllamaConfig: () => ({ endpoint: 'http://127.0.0.1:11434', model: ollamaModel }),
    getOllamaModel: () => ollamaModel,
    getCpuOnly: () => false,
  };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'big', badge: 'Local · Embedded' }), generate: vi.fn(), status: vi.fn(), supportsTools: vi.fn(async () => embeddedTools) };
  const ollama = { describe: () => ({ provider: 'ollama', model: 'qwen3', badge: 'Local · Ollama' }), generate: vi.fn(), test: vi.fn(), supportsTools: vi.fn(async () => ollamaTools) };
  const runAsk = vi.fn(async (opts) => ({ status: 'done', answerId: 1, question: opts.question, citations: [], snippets: [] }));
  const runInvestigate = vi.fn(async (opts) => {
    opts.onEvent?.({ type: 'node', node: 'generate', step: 'generating', turn: 1 });
    opts.onEvent?.({ type: 'step', step: STEP_1 });
    const result = { status: 'done', mode: 'investigate', answerId: 42, question: opts.question, answer: 'A [step:1]', citations: [], stepCitations: [{ ordinal: 1, seq: 1, raw: '[step:1]', paths: [], isValid: true, reason: null }], claims: [], unverified: false, steps: [STEP_1], bound: null, provider: 'embedded', model: 'big' };
    opts.onEvent?.({ type: 'done', result });
    return result;
  });
  const tools = { listTools: vi.fn(() => []), callTool: vi.fn() };
  const toolsCtx = { repoPath: REPO.path, userDataPath: 'C:\\ud' };
  const readToolCalls = vi.fn(() => [{ seq: 1, tool: 'list_chokepoints', args: { limit: 20 }, status: 'ok', rows: 2, truncated: false, result: { rows: ROWS, total: 2, truncated: false }, guardDecision: null, guardLogId: null, durationMs: 4, createdAt: 1 }]);
  const db = { close: vi.fn(), open: true, prepare: vi.fn() };
  const deps = {
    modelStore,
    modelsDir: MODELS_DIR,
    providerSettings,
    providers: { embedded, ollama },
    totalMemBytes: 16 * 1024 ** 3,
    currentRepo: () => REPO,
    openAskDb: vi.fn(() => db),
    readHistory: vi.fn(() => []),
    runAsk,
    runInvestigate,
    investigateTools: investigateTools === undefined ? vi.fn(() => ({ tools, toolsCtx })) : investigateTools,
    readToolCalls,
    tokenBudget: () => 3000,
    defer: (fn) => fn(),
    guardedSend,
    ...overrides,
  };
  return { handlers: createAiHandlers(deps), deps, runAsk, runInvestigate, tools, toolsCtx, readToolCalls, db, embedded, ollama };
}

const flush = () => new Promise((r) => setImmediate(r));
const events = (sender) => sender.sent.filter(([ch]) => ch === IPC.ASK_EVENT).map(([, p]) => p);

describe('ASK_START with investigate (TOOLS-008, FR-202)', () => {
  it('runs the Investigate graph with the scoped tools and the tools context, not the Ask graph', async () => {
    const t = setup();
    const sender = fakeSender();
    const res = t.handlers.startAsk(sender, { question: 'which files are chokepoints with no tests that changed this month?', investigate: true });
    expect(res).toMatchObject({ ok: true, mode: 'investigate' });
    await flush();
    expect(t.runAsk).not.toHaveBeenCalled();
    expect(t.runInvestigate).toHaveBeenCalledTimes(1);
    const opts = t.runInvestigate.mock.calls[0][0];
    expect(opts).toMatchObject({ db: t.db, provider: t.embedded, commitSha: REPO.headSha, tools: t.tools, toolsCtx: t.toolsCtx });
    expect(opts.question).toBe('which files are chokepoints with no tests that changed this month?');
    expect(opts.signal).toBeInstanceOf(AbortSignal);
    expect(t.deps.investigateTools).toHaveBeenCalledWith(REPO);
  });

  it('streams the step events and finishes with the steps carrying their stored result rows', async () => {
    const t = setup();
    const sender = fakeSender();
    const { requestId } = t.handlers.startAsk(sender, { question: 'q', investigate: true });
    await flush();
    const evs = events(sender);
    expect(evs.every((e) => e.requestId === requestId)).toBe(true);
    expect(evs.find((e) => e.type === 'step').step.label).toBe('Step 1 · list_chokepoints · 2 rows');
    const done = evs.filter((e) => e.type === 'done');
    expect(done).toHaveLength(1);
    expect(done[0].result.mode).toBe('investigate');
    expect(done[0].result.steps[0]).toMatchObject({ seq: 1, tool: 'list_chokepoints', rows: 2, label: 'Step 1 · list_chokepoints · 2 rows', result: { rows: ROWS } });
    expect(t.readToolCalls).toHaveBeenCalledWith(t.db, 42);
    expect(t.db.close).toHaveBeenCalled();
  });

  it('leaves plain Ask unchanged when investigate is off or missing', async () => {
    const t = setup();
    const sender = fakeSender();
    expect(t.handlers.startAsk(sender, { question: 'q', investigate: false }).ok).toBe(true);
    await flush();
    expect(t.runAsk).toHaveBeenCalledTimes(1);
    expect(t.runInvestigate).not.toHaveBeenCalled();
  });

  it('refuses a non-boolean investigate, and Investigate without the tools', () => {
    const t = setup();
    expect(t.handlers.startAsk(fakeSender(), { question: 'q', investigate: 'yes' })).toMatchObject({ ok: false, code: 'bad_request' });
    const none = setup({ investigateTools: null });
    expect(none.handlers.startAsk(fakeSender(), { question: 'q', investigate: true })).toMatchObject({ ok: false, code: 'investigate_unavailable' });
  });

  it('gives a remote provider only as the guarded wrapper (its tool results pass the guard node)', async () => {
    const guarded = { describe: () => ({ provider: 'openrouter', model: 'x', remote: true, guarded: true }), generate: vi.fn(), guardText: vi.fn(), supportsTools: vi.fn() };
    const guardedSend = { isRemoteActive: () => true, providerFor: vi.fn(() => guarded), describe: () => guarded.describe(), supportsTools: vi.fn(async () => ({ supported: true, reason: null })) };
    const t = setup({ active: 'openrouter', guardedSend });
    t.handlers.startAsk(fakeSender(), { question: 'q', investigate: true });
    await flush();
    expect(guardedSend.providerFor).toHaveBeenCalledWith(expect.objectContaining({ db: t.db }));
    expect(t.runInvestigate.mock.calls[0][0].provider).toBe(guarded);
  });
});

describe('ASK_INVESTIGATE_SUPPORT (TOOLS-008, FR-203)', () => {
  it('has its own channel', () => {
    expect(IPC.ASK_INVESTIGATE_SUPPORT).toBe('ask:investigate-support');
  });

  it("answers the active local provider's supportsTools()", async () => {
    expect(await setup().handlers.investigateSupport()).toEqual({ supported: true, reason: null });
    const off = setup({ embeddedTools: { supported: false, reason: 'The local model "Big" doesn\'t support tool calls.' } });
    expect(await off.handlers.investigateSupport()).toEqual({ supported: false, reason: 'The local model "Big" doesn\'t support tool calls.' });
    const ol = setup({ active: 'ollama', ollamaTools: { supported: false, reason: 'qwen2 does not support tools' } });
    expect(await ol.handlers.investigateSupport()).toEqual({ supported: false, reason: 'qwen2 does not support tools' });
    expect(ol.ollama.supportsTools).toHaveBeenCalled();
  });

  it("asks the guarded send path for a remote or CLI provider, and passes the CLI's reason", async () => {
    const guardedSend = { isRemoteActive: () => true, providerFor: vi.fn(), describe: () => ({}), supportsTools: vi.fn(async () => ({ supported: false, reason: 'Use the Insight MCP server with this CLI instead' })) };
    const t = setup({ active: 'cli:claude', guardedSend });
    expect(await t.handlers.investigateSupport()).toEqual({ supported: false, reason: 'Use the Insight MCP server with this CLI instead' });
    expect(guardedSend.providerFor).not.toHaveBeenCalled();
  });

  it("is unsupported with the reason when the provider can't answer yet or tools aren't wired", async () => {
    const noModel = await setup({ active: 'ollama', ollamaModel: '' }).handlers.investigateSupport();
    expect(noModel.supported).toBe(false);
    expect(noModel.reason).toMatch(/Ollama model/);
    expect(await setup({ investigateTools: null }).handlers.investigateSupport()).toMatchObject({ supported: false });
  });

  it('never throws', async () => {
    const t = setup({ embeddedTools: null });
    t.embedded.supportsTools.mockRejectedValue(new Error('boom'));
    expect(await t.handlers.investigateSupport()).toEqual({ supported: false, reason: 'boom' });
  });
});

describe('stored investigate answers carry their steps (TOOLS-008)', () => {
  it('listAnswers and getAnswer give investigate answers their steps with results; Ask answers have none', () => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }] });
      const base = { commitSha: COMMIT_A, question: 'Q', answerMd: 'A [step:1]', provider: 'ollama', model: 'm', createdAt: 1, citations: [] };
      const id = insertAnswer(t.db, {
        ...base,
        mode: 'investigate',
        toolCalls: [{ seq: 1, tool: 'list_chokepoints', args: { limit: 5 }, status: 'ok', rows: 2, truncated: false, resultJson: JSON.stringify({ rows: ROWS }), guardDecision: 'redacted', durationMs: 3, createdAt: 1 }],
      });
      const askId = insertAnswer(t.db, { ...base, createdAt: 0 });
      const [inv, plain] = listAnswers(t.db);
      expect(inv.id).toBe(id);
      expect(inv.steps).toEqual([expect.objectContaining({ seq: 1, tool: 'list_chokepoints', rows: 2, guardDecision: 'redacted', result: { rows: ROWS }, label: 'Step 1 · list_chokepoints · 2 rows' })]);
      expect(plain.id).toBe(askId);
      expect(plain.steps).toBeUndefined();
      expect(getAnswer(t.db, id).steps).toHaveLength(1);
    } finally {
      t.cleanup();
    }
  });
});
