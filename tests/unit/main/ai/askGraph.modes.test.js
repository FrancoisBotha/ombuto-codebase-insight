// Ask graph retrieval modes (epic 16 SEMRET-005, FR-102): routeRetrieval sends
// lexical to retrieve only, semantic to semanticRetrieve only, and hybrid to
// both, fused by reciprocal-rank fusion. Missing model or vectors fall back to
// lexical with a thinking step. Each answer stores its retrieval_mode. With no
// semantic search, Ask behaves exactly as in Epic 10.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { runAsk } from '../../../../src/main/ai/askGraph.js';
import { listAnswers, insertAnswer } from '../../../../src/main/ai/answerStore.js';
import { retrieve } from '../../../../src/main/ai/retrieval.js';
import { buildPrompt } from '../../../../src/main/ai/askNodes/buildPrompt.js';
import { clearVectorCache } from '../../../../src/main/ai/semanticRetrieval.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { encodeVector } from '../../../../src/shared/vectorBlob.js';
import { SCHEMA_VERSION } from '../../../../src/shared/db/insightDb.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

const MODEL = 'jina-embeddings-v2-base-code-q8_0';
const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

const SESSION_JS = [
  '// session handling',
  '',
  'export function createSession(user) {',
  '  const token = sign(user.id);',
  '  store.put(token, { user });',
  '  return token;',
  '}',
  '',
].join('\n');

const PAYMENTS_JS = [
  '// billing',
  '',
  'export function scheduleChargeAttempt(invoice, attempt) {',
  '  const delay = backoff(attempt);',
  '  queue.later(delay, () => charge(invoice));',
  '}',
  '',
].join('\n');

const FILES = [
  { path: 'src/auth/session.js', content: SESSION_JS },
  { path: 'src/billing/payments.js', content: PAYMENTS_JS },
  { path: 'src/util/log.js', content: 'export const log = console.log;\n' },
];

const VALID = 'Sessions are created by createSession [src/auth/session.js:3-7].';

function stubProvider(reply = VALID) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider: 'embedded', model: 'qwen2.5-coder-3b-instruct-q4_k_m', badge: 'Local · Embedded' }),
    generate({ messages }) {
      calls.push({ messages: structuredClone(messages) });
      return createGenerationStream(async (push) => {
        push(reply);
        return { provider: 'embedded', model: 'qwen2.5-coder-3b-instruct-q4_k_m', text: reply, cancelled: false };
      });
    },
  };
}

function seedVectors(db) {
  const insert = db.prepare(
    `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
     VALUES (?, ?, ?, ?, ?, 'function', ?, 3, ?)`,
  );
  insert.run(sha('src/billing/payments.js'), 'src/billing/payments.js', 3, 6, 'scheduleChargeAttempt', MODEL, encodeVector([1, 0, 0]));
  insert.run(sha('src/auth/session.js'), 'src/auth/session.js', 3, 7, 'createSession', MODEL, encodeVector([0, 1, 0]));
}

const nodeEvents = (events) => events.filter((e) => e.type === 'node');
const steps = (events) => nodeEvents(events).map((e) => e.step);
const nodes = (events) => new Set(nodeEvents(events).map((e) => e.node));

describe('ai/askGraph retrieval modes (SEMRET-005)', () => {
  let t;
  let db;
  let embed;
  const question = 'Where is createSession?';
  const base = () => ({ db, commitSha: COMMIT_A, tokenBudget: 3000, question });
  const semantic = () => ({ embed, modelId: MODEL });

  beforeEach(() => {
    clearVectorCache();
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    seedVectors(db);
    // The question points at the payments chunk: a match the lexical leg cannot make.
    embed = vi.fn(async (texts) => texts.map(() => Float32Array.from([0.9, 0.1, 0])));
  });
  afterEach(() => t.cleanup());

  const ask = async (opts) => {
    const events = [];
    const result = await runAsk({ ...base(), provider: stubProvider(), onEvent: (e) => events.push(e), ...opts });
    return { events, result };
  };

  it('bumps SCHEMA_VERSION for ai_answer.retrieval_mode (and later schema changes)', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(12);
  });

  it('lexical runs only retrieve, tags its snippets lexical and stores retrieval_mode lexical', async () => {
    const { events, result } = await ask({ retrievalMode: 'lexical', semantic: semantic() });
    expect(result.status).toBe('done');
    expect(nodes(events).has('retrieve')).toBe(true);
    expect(nodes(events).has('semanticRetrieve')).toBe(false);
    expect(embed).not.toHaveBeenCalled();
    expect(result.snippets.length).toBeGreaterThan(0);
    for (const s of result.snippets) expect(s.leg).toBe('lexical');
    expect(result.retrievalMode).toBe('lexical');
    expect(db.prepare('SELECT retrieval_mode FROM ai_answer WHERE id = ?').get(result.answerId).retrieval_mode).toBe('lexical');
  });

  it("semantic runs only semanticRetrieve, emits 'Searched by meaning: N matches' and stores retrieval_mode semantic", async () => {
    const { events, result } = await ask({ retrievalMode: 'semantic', semantic: semantic() });
    expect(result.status).toBe('done');
    expect(nodes(events).has('retrieve')).toBe(false);
    expect(steps(events)).not.toContain('retrieving');
    expect(nodes(events).has('semanticRetrieve')).toBe(true);
    expect(embed).toHaveBeenCalledWith([question]);
    const meaning = nodeEvents(events).find((e) => e.node === 'semanticRetrieve');
    expect(meaning).toMatchObject({ step: 'searched_by_meaning', matches: 2, label: 'Searched by meaning: 2 matches' });
    expect(result.snippets.map((s) => s.leg)).toEqual(['semantic', 'semantic']);
    expect(result.snippets[0]).toMatchObject({ path: 'src/billing/payments.js', startLine: 3, endLine: 6 });
    expect(result.retrievalMode).toBe('semantic');
    expect(db.prepare('SELECT retrieval_mode FROM ai_answer WHERE id = ?').get(result.answerId).retrieval_mode).toBe('semantic');
  });

  it('hybrid runs both legs, fuses them (overlaps merged with both tags) and stores retrieval_mode hybrid', async () => {
    const { events, result } = await ask({ retrievalMode: 'hybrid', semantic: semantic() });
    expect(result.status).toBe('done');
    expect(nodes(events).has('retrieve')).toBe(true);
    expect(nodes(events).has('semanticRetrieve')).toBe(true);
    expect(steps(events).filter((s) => s === 'retrieving')).toHaveLength(1);
    expect(steps(events)).toContain('searched_by_meaning');
    expect(embed).toHaveBeenCalledTimes(1);
    const session = result.snippets.filter((s) => s.path === 'src/auth/session.js');
    expect(session).toHaveLength(1);
    expect(session[0].legs).toEqual(['lexical', 'semantic']);
    expect(session[0].leg).toBe('lexical+semantic');
    expect(result.snippets.some((s) => s.path === 'src/billing/payments.js' && s.leg === 'semantic')).toBe(true);
    expect(result.retrievalMode).toBe('hybrid');
    expect(db.prepare('SELECT retrieval_mode FROM ai_answer WHERE id = ?').get(result.answerId).retrieval_mode).toBe('hybrid');
  });

  it('stores each answer with the mode it used, and the history returns it', async () => {
    for (const mode of ['lexical', 'semantic', 'hybrid']) await ask({ retrievalMode: mode, semantic: semantic() });
    const modes = listAnswers(db).map((a) => a.retrievalMode).sort();
    expect(modes).toEqual(['hybrid', 'lexical', 'semantic']);
  });

  describe('falls back to lexical when semantic search is unavailable', () => {
    for (const requested of ['semantic', 'hybrid']) {
      it(`${requested} with no embedding model runs lexical and says so`, async () => {
        const { events, result } = await ask({ retrievalMode: requested });
        expect(nodes(events).has('semanticRetrieve')).toBe(false);
        expect(steps(events)).toContain('retrieving');
        const fallback = nodeEvents(events).find((e) => e.step === 'lexical_fallback');
        expect(fallback).toMatchObject({ node: 'routeRetrieval', requestedMode: requested, reason: 'no_model' });
        expect(fallback.label).toMatch(/embedding model/i);
        expect(fallback.label).toMatch(/by words|lexical/i);
        expect(result.retrievalMode).toBe('lexical');
        expect(db.prepare('SELECT retrieval_mode FROM ai_answer WHERE id = ?').get(result.answerId).retrieval_mode).toBe('lexical');
      });
    }

    it('hybrid with the model but no vectors for this snapshot runs lexical and says so', async () => {
      db.prepare('DELETE FROM raw_code_chunk').run();
      const { events, result } = await ask({ retrievalMode: 'hybrid', semantic: semantic() });
      expect(embed).not.toHaveBeenCalled();
      expect(nodes(events).has('semanticRetrieve')).toBe(false);
      const fallback = nodeEvents(events).find((e) => e.step === 'lexical_fallback');
      expect(fallback).toMatchObject({ reason: 'no_vectors' });
      expect(fallback.label).toMatch(/vectors|not been embedded|embedded yet/i);
      expect(result.retrievalMode).toBe('lexical');
    });

    it('semantic whose question embedding fails runs lexical and says so', async () => {
      embed = vi.fn(async () => {
        throw new Error('host crashed');
      });
      const { events, result } = await ask({ retrievalMode: 'semantic', semantic: semantic() });
      expect(result.status).toBe('done');
      expect(steps(events)).toContain('retrieving');
      expect(nodeEvents(events).find((e) => e.step === 'lexical_fallback')).toMatchObject({ reason: 'embed_failed' });
      expect(result.snippets.every((s) => s.leg === 'lexical')).toBe(true);
      expect(result.retrievalMode).toBe('lexical');
    });
  });

  it('rejects an unknown retrieval mode', async () => {
    await expect(ask({ retrievalMode: 'fuzzy' })).rejects.toThrow(TypeError);
  });

  describe('regression: with semantic search off or no model, Ask is Epic 10', () => {
    for (const [label, opts] of [
      ['no mode, no semantic search', {}],
      ['lexical mode with the model present', { retrievalMode: 'lexical', semantic: { embed: vi.fn(), modelId: MODEL } }],
    ]) {
      it(label, async () => {
        const provider = stubProvider();
        const events = [];
        const result = await runAsk({ ...base(), provider, onEvent: (e) => events.push(e), ...opts });
        const epic10 = retrieve(db, { question, commitSha: COMMIT_A, tokenBudget: 3000 });

        // Same thinking steps, same prompt, same answer and citations.
        expect(events.filter((e) => e.type === 'node')).toEqual([
          { type: 'node', node: 'retrieve', step: 'retrieving', attempt: 1 },
          { type: 'node', node: 'buildPrompt', step: 'prompting', attempt: 1 },
          { type: 'node', node: 'generate', step: 'generating', attempt: 1 },
          { type: 'node', node: 'validateCitations', step: 'validating', attempt: 1 },
          { type: 'node', node: 'store', step: 'storing', attempt: 1 },
        ]);
        expect(provider.calls[0].messages).toEqual(buildPrompt({ question, snippets: epic10.snippets }));
        expect(result.snippets.map(({ leg, legs, ...s }) => s)).toEqual(epic10.snippets);
        expect(result.filesRead).toBe(epic10.filesRead);
        expect(result.linesRead).toBe(epic10.linesRead);
        expect(result.answer).toBe(VALID);
        expect(result.citations).toEqual([
          expect.objectContaining({ ordinal: 1, path: 'src/auth/session.js', startLine: 3, endLine: 7, isValid: true }),
        ]);
        expect(result.retrievalMode).toBe('lexical');
      });
    }
  });

  it('reads answers stored without a retrieval mode as lexical', () => {
    db.prepare(
      "INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at) VALUES (?, 'old?', 'a', 'ollama', 'm', 1)",
    ).run(COMMIT_A);
    const id = insertAnswer(db, { commitSha: COMMIT_A, question: 'new?', answerMd: 'b', provider: 'embedded', model: 'm', createdAt: 2, retrievalMode: 'hybrid' });
    const byQuestion = Object.fromEntries(listAnswers(db).map((a) => [a.question, a]));
    expect(byQuestion['old?'].retrievalMode).toBe('lexical');
    expect(byQuestion['new?']).toMatchObject({ id, retrievalMode: 'hybrid' });
    expect(() => insertAnswer(db, { commitSha: COMMIT_A, question: 'x', answerMd: 'b', provider: 'p', model: 'm', createdAt: 3, retrievalMode: 'fuzzy' })).toThrow(TypeError);
  });
});

