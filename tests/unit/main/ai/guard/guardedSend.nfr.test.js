// GUARD-004 NFR-019 / NFR-020 and the end-to-end Ask through the guarded send
// path with stubbed provider clients.
//
// NFR-019: there is exactly one code path to any remote provider, and it
// always runs the guard. No module but guardedSend imports or constructs the
// remote clients, and every remote Ask writes guard_log.
// NFR-020: a known fake API key never appears in guard_log, ai_* rows, logs,
// describe() output or anything returned to the IPC layer — including the
// GUARD-005 provider, key, guard settings, guard_log and decision handlers.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createGuardedSend } from '../../../../../src/main/ai/guard/guardedSend.js';
import { createAiHandlers } from '../../../../../src/main/ai/aiIpc.js';
import { runAsk } from '../../../../../src/main/ai/askGraph.js';
import { listAnswers } from '../../../../../src/main/ai/answerStore.js';
import { createGenerationStream } from '../../../../../src/main/ai/providers/provider.js';
import { createOllamaProvider } from '../../../../../src/main/ai/providers/ollamaProvider.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../queries/seedInsightDb.js';
import * as cases from '../../../../fixtures/secrets/secretCases.js';
import { remoteSetup, guardLogRows, strings, replyFor, SECRET_KEY } from './guardedSendHarness.js';
import { createGuardDecisionBroker } from '../../../../../src/main/ai/guard/guardDecisions.js';
import { createGuardHandlers } from '../../../../../src/main/ai/guard/guardIpc.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const SRC = path.join(ROOT, 'src');
const REMOTE_DIR = path.join(SRC, 'main', 'ai', 'providers', 'remote') + path.sep;
const GUARDED_SEND = 'src/main/ai/guard/guardedSend.js';

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(m?js|cjs|vue)$/.test(e.name) ? [p] : [];
  });
}
/** Source text without comments, so prose about the rules doesn't count as code. */
const code = (f) =>
  fs
    .readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

const CONFIG_JS = [
  'export function loadConfig() {',
  `  const awsAccessKeyId = "${cases.AWS_ACCESS_KEY}";`,
  '  return { awsAccessKeyId };',
  '}',
  '',
].join('\n');
const FILES = [{ path: 'src/config.js', content: CONFIG_JS }];
const ANSWER = 'loadConfig returns the AWS settings [src/config.js:1-4].';
const QUESTION = 'What does loadConfig return?';

describe('NFR-019: one guarded code path to any remote provider', () => {
  it('no module other than guardedSend imports the remote clients', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.startsWith(REMOTE_DIR))
      .filter((f) => {
        const text = code(f);
        return /(?:from\s+|import\(\s*)['"][^'"]*(?:providers\/remote\/|\.\/remote\/|(?:openrouter|anthropic|openai)Client(?:\.js)?['"])/.test(text);
      })
      .map(rel)
      .filter((f) => f !== GUARDED_SEND);
    expect(offenders).toEqual([]);
    expect(fs.readFileSync(path.join(ROOT, GUARDED_SEND), 'utf8')).toMatch(/providers\/remote\/internal\.js/);
  });

  it('no module other than guardedSend constructs a remote client or a remote-allowed Ollama provider', () => {
    const constructs = /\b(?:createRemoteClient|createOpenRouterClient|createAnthropicClient|createOpenAIClient|createRemoteStreamingClient)\s*\(|allowRemote\s*:\s*true/;
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.startsWith(REMOTE_DIR))
      .filter((f) => constructs.test(code(f)))
      .map(rel)
      .filter((f) => f !== GUARDED_SEND);
    expect(offenders).toEqual([]);
  });

  it('the Ask graph refuses a remote provider that is not the guarded wrapper', async () => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
      const sneaky = createOllamaProvider({ endpoint: 'http://10.9.9.9:11434', model: 'm', fetch: vi.fn() });
      const fake = { describe: () => ({ provider: 'openrouter', model: 'x', badge: 'OpenRouter', remote: true }), generate: vi.fn() };
      for (const provider of [sneaky, fake]) {
        await expect(runAsk({ db: t.db, provider, question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 })).rejects.toThrow(/guard/i);
        expect(fake.generate).not.toHaveBeenCalled();
      }
    } finally {
      t.cleanup();
    }
  });

  it.each(['openrouter', 'anthropic', 'openai', 'ollama'])('an Ask through %s always writes a guard_log row', async (provider) => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
      const env = remoteSetup({ provider, reply: ANSWER });
      const guarded = createGuardedSend({ ...env });
      const outcome = await runAsk({
        db: t.db,
        provider: guarded.providerFor({ db: t.db }),
        question: QUESTION,
        commitSha: COMMIT_A,
        tokenBudget: 3000,
      });
      expect(outcome.status).toBe('done');
      const rows = guardLogRows(t.db);
      expect(rows.length).toBe(env.requests.length);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.provider === provider && r.request_kind === 'ask')).toBe(true);
    } finally {
      t.cleanup();
    }
  });
});

describe('ai_answer.guard_log_id', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  it('is set for a remote answer to the guard_log row of the generation it stores', async () => {
    const env = remoteSetup({ reply: ANSWER });
    const guarded = createGuardedSend({ ...env });
    const outcome = await runAsk({ db: t.db, provider: guarded.providerFor({ db: t.db }), question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 });
    const [answer] = listAnswers(t.db);
    const rows = guardLogRows(t.db);
    expect(answer.id).toBe(outcome.answerId);
    expect(answer.guardLogId).toBe(rows[rows.length - 1].id);
    expect(answer.provider).toBe('openrouter');
  });

  it('stays NULL for a local answer', async () => {
    const local = {
      describe: () => ({ provider: 'embedded', model: 'local-model', badge: 'Local · Embedded' }),
      generate: () =>
        createGenerationStream(async (push) => {
          push(ANSWER);
          return { provider: 'embedded', model: 'local-model', text: ANSWER, cancelled: false };
        }),
    };
    await runAsk({ db: t.db, provider: local, question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 });
    const [answer] = listAnswers(t.db);
    expect(answer.guardLogId).toBeNull();
    expect(guardLogRows(t.db)).toEqual([]);
  });
});

// --- the Ask through the IPC handlers, end to end --------------------------------

function fakeSender(id = 1) {
  const events = [];
  return { id, events, send: (channel, payload) => events.push({ channel, payload }), isDestroyed: () => false, once: () => {} };
}

function ipcSetup(t, { provider = 'openrouter', reply = ANSWER, respond, confirmSend, headSha = COMMIT_A } = {}) {
  const env = remoteSetup({ provider, reply, respond });
  const guardedSend = createGuardedSend({ ...env });
  const modelStore = {
    registry: { models: [] },
    listModels: () => [],
    getActiveModelId: () => 'none',
    getState: () => 'not_downloaded',
  };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'none', badge: 'Local · Embedded' }), generate: vi.fn(), status: async () => null };
  const ollama = { describe: () => ({ provider: 'ollama', model: '', badge: 'Local · Ollama' }), generate: vi.fn(), test: vi.fn() };
  let done;
  const finished = new Promise((r) => (done = r));
  const handlers = createAiHandlers({
    modelStore,
    modelsDir: 'C:\\models',
    providerSettings: env.providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    ...(confirmSend ? { confirmSend } : {}),
    totalMemBytes: 8 * 1024 ** 3,
    currentRepo: () => ({ repoId: 'r', path: t.repoPath, headSha }),
    openAskDb: () => ({ prepare: (...a) => t.db.prepare(...a), transaction: (fn) => t.db.transaction(fn), exec: (s) => t.db.exec(s), close: () => {}, open: true }),
    readHistory: (opts) => listAnswers(t.db, opts),
    runAsk: async (opts) => {
      try {
        return await runAsk(opts);
      } finally {
        setImmediate(done);
      }
    },
    defer: (fn) => fn(),
  });
  return { env, handlers, embedded, finished };
}

describe('Ask with a remote provider through the IPC handlers (end to end, stubbed clients)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  it.each(['openrouter', 'anthropic', 'openai'])('%s: a planted fake secret is redacted in the request body, logged and linked', async (provider) => {
    const { env, handlers, embedded, finished } = ipcSetup(t, { provider });
    const sender = fakeSender();
    const start = handlers.startAsk(sender, { question: QUESTION });
    expect(start.ok).toBe(true);
    await finished;

    expect(embedded.generate).not.toHaveBeenCalled();
    expect(env.requests.length).toBeGreaterThan(0);
    for (const req of env.requests) {
      const body = JSON.stringify(req.body);
      expect(body).toContain('loadConfig'); // the retrieved code went out...
      expect(body).not.toContain(cases.AWS_ACCESS_KEY); // ...without the secret
      expect(body).toContain('[REDACTED:secret]');
    }
    const done = sender.events.find((e) => e.payload.type === 'done');
    expect(done).toBeTruthy();
    const rows = guardLogRows(t.db);
    expect(rows.map((r) => r.action)).toEqual(env.requests.map(() => 'redacted'));
    const [answer] = listAnswers(t.db);
    expect(answer.guardLogId).toBe(rows[rows.length - 1].id);
  });

  it('a warn goes to the injected confirmSend callback, which decides', async () => {
    const confirmSend = vi.fn(async () => 'cancel');
    const commitSha = 'b'.repeat(40);
    const files = [{ path: 'src/owner.js', content: 'export function findOwner() {\n  return "jane.doe@example.org";\n}\n' }];
    seedCommit(t.db, { commitSha, files });
    const { env, handlers, finished } = ipcSetup(t, { confirmSend, headSha: commitSha });
    const sender = fakeSender();
    handlers.startAsk(sender, { question: 'What does findOwner return?' });
    await finished;
    expect(confirmSend).toHaveBeenCalledTimes(1);
    const [request, context] = confirmSend.mock.calls[0];
    expect(request.decision).toBe('warn');
    expect(request.findings.some((f) => f.rule === 'email')).toBe(true);
    expect(context).toMatchObject({ requestId: expect.any(String), sender });
    expect(env.requests).toHaveLength(0);
    expect(guardLogRows(t.db).map((r) => r.action)).toEqual(['cancelled']);
    expect(sender.events.some((e) => e.payload.type === 'cancelled')).toBe(true);
  });

  it('NFR-020: the fake API key never reaches guard_log, ai_* rows, logs, describe() or IPC results', async () => {
    const logged = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      vi.spyOn(console, m).mockImplementation((...args) => logged.push(...strings(args))),
    );
    try {
      // A successful Ask, then a failing one whose server echoes the key back.
      const { handlers, finished } = ipcSetup(t);
      const sender = fakeSender();
      const returned = [];
      returned.push(handlers.startAsk(sender, { question: QUESTION }));
      await finished;

      const failing = ipcSetup(t, {
        respond: (req) => ({ status: 401, body: JSON.stringify({ error: { message: `bad key ${req.headers.authorization}` } }) }),
      });
      const sender2 = fakeSender(2);
      returned.push(failing.handlers.startAsk(sender2, { question: QUESTION }));
      await failing.finished;

      returned.push(handlers.getProviderSettings());
      returned.push(await handlers.runtimeStatus());
      returned.push(handlers.askHistory({}));
      returned.push(failing.env.providerSettings.getOpenRouterConfig());
      const describeOut = createGuardedSend({ ...failing.env }).describe();

      const everything = [
        ...strings(returned),
        ...strings(sender.events),
        ...strings(sender2.events),
        ...strings(describeOut),
        ...logged,
        ...strings(t.db.prepare('SELECT * FROM guard_log').all()),
        ...strings(t.db.prepare('SELECT * FROM ai_answer').all()),
        ...strings(t.db.prepare('SELECT * FROM ai_citation').all()),
      ];
      expect(sender2.events.some((e) => e.payload.type === 'error')).toBe(true);
      expect(guardLogRows(t.db).some((r) => r.action === 'failed')).toBe(true);
      expect(everything.length).toBeGreaterThan(0);
      for (const s of everything) expect(s).not.toContain(SECRET_KEY);
      // The key did go out, in the request headers only.
      expect(JSON.stringify(failing.env.requests[0].headers)).toContain(SECRET_KEY);
      expect(JSON.stringify(failing.env.requests[0].body)).not.toContain(SECRET_KEY);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

// --- GUARD-005: the provider, key, guard and guard_log IPC handlers ------------

describe('NFR-020: no GUARD-005 IPC response contains an API key', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  /** The harness key store plus the status / set / remove calls the IPC uses. */
  function ipcKeyStore(keyStore) {
    const set = new Set(['openrouter', 'anthropic', 'openai']);
    return {
      ...keyStore,
      getStatus: () => ({ openrouter: set.has('openrouter'), anthropic: set.has('anthropic'), openai: set.has('openai') }),
      hasKey: (p) => set.has(p),
      setKey: (p, k) => {
        keyStore.set(p, k);
        set.add(p);
        return true;
      },
      removeKey: (p) => {
        set.delete(p);
        return false;
      },
    };
  }

  it('provider settings, key status / set / remove, the OpenRouter model list, privacy mode, guard settings, guard_log and decision requests', async () => {
    const logged = [];
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((m) =>
      vi.spyOn(console, m).mockImplementation((...args) => logged.push(...strings(args))),
    );
    try {
      const env = remoteSetup({
        guard: { keepFullSentText: true },
        respond: (req) =>
          req.url.endsWith('/models')
            ? { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ id: `m/${req.headers.authorization}`, name: 'Echo' }] }) }
            : replyFor(req.url, ANSWER),
      });
      const keyStore = ipcKeyStore(env.keyStore);
      const guardedSend = createGuardedSend({ ...env, keyStore });
      const broker = createGuardDecisionBroker({ newId: () => 'guard-1' });
      const pushed = [];
      const handlers = createAiHandlers({
        modelStore: { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'none', getState: () => 'ready', setActiveModelId: (id) => id },
        modelsDir: 'C:\models',
        providerSettings: env.providerSettings,
        providers: { embedded: { describe: () => ({}), status: async () => null }, ollama: { describe: () => ({}) } },
        guardedSend,
        keyStore,
        confirmSend: broker.confirm,
        notifyPrivacyMode: (mode) => pushed.push(mode),
        totalMemBytes: 1,
        currentRepo: () => ({ repoId: 'r', path: t.repoPath, headSha: COMMIT_A }),
        openAskDb: () => t.db,
        readHistory: () => [],
      });
      const guardHandlers = createGuardHandlers({ guardSettings: env.guardSettings, readDb: (fn) => fn(t.db), decisions: broker });

      // A remote request with a warn finding goes through the decision round trip.
      const sender = { id: 1, events: [], send: (channel, payload) => sender.events.push({ channel, payload }), isDestroyed: () => false, once: () => {} };
      const provider = guardedSend.providerFor({ db: t.db, confirm: (request) => broker.confirm(request, { requestId: 'ask-1', sender }) });
      const stream = provider.generate({ messages: [{ role: 'user', content: 'Ask jane.doe@example.org about loadConfig' }] });
      await new Promise((r) => setImmediate(r));
      const decision = sender.events.find((e) => e.payload.type === 'request');
      expect(decision).toBeTruthy();
      guardHandlers.respondGuardDecision(sender, decision.payload.requestId, 'send_anyway');
      for await (const _ of stream);
      await stream.result;

      const returned = [];
      returned.push(handlers.getProviderSettings());
      returned.push(handlers.setProviderSettings({ activeProvider: 'direct', direct: { provider: 'openai', model: 'gpt-test' } }));
      returned.push(handlers.setProviderSettings({ activeProvider: 'openrouter' }));
      returned.push(handlers.keyStatus());
      returned.push(handlers.setApiKey('openrouter', SECRET_KEY));
      returned.push(handlers.removeApiKey('anthropic'));
      returned.push(handlers.setApiKey('gemini', SECRET_KEY));
      returned.push(handlers.privacyMode());
      returned.push(await handlers.runtimeStatus());
      const models = await handlers.listOpenRouterModels();
      returned.push(models);
      returned.push(guardHandlers.getGuardSettings());
      returned.push(guardHandlers.setGuardSettings({ denyTerms: ['falcon'] }));
      const page = guardHandlers.listGuardLog({});
      returned.push(page);
      for (const e of page.entries) returned.push(guardHandlers.getGuardLogEntry(e.id));
      returned.push(guardHandlers.guardLogIdForAnswer(1));

      const everything = [...strings(returned), ...strings(sender.events), ...strings(pushed), ...logged];
      expect(page.entries.length).toBeGreaterThan(0);
      expect(pushed.length).toBeGreaterThan(0);
      expect(models.ok).toBe(true);
      expect(everything.length).toBeGreaterThan(0);
      for (const s of everything) expect(s).not.toContain(SECRET_KEY);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});
