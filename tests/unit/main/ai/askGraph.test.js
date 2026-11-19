// Ask graph (ASK-006, FR-063/FR-064): retrieve → buildPrompt → generate →
// validateCitations → (retry once) → store, run with a stubbed provider over a
// seeded insight.db.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runAsk, streamAsk, ASK_NODES, NODE_STEPS } from '../../../../src/main/ai/askGraph.js';
import { listAnswers } from '../../../../src/main/ai/answerStore.js';
import { createGenerationStream, ProviderError } from '../../../../src/main/ai/providers/provider.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from '../queries/seedInsightDb.js';

const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);

const SESSION_JS = [
  '// session handling',
  '',
  'export function createSession(user) {',
  '  const token = sign(user.id);',
  '  store.put(token, { user });',
  '  return token;',
  '}',
  '',
].join('\n'); // 7 lines

const FILES = [
  { path: 'src/auth/session.js', content: SESSION_JS },
  { path: 'src/util/log.js', content: 'export const log = console.log;\n' },
];

/**
 * A stubbed provider. Each generate() call takes the next scripted reply:
 * a string (streamed word by word), an Error (thrown), or 'hang' (one token,
 * then waits for the abort signal).
 */
function stubProvider(replies, { provider = 'embedded', model = 'qwen2.5-coder-3b-instruct-q4_k_m' } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded' }),
    generate({ messages, signal }) {
      calls.push({ messages: structuredClone(messages), signal });
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return createGenerationStream(async (push) => {
        if (reply instanceof Error) throw reply;
        if (reply === 'hang') {
          push('Thinking ');
          await new Promise((resolve) => {
            if (signal?.aborted) resolve();
            signal?.addEventListener('abort', resolve, { once: true });
          });
          return { provider, model, text: 'Thinking ', cancelled: true };
        }
        let text = '';
        for (const word of reply.split(/(?<= )/)) {
          if (signal?.aborted) return { provider, model, text, cancelled: true };
          await Promise.resolve();
          push(word);
          text += word;
        }
        return { provider, model, text, cancelled: false };
      });
    },
  };
}

const VALID = 'Sessions are created by createSession [src/auth/session.js:3-7].';
const FABRICATED = 'Sessions are created by createSession [src/auth/session.js:40-60].';

describe('ai/askGraph', () => {
  let t;
  let db;
  const base = () => ({ db, commitSha: COMMIT_A, tokenBudget: 3000, question: 'Where is createSession?' });

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'old.js', content: 'x\n' }] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    t.cleanup();
  });

  it('declares one node per step, with the step names the Ask screen shows', () => {
    expect(ASK_NODES).toEqual(['retrieve', 'buildPrompt', 'generate', 'validateCitations', 'retry', 'store']);
    expect(NODE_STEPS).toMatchObject({
      retrieve: 'retrieving',
      generate: 'generating',
      validateCitations: 'validating',
      retry: 'retrying',
      store: 'storing',
    });
  });

  it('answers with a valid citation, streams node events and tokens, and stores it in ai_*', async () => {
    const provider = stubProvider([VALID]);
    const events = [];
    const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });

    expect(result.status).toBe('done');
    expect(result.answer).toBe(VALID);
    expect(result.attempts).toBe(1);
    expect(result.citations).toEqual([
      expect.objectContaining({ ordinal: 1, path: 'src/auth/session.js', blobSha: sha(COMMIT_A, 'src/auth/session.js'), startLine: 3, endLine: 7, isValid: true }),
    ]);
    expect(result.filesRead).toBeGreaterThan(0);
    expect(result.linesRead).toBeGreaterThan(0);

    const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
    expect(steps).toEqual(['retrieving', 'prompting', 'generating', 'validating', 'storing']);
    const tokens = events.filter((e) => e.type === 'token');
    expect(tokens.length).toBeGreaterThan(1);
    expect(tokens.map((e) => e.token).join('')).toBe(VALID);
    expect(events.at(-1)).toMatchObject({ type: 'done', result: { answerId: result.answerId } });

    // The prompt carried the numbered snippets.
    const prompt = provider.calls[0].messages.at(-1).content;
    expect(prompt).toContain('[1] src/auth/session.js');

    const answer = db.prepare('SELECT * FROM ai_answer WHERE id = ?').get(result.answerId);
    expect(answer).toMatchObject({
      commit_sha: COMMIT_A,
      question: 'Where is createSession?',
      answer_md: VALID,
      provider: 'embedded',
      model: 'qwen2.5-coder-3b-instruct-q4_k_m',
      guard_log_id: null,
    });
    expect(answer.created_at).toBeTypeOf('number');
    const cites = db.prepare('SELECT * FROM ai_citation WHERE answer_id = ? ORDER BY ordinal').all(result.answerId);
    expect(cites).toEqual([
      { answer_id: result.answerId, ordinal: 1, path: 'src/auth/session.js', blob_sha: sha(COMMIT_A, 'src/auth/session.js'), start_line: 3, end_line: 7, is_valid: 1, leg: 'lexical' },
    ]);
  });

  describe("'Loading model' step (ASK-012, NFR-028)", () => {
    // An embedded-like stub: needsLoad() reports whether the model is resident,
    // load() resolves when a gate opens so the test can see the order.
    function loadingProvider(replies, { loaded = false } = {}) {
      const p = stubProvider(replies);
      const order = [];
      let resident = loaded;
      let release;
      const gate = new Promise((r) => (release = r));
      p.order = order;
      p.release = release;
      p.needsLoad = vi.fn(() => !resident);
      p.load = vi.fn(async () => {
        order.push('load:start');
        await gate;
        resident = true;
        order.push('load:end');
        return { modelId: 'qwen2.5-coder-3b-instruct-q4_k_m' };
      });
      const generate = p.generate;
      p.generate = (req) => {
        order.push('generate');
        return generate(req);
      };
      return p;
    }

    it('shows a loading step that completes before generating starts when the model is not loaded', async () => {
      const provider = loadingProvider([VALID]);
      const events = [];
      const run = runAsk({
        ...base(),
        provider,
        onEvent: (e) => {
          events.push(e);
          if (e.type === 'node') provider.order.push(`step:${e.step}`);
          if (e.type === 'node' && e.step === 'loading') setTimeout(provider.release, 5);
        },
      });
      const result = await run;

      expect(result.status).toBe('done');
      const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
      expect(steps).toEqual(['retrieving', 'prompting', 'loading', 'generating', 'validating', 'storing']);
      expect(events.find((e) => e.step === 'loading')).toMatchObject({ type: 'node', node: 'loadModel', attempt: 1 });
      expect(NODE_STEPS.loadModel).toBe('loading');
      expect(provider.load).toHaveBeenCalledTimes(1);
      // The load only finishes once the 'loading' step reached the screen (the
      // gate opens from that event), and it finishes before 'generating' is
      // announced and before the generation starts.
      const o = provider.order;
      expect(o.indexOf('load:end')).toBeGreaterThan(o.indexOf('step:loading'));
      expect(o.indexOf('load:end')).toBeLessThan(o.indexOf('step:generating'));
      expect(o.indexOf('load:end')).toBeLessThan(o.indexOf('generate'));
    });

    it('shows no loading step when the model is already loaded', async () => {
      const provider = loadingProvider([VALID], { loaded: true });
      const events = [];
      const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });
      expect(result.status).toBe('done');
      const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
      expect(steps).toEqual(['retrieving', 'prompting', 'generating', 'validating', 'storing']);
      expect(provider.needsLoad).toHaveBeenCalled();
      expect(provider.load).not.toHaveBeenCalled();
    });

    it('shows no loading step on the retry once the first attempt loaded the model', async () => {
      const provider = loadingProvider([FABRICATED, VALID]);
      provider.release();
      const events = [];
      await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });
      const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
      expect(steps.filter((s) => s === 'loading')).toHaveLength(1);
      expect(provider.load).toHaveBeenCalledTimes(1);
    });

    it('shows no loading step for a provider without a load phase (Ollama)', async () => {
      const provider = stubProvider([VALID], { provider: 'ollama', model: 'qwen2.5-coder:7b' });
      const events = [];
      const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });
      expect(result.status).toBe('done');
      const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
      expect(steps).not.toContain('loading');
    });

    it('a load failure is an error event and nothing is stored', async () => {
      const provider = loadingProvider([VALID]);
      provider.load = vi.fn(async () => {
        throw new ProviderError('model not downloaded', { code: 'model_not_downloaded', provider: 'embedded' });
      });
      const events = [];
      const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });
      expect(result).toMatchObject({ status: 'error', error: { code: 'model_not_downloaded' } });
      expect(db.prepare('SELECT COUNT(*) AS n FROM ai_answer').get().n).toBe(0);
    });
  });

  it('stores a fabricated citation with is_valid = 0 next to a valid one', async () => {
    const text = 'See [src/auth/session.js:3-4] and [src/auth/session.js:40-60].';
    const result = await runAsk({ ...base(), provider: stubProvider([text]) });
    expect(result.status).toBe('done');
    expect(result.attempts).toBe(1);
    const cites = db.prepare('SELECT ordinal, start_line, end_line, is_valid FROM ai_citation WHERE answer_id = ? ORDER BY ordinal').all(result.answerId);
    expect(cites).toEqual([
      { ordinal: 1, start_line: 3, end_line: 4, is_valid: 1 },
      { ordinal: 2, start_line: 40, end_line: 60, is_valid: 0 },
    ]);
  });

  it('retries once with a correction message when no citation is valid, visible as a node event', async () => {
    const provider = stubProvider([FABRICATED, VALID]);
    const events = [];
    const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e) });

    expect(provider.calls).toHaveLength(2);
    const retryMessages = provider.calls[1].messages;
    expect(retryMessages.at(-2)).toEqual({ role: 'assistant', content: FABRICATED });
    expect(retryMessages.at(-1).role).toBe('user');
    expect(retryMessages.at(-1).content).toMatch(/none of your citations/i);
    expect(retryMessages.at(-1).content).toContain('[src/auth/session.js:40-60]');

    const steps = events.filter((e) => e.type === 'node').map((e) => e.step);
    expect(steps).toEqual(['retrieving', 'prompting', 'generating', 'validating', 'retrying', 'generating', 'validating', 'storing']);
    expect(events.filter((e) => e.type === 'token' && e.attempt === 2).map((e) => e.token).join('')).toBe(VALID);

    expect(result).toMatchObject({ status: 'done', attempts: 2, answer: VALID });
    expect(result.citations.every((c) => c.isValid)).toBe(true);
    expect(db.prepare('SELECT answer_md FROM ai_answer').all()).toEqual([{ answer_md: VALID }]);
  });

  it('retries at most once, then stores the corrected answer with its invalid citations', async () => {
    const provider = stubProvider([FABRICATED, FABRICATED, VALID]);
    const result = await runAsk({ ...base(), provider });
    expect(provider.calls).toHaveLength(2);
    expect(result).toMatchObject({ status: 'done', attempts: 2 });
    expect(db.prepare('SELECT is_valid FROM ai_citation WHERE answer_id = ?').all(result.answerId)).toEqual([{ is_valid: 0 }]);
  });

  it('retries when the answer has no citations at all', async () => {
    const provider = stubProvider(['It is somewhere in auth.', VALID]);
    const result = await runAsk({ ...base(), provider });
    expect(provider.calls).toHaveLength(2);
    expect(result.attempts).toBe(2);
  });

  it('honours an AbortSignal: generation stops, a cancelled event is sent and nothing is stored', async () => {
    const controller = new AbortController();
    const provider = stubProvider(['hang']);
    const events = [];
    const result = await runAsk({
      ...base(),
      provider,
      signal: controller.signal,
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'token') controller.abort();
      },
    });
    expect(result.status).toBe('cancelled');
    expect(provider.calls[0].signal.aborted).toBe(true);
    expect(events.at(-1).type).toBe('cancelled');
    expect(events.some((e) => e.type === 'node' && e.step === 'storing')).toBe(false);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_answer').get().n).toBe(0);
  });

  it('does nothing when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const provider = stubProvider([VALID]);
    const result = await runAsk({ ...base(), provider, signal: controller.signal });
    expect(result.status).toBe('cancelled');
    expect(provider.calls).toHaveLength(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_answer').get().n).toBe(0);
  });

  it('reports a provider error as an error event and stores nothing', async () => {
    const err = new ProviderError('model not downloaded', { code: 'model_not_downloaded', provider: 'embedded' });
    const events = [];
    const result = await runAsk({ ...base(), provider: stubProvider([err]), onEvent: (e) => events.push(e) });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'model_not_downloaded', message: 'model not downloaded' });
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { code: 'model_not_downloaded' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_answer').get().n).toBe(0);
  });

  it('reports a provider error during the retry too', async () => {
    const result = await runAsk({ ...base(), provider: stubProvider([FABRICATED, new Error('host crashed')]) });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'provider_error', message: 'host crashed' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM ai_answer').get().n).toBe(0);
  });

  it('streamAsk yields the same events as an async iterator', async () => {
    const seen = [];
    for await (const e of streamAsk({ ...base(), provider: stubProvider([VALID]) })) seen.push(e.type);
    expect(seen[0]).toBe('node');
    expect(seen).toContain('token');
    expect(seen.at(-1)).toBe('done');
  });

  it('rejects bad input', async () => {
    await expect(runAsk({ ...base(), provider: {} })).rejects.toThrow(TypeError);
    await expect(runAsk({ ...base(), question: '   ', provider: stubProvider([VALID]) })).rejects.toThrow(TypeError);
  });

  it('reads the history for the repo back, newest first, with citations', async () => {
    const first = await runAsk({ ...base(), question: 'first?', provider: stubProvider([VALID]), now: () => 1_800_000_000 });
    const second = await runAsk({ ...base(), question: 'second?', provider: stubProvider([FABRICATED, FABRICATED]), now: () => 1_800_000_100 });
    const history = listAnswers(db);
    expect(history.map((a) => a.id)).toEqual([second.answerId, first.answerId]);
    expect(history[1]).toMatchObject({
      question: 'first?',
      answerMd: VALID,
      commitSha: COMMIT_A,
      provider: 'embedded',
      model: 'qwen2.5-coder-3b-instruct-q4_k_m',
      createdAt: 1_800_000_000,
      citations: [{ ordinal: 1, path: 'src/auth/session.js', blobSha: sha(COMMIT_A, 'src/auth/session.js'), startLine: 3, endLine: 7, isValid: true }],
    });
    expect(history[0].citations[0].isValid).toBe(false);
    expect(listAnswers(db, { commitSha: COMMIT_B })).toEqual([]);
    expect(listAnswers(db, { limit: 1 })).toHaveLength(1);
  });

  it('writes nothing outside ai_*', async () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'raw_content_fts%'").all().map((r) => r.name);
    const count = (name) => db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n;
    const before = Object.fromEntries(tables.map((n) => [n, count(n)]));
    await runAsk({ ...base(), provider: stubProvider([FABRICATED, VALID]) });
    for (const name of tables) {
      if (name.startsWith('ai_')) continue;
      expect([name, count(name)]).toEqual([name, before[name]]);
    }
    expect(count('ai_answer')).toBe(1);
  });

  it('forces LangSmith tracing off and makes no network requests (NFR-027)', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network is not allowed')));
    vi.stubGlobal('fetch', fetchSpy);
    process.env.LANGSMITH_TRACING = 'true';
    process.env.LANGCHAIN_TRACING_V2 = 'true';
    try {
      const result = await runAsk({ ...base(), provider: stubProvider([VALID]) });
      expect(result.status).toBe('done');
      expect(process.env.LANGSMITH_TRACING).toBe('false');
      expect(process.env.LANGCHAIN_TRACING_V2).toBe('false');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      delete process.env.LANGSMITH_TRACING;
      delete process.env.LANGCHAIN_TRACING_V2;
    }
  });
});
