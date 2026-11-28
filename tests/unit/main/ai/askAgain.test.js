// SEMRET-006 (FR-103, FR-104) through the real Ask graph and insight.db:
// answers returned by Ask and listed by the history carry retrieval_mode and,
// per snippet and per citation, the retrieval leg that found it; "Ask again
// with…" re-runs a stored answer's question in another mode as a new answer
// and leaves the original untouched.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { getAnswer, listAnswers } from '../../../../src/main/ai/answerStore.js';
import { attachCitationLegs } from '../../../../src/main/ai/citations.js';
import { clearVectorCache, countSnapshotVectors } from '../../../../src/main/ai/semanticRetrieval.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { encodeVector } from '../../../../src/shared/vectorBlob.js';
import { openInsightDb, SCHEMA_VERSION } from '../../../../src/shared/db/insightDb.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

const MODEL = 'jina-embeddings-v2-base-code-q8_0';
const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

const SESSION_JS = ['// session handling', '', 'export function createSession(user) {', '  const token = sign(user.id);', '  store.put(token, { user });', '  return token;', '}', ''].join('\n');
const PAYMENTS_JS = ['// billing', '', 'export function scheduleChargeAttempt(invoice, attempt) {', '  const delay = backoff(attempt);', '  queue.later(delay, () => charge(invoice));', '}', ''].join('\n');
const FILES = [
  { path: 'src/auth/session.js', content: SESSION_JS },
  { path: 'src/billing/payments.js', content: PAYMENTS_JS },
];
const VALID = 'Sessions are created by createSession [src/auth/session.js:3-7].';

function stubProvider() {
  return {
    describe: () => ({ provider: 'embedded', model: 'big', badge: 'Local · Embedded' }),
    generate: () =>
      createGenerationStream(async (push) => {
        push(VALID);
        return { provider: 'embedded', model: 'big', text: VALID, cancelled: false };
      }),
  };
}

function fakeSender() {
  const sender = { id: 1, sent: [], send: (channel, payload) => sender.sent.push([channel, payload]), isDestroyed: () => false, once: () => {} };
  return sender;
}

describe('attachCitationLegs (AC4)', () => {
  const snippets = [
    { path: 'a.js', startLine: 1, endLine: 10, leg: 'semantic', legs: ['semantic'] },
    { path: 'a.js', startLine: 8, endLine: 20, leg: 'lexical', legs: ['lexical'] },
    { path: 'b.js', startLine: 1, endLine: 5, leg: 'lexical+semantic', legs: ['lexical', 'semantic'] },
  ];
  it('tags each citation with the legs of the snippets it overlaps, or null', () => {
    const out = attachCitationLegs(
      [
        { ordinal: 1, path: 'a.js', startLine: 2, endLine: 3 },
        { ordinal: 2, path: 'a.js', startLine: 9, endLine: 9 },
        { ordinal: 3, path: 'a.js', startLine: 15, endLine: 16 },
        { ordinal: 4, path: 'b.js', startLine: 2, endLine: 2 },
        { ordinal: 5, path: 'c.js', startLine: 1, endLine: 1 },
      ],
      snippets,
    );
    expect(out.map((c) => c.leg)).toEqual(['semantic', 'lexical+semantic', 'lexical', 'lexical+semantic', null]);
    expect(out[1].legs).toEqual(['lexical', 'semantic']);
    expect(out[4].legs).toEqual([]);
  });
});

describe('Ask over IPC with the real graph (AC4, AC5)', () => {
  let t;
  let db;
  let handlers;

  beforeEach(() => {
    clearVectorCache();
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    const insert = db.prepare(
      `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
       VALUES (?, ?, ?, ?, ?, 'function', ?, 3, ?)`,
    );
    insert.run(sha('src/billing/payments.js'), 'src/billing/payments.js', 3, 6, 'scheduleChargeAttempt', MODEL, encodeVector([1, 0, 0]));
    insert.run(sha('src/auth/session.js'), 'src/auth/session.js', 3, 7, 'createSession', MODEL, encodeVector([0, 1, 0]));

    const repo = { repoId: 'r', path: t.repoPath, headSha: COMMIT_A };
    const registry = { models: [{ id: 'big', name: 'Big', default: true, filename: 'big.gguf', minRamMb: 1 }], embeddingModels: [{ id: MODEL, name: 'Jina', kind: 'embedding', default: true }] };
    handlers = createAiHandlers({
      modelStore: {
        registry,
        listModels: () => [],
        listEmbeddingModels: () => [],
        getEmbeddingModel: () => ({ id: MODEL, name: 'Jina', state: 'ready' }),
        getActiveModelId: () => 'big',
        getState: () => 'ready',
      },
      modelsDir: 'C:\\models',
      providerSettings: { getActiveProvider: () => 'embedded', getOllamaConfig: () => ({ endpoint: 'http://127.0.0.1:11434', model: '' }), getCpuOnly: () => false },
      providers: { embedded: stubProvider(), ollama: { describe: () => ({}) } },
      totalMemBytes: 1,
      currentRepo: () => repo,
      openAskDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
      readHistory: (opts) => listAnswers(db, opts),
      tokenBudget: () => 3000,
      defer: (fn) => fn(),
      settings: { getSemanticSearch: () => true, getDefaultRetrievalMode: () => null },
      embed: vi.fn(async (texts) => texts.map(() => Float32Array.from([0.9, 0.1, 0]))),
      countVectors: (r, modelId) => countSnapshotVectors(db, { commitSha: r.headSha, modelId }),
      readAnswer: (id) => getAnswer(db, id),
    });
  });
  afterEach(() => t.cleanup());

  const finish = async (sender, start) => {
    expect(start.ok).toBe(true);
    for (let i = 0; i < 200; i += 1) {
      const done = sender.sent.find(([ch, p]) => ch === IPC.ASK_EVENT && p.requestId === start.requestId && ['done', 'error', 'cancelled'].includes(p.type));
      if (done) return done[1];
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('Ask did not finish');
  };

  it('bumps SCHEMA_VERSION for ai_citation.leg', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(13);
  });

  it('counts the snapshot vectors for the embedding model', () => {
    expect(countSnapshotVectors(db, { commitSha: COMMIT_A, modelId: MODEL })).toBe(2);
    expect(countSnapshotVectors(db, { commitSha: COMMIT_A, modelId: 'other' })).toBe(0);
  });

  it('returns and lists retrieval_mode with the leg of every snippet and citation', async () => {
    const sender = fakeSender();
    const done = await finish(sender, handlers.startAsk(sender, { question: 'How do we keep users logged in?', retrievalMode: 'semantic' }));
    expect(done.type).toBe('done');
    const { result } = done;
    expect(result.retrievalMode).toBe('semantic');
    expect(result.snippets.every((s) => s.leg === 'semantic')).toBe(true);
    expect(result.citations).toEqual([expect.objectContaining({ path: 'src/auth/session.js', startLine: 3, endLine: 7, leg: 'semantic' })]);

    const [listed] = handlers.askHistory({});
    expect(listed).toMatchObject({ id: result.answerId, retrievalMode: 'semantic' });
    expect(listed.citations).toEqual([expect.objectContaining({ path: 'src/auth/session.js', leg: 'semantic' })]);
  });

  it("ask again re-runs the stored answer's question in another mode as a new answer, leaving the original intact", async () => {
    const sender = fakeSender();
    const first = await finish(sender, handlers.startAsk(sender, { question: 'Where is createSession?', retrievalMode: 'semantic' }));
    const originalId = first.result.answerId;
    const before = getAnswer(db, originalId);

    const again = handlers.askAgain(sender, { answerId: originalId, retrievalMode: 'lexical' });
    expect(again).toMatchObject({ ok: true, sourceAnswerId: originalId, retrievalMode: 'lexical' });
    const second = await finish(sender, again);
    expect(second.type).toBe('done');
    expect(second.result.answerId).not.toBe(originalId);
    expect(second.result.question).toBe('Where is createSession?');
    expect(second.result.retrievalMode).toBe('lexical');
    expect(second.result.citations[0].leg).toBe('lexical');

    expect(getAnswer(db, originalId)).toEqual(before);
    expect(before.retrievalMode).toBe('semantic');
    const history = handlers.askHistory({});
    expect(history.map((a) => [a.id, a.retrievalMode])).toEqual([
      [second.result.answerId, 'lexical'],
      [originalId, 'semantic'],
    ]);
  });

  it('getAnswer returns null for an unknown id', () => {
    expect(getAnswer(db, 12345)).toBeNull();
  });
});
