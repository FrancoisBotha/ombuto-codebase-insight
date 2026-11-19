// Semantic retrieval (epic 16 SEMRET-005, FR-102): vector search over
// raw_code_chunk for the current snapshot (brute-force cosine, the SEMRET-001
// decision), the semantic leg's snippets, and reciprocal-rank fusion with the
// lexical leg inside the snippet budget.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  RETRIEVAL_MODES,
  RRF_K,
  semanticStatus,
  vectorSearch,
  semanticRetrieve,
  fuseSnippets,
  clearVectorCache,
} from '../../../../src/main/ai/semanticRetrieval.js';
import { encodeVector } from '../../../../src/shared/vectorBlob.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from '../queries/seedInsightDb.js';

const MODEL = 'jina-embeddings-v2-base-code-q8_0';
const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} line ${i + 1}`).join('\n') + '\n';

/** A unit vector in 4 dimensions pointing mostly along axis `axis`. */
function unit(values) {
  const n = Math.hypot(...values);
  return Float32Array.from(values.map((v) => v / n));
}

function insertChunk(db, { blobSha, path, startLine, endLine, vector, modelId = MODEL, kind = 'function', name = null }) {
  return Number(
    db
      .prepare(
        `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(blobSha, path, startLine, endLine, name, kind, modelId, vector.length, encodeVector(vector)).lastInsertRowid,
  );
}

describe('ai/semanticRetrieval', () => {
  let t;
  let db;
  const PAY = 'src/billing/payments.js';
  const MAIL = 'src/mail/send.js';
  const OLD = 'src/old.js';

  beforeEach(() => {
    clearVectorCache();
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: [
      { path: PAY, content: lines(60, 'pay') },
      { path: MAIL, content: lines(30, 'mail') },
    ] });
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: OLD, content: lines(10, 'old') }] });
    // payments: retry logic at 10-20, charge at 30-40; mail: 1-15
    insertChunk(db, { blobSha: sha(COMMIT_A, PAY), path: PAY, startLine: 10, endLine: 20, vector: unit([1, 0.1, 0, 0]), name: 'scheduleChargeAttempt' });
    insertChunk(db, { blobSha: sha(COMMIT_A, PAY), path: PAY, startLine: 30, endLine: 40, vector: unit([0.6, 0.8, 0, 0]) });
    insertChunk(db, { blobSha: sha(COMMIT_A, MAIL), path: MAIL, startLine: 1, endLine: 15, vector: unit([0, 0, 1, 0]) });
    // Another snapshot's blob, and the same blob embedded by another model: never searched.
    insertChunk(db, { blobSha: sha(COMMIT_B, OLD), path: OLD, startLine: 1, endLine: 10, vector: unit([1, 0, 0, 0]) });
    insertChunk(db, { blobSha: sha(COMMIT_A, MAIL), path: MAIL, startLine: 1, endLine: 15, vector: unit([1, 0, 0, 0]), modelId: 'other-model' });
  });
  afterEach(() => t.cleanup());

  const embedFor = (vec) => vi.fn(async (texts) => texts.map(() => vec));

  it('names the three retrieval modes', () => {
    expect(RETRIEVAL_MODES).toEqual(['lexical', 'semantic', 'hybrid']);
    expect(RRF_K).toBe(60);
  });

  describe('vectorSearch', () => {
    it('embeds the question once and returns the top-k chunks of the current snapshot by cosine', async () => {
      const embed = embedFor(unit([1, 0, 0, 0]));
      const r = await vectorSearch(db, { question: 'where do we retry failed payments?', commitSha: COMMIT_A, embed, modelId: MODEL, topK: 2 });
      expect(embed).toHaveBeenCalledTimes(1);
      expect(embed).toHaveBeenCalledWith(['where do we retry failed payments?']);
      expect(r.hits).toHaveLength(2);
      expect(r.hits.map((h) => [h.path, h.startLine, h.endLine])).toEqual([
        [PAY, 10, 20],
        [PAY, 30, 40],
      ]);
      expect(r.hits[0]).toMatchObject({ blobSha: sha(COMMIT_A, PAY), symbolName: 'scheduleChargeAttempt' });
      expect(r.hits[0].score).toBeGreaterThan(r.hits[1].score);
      expect(r.hits[0].score).toBeCloseTo(0.995, 2);
    });

    it("never returns another snapshot's blobs or another model's vectors", async () => {
      const r = await vectorSearch(db, { question: 'q', commitSha: COMMIT_A, embed: embedFor(unit([1, 0, 0, 0])), modelId: MODEL, topK: 10 });
      expect(r.hits.map((h) => h.path)).not.toContain(OLD);
      expect(r.hits).toHaveLength(3);
      const mail = r.hits.find((h) => h.path === MAIL);
      expect(mail.score).toBeCloseTo(0, 5);
    });

    it('restricts to a scoped file, or boosts it first', async () => {
      const embed = embedFor(unit([1, 0, 0, 0]));
      const restricted = await vectorSearch(db, { question: 'q', commitSha: COMMIT_A, embed, modelId: MODEL, topK: 10, scope: { path: MAIL, mode: 'restrict' } });
      expect(restricted.hits.map((h) => h.path)).toEqual([MAIL]);
      const boosted = await vectorSearch(db, { question: 'q', commitSha: COMMIT_A, embed, modelId: MODEL, topK: 10, scope: { path: MAIL } });
      expect(boosted.hits[0].path).toBe(MAIL);
    });

    it('sees chunks embedded after a first search of the same snapshot', async () => {
      const embed = embedFor(unit([0, 0, 0, 1]));
      const first = await vectorSearch(db, { question: 'q', commitSha: COMMIT_A, embed, modelId: MODEL, topK: 1 });
      expect(first.hits[0].score).toBeCloseTo(0, 5);
      insertChunk(db, { blobSha: sha(COMMIT_A, MAIL), path: MAIL, startLine: 16, endLine: 30, vector: unit([0, 0, 0, 1]) });
      const second = await vectorSearch(db, { question: 'q', commitSha: COMMIT_A, embed, modelId: MODEL, topK: 1 });
      expect(second.hits[0]).toMatchObject({ path: MAIL, startLine: 16 });
    });
  });

  describe('semanticStatus', () => {
    it('is unavailable without an embed function or model id (no model), or without vectors for the snapshot', () => {
      expect(semanticStatus(db, { commitSha: COMMIT_A, semantic: null })).toMatchObject({ available: false, reason: 'no_model' });
      expect(semanticStatus(db, { commitSha: COMMIT_A, semantic: { embed: vi.fn(), modelId: null } })).toMatchObject({ available: false, reason: 'no_model' });
      expect(semanticStatus(db, { commitSha: COMMIT_A, semantic: { modelId: MODEL } })).toMatchObject({ available: false, reason: 'no_model' });
      expect(semanticStatus(db, { commitSha: COMMIT_A, semantic: { embed: vi.fn(), modelId: 'unused-model' } })).toMatchObject({ available: false, reason: 'no_vectors' });
      expect(semanticStatus(db, { commitSha: COMMIT_A, semantic: { embed: vi.fn(), modelId: MODEL } })).toMatchObject({ available: true, reason: null, chunks: 3 });
    });
  });

  describe('semanticRetrieve', () => {
    it("produces snippets tagged leg='semantic' with the chunk's lines as text", async () => {
      const r = await semanticRetrieve(db, { question: 'q', commitSha: COMMIT_A, embed: embedFor(unit([1, 0, 0, 0])), modelId: MODEL, topK: 2 });
      expect(r.matches).toBe(2);
      expect(r.snippets).toHaveLength(2);
      for (const s of r.snippets) {
        expect(s.leg).toBe('semantic');
        expect(s.legs).toEqual(['semantic']);
      }
      expect(r.snippets[0]).toMatchObject({ path: PAY, blobSha: sha(COMMIT_A, PAY), startLine: 10, endLine: 20 });
      expect(r.snippets[0].text.split('\n')).toHaveLength(11);
      expect(r.snippets[0].text.startsWith('pay line 10')).toBe(true);
      expect(r.snippets[0].text.endsWith('pay line 20')).toBe(true);
    });
  });

  describe('fuseSnippets (reciprocal-rank fusion)', () => {
    const snip = (path, startLine, endLine, leg, score = 1) => ({
      path,
      blobSha: sha(COMMIT_A, path),
      startLine,
      endLine,
      text: lines(60, path === PAY ? 'pay' : 'mail').split('\n').slice(startLine - 1, endLine).join('\n'),
      score,
      source: leg === 'semantic' ? 'vector' : 'fts',
      leg,
      legs: [leg],
    });

    it('ranks by summed 1/(60 + rank) across legs; a snippet in both legs comes first', () => {
      const lexical = [snip(MAIL, 20, 25, 'lexical'), snip(PAY, 50, 55, 'lexical')];
      const semantic = [snip(PAY, 10, 20, 'semantic'), snip(PAY, 50, 55, 'semantic')];
      const r = fuseSnippets(db, [
        { leg: 'semantic', snippets: semantic },
        { leg: 'lexical', snippets: lexical },
      ], { tokenBudget: 3000 });
      expect(r.snippets.map((s) => [s.path, s.startLine])).toEqual([
        [PAY, 50],
        [PAY, 10],
        [MAIL, 20],
      ]);
      expect(r.snippets[0].score).toBeCloseTo(1 / 62 + 1 / 62, 8);
      // Semantic rank 1 and lexical rank 1 tie: the semantic list goes first (SEMRET-001 note).
      expect(r.snippets[1].leg).toBe('semantic');
      expect(r.snippets[2].leg).toBe('lexical');
    });

    it('merges duplicate or overlapping ranges in one file into one snippet that keeps both leg tags', () => {
      const r = fuseSnippets(db, [
        { leg: 'semantic', snippets: [snip(PAY, 10, 20, 'semantic')] },
        { leg: 'lexical', snippets: [snip(PAY, 15, 25, 'lexical'), snip(MAIL, 1, 5, 'lexical'), snip(MAIL, 1, 5, 'lexical')] },
      ], { tokenBudget: 3000 });
      const pay = r.snippets.filter((s) => s.path === PAY);
      expect(pay).toHaveLength(1);
      expect(pay[0]).toMatchObject({ startLine: 10, endLine: 25, leg: 'lexical+semantic' });
      expect(pay[0].legs).toEqual(['lexical', 'semantic']);
      expect(pay[0].text.split('\n')).toHaveLength(16);
      expect(pay[0].text.startsWith('pay line 10')).toBe(true);
      expect(pay[0].text.endsWith('pay line 25')).toBe(true);
      const mail = r.snippets.filter((s) => s.path === MAIL);
      expect(mail).toHaveLength(1);
      expect(mail[0].legs).toEqual(['lexical']);
    });

    it('packs the fused list into the snippet budget', () => {
      const semantic = [snip(PAY, 1, 30, 'semantic'), snip(PAY, 40, 60, 'semantic')];
      const lexical = [snip(MAIL, 1, 30, 'lexical')];
      const all = fuseSnippets(db, [{ leg: 'semantic', snippets: semantic }, { leg: 'lexical', snippets: lexical }], { tokenBudget: 100000 });
      const budget = Math.floor(all.tokensUsed / 2);
      const r = fuseSnippets(db, [{ leg: 'semantic', snippets: semantic }, { leg: 'lexical', snippets: lexical }], { tokenBudget: budget });
      expect(r.tokensUsed).toBeLessThanOrEqual(budget);
      expect(r.snippets.length).toBeLessThan(all.snippets.length + 1);
      expect(r.filesRead).toBe(new Set(r.snippets.map((s) => s.path)).size);
      expect(r.linesRead).toBe(r.snippets.reduce((n, s) => n + s.endLine - s.startLine + 1, 0));
    });
  });
});
