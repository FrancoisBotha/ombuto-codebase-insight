// SEMRET-004 (epic 16 FR-101, NFR-029): the optional "Embed code" stage. It
// runs after Transform, is skipped (with the reason in the stage status) while
// "Semantic search" is off or no embedding model is downloaded, chunks every
// included text blob (SEMRET-003), sends the chunks in batches through the
// worker's AI request path to the inference host's embed message (SEMRET-002)
// and stores one vector per chunk. Embedding is keyed by blob SHA and model id,
// so unchanged blobs are never embedded again. Progress is per chunk; a
// failure fails the stage, never the run.
//
// The embed function is a stub (ctx.requestAi); no model is loaded.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { decodeVector } from '../../../src/shared/vectorBlob.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { attachWorker } from '../../../src/worker/pipeline.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import {
  createEmbedCodeStage,
  embedCodeStage,
  EMBED_CODE_STAGE_ID,
  EMBED_REQUEST_KIND,
  SEMANTIC_SEARCH_OFF_REASON,
  NO_EMBEDDING_MODEL_REASON,
} from '../../../src/worker/stages/embedCode.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';
import { repoId as repoIdOf } from '../../../src/shared/db/insightDb.js';

const DIM = 4;
const MODEL = Object.freeze({ id: 'test-embed-v1', dimensions: DIM });

const lines = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix} line ${i + 1};`).join('\n') + '\n';

// a.js: 5 lines -> 1 line-window chunk. b.js: 60 lines -> 2 windows ([1,40], [31,60]).
const A_V1 = { path: 'a.js', content: lines(5, 'const a'), sha: fakeBlobSha('a-v1') };
const B_V1 = { path: 'b.js', content: lines(60, 'const b'), sha: fakeBlobSha('b-v1') };
const B_V2 = { path: 'b.js', content: lines(60, 'let b2'), sha: fakeBlobSha('b-v2') };
const LOGO = { path: 'logo.png', binary: true, sha: fakeBlobSha('logo') };

/** A stub embed: records each request and answers DIM-long vectors. */
function stubEmbed({ failOnCall = null, reject = false } = {}) {
  const calls = [];
  const requestAi = vi.fn(async (payload) => {
    calls.push(payload);
    if (failOnCall !== null && calls.length === failOnCall) {
      if (reject) throw new Error('inference host crashed');
      return { ok: false, error: 'inference host crashed' };
    }
    return { ok: true, vectors: payload.texts.map((_, i) => Array.from({ length: DIM }, (_, d) => (i + 1) * 0.1 + d)) };
  });
  return { requestAi, calls, texts: () => calls.flatMap((c) => c.texts) };
}

describe('Embed code stage', () => {
  let h;
  beforeEach(() => {
    h = makeTempDb();
  });
  afterEach(() => h.cleanup());

  const seed = (commitSha, files) => seedCommit(h.db, { commitSha, files, runStatus: null });

  function run({ commitSha = COMMIT_A, stages = [createEmbedCodeStage({ batchSize: 2 })], requestAi, ...startRun } = {}) {
    const events = [];
    const out = runPipeline({
      db: h.db,
      stages,
      post: (e) => events.push(e),
      requestAi,
      retention: false,
      startRun: { repoPath: h.repoPath, repoId: 'r1', headSha: commitSha, semanticSearch: true, embeddingModel: MODEL, ...startRun },
    });
    return Promise.resolve(out).then((result) => ({ result, events }));
  }

  const chunkRows = () =>
    h.db.prepare('SELECT blob_sha, path, start_line, end_line, model_id, dimensions, vector FROM raw_code_chunk ORDER BY path, start_line').all();
  const stageRow = (runId) => h.db.prepare('SELECT status, error, rows_written FROM pipeline_stage WHERE run_id = ? AND stage = ?').get(runId, EMBED_CODE_STAGE_ID);

  describe('registration', () => {
    it("is registered as 'Embed code', last: after Transform and after the report is ready (NFR-029), async and optional", () => {
      const ids = STAGES.map((s) => s.id);
      expect(EMBED_CODE_STAGE_ID).toBe('embed_code');
      expect(ids.indexOf('embed_code')).toBeGreaterThan(ids.indexOf('transform'));
      // NFR-029: embedding blocks neither the report (load_reporting builds
      // report_*) nor Ask (unlocked by ai_enrichment), so it runs after both.
      expect(ids.indexOf('embed_code')).toBeGreaterThan(ids.indexOf('load_reporting'));
      expect(ids.indexOf('embed_code')).toBeGreaterThan(ids.indexOf('ai_enrichment'));
      expect(ids.at(-1)).toBe('embed_code');
      expect(embedCodeStage).toMatchObject({ id: 'embed_code', label: 'Embed code', async: true, optional: true });
      expect(STAGES.find((s) => s.id === 'embed_code')).toBe(embedCodeStage);
    });
  });

  describe('skip', () => {
    it("is skipped with 'Semantic search is off' when the setting is off (the default), with no embed call", async () => {
      seed(COMMIT_A, [A_V1]);
      const embed = stubEmbed();
      const { result, events } = await run({ requestAi: embed.requestAi, semanticSearch: undefined });
      expect(SEMANTIC_SEARCH_OFF_REASON).toBe('Semantic search is off');
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_SKIPPED)).toMatchObject({ stage: 'embed_code', reason: 'Semantic search is off' });
      expect(stageRow(result.runId)).toMatchObject({ status: 'skipped', error: 'Semantic search is off' });
      expect(result.status).toBe('done');
      expect(embed.requestAi).not.toHaveBeenCalled();
      expect(chunkRows()).toHaveLength(0);
    });

    it("is skipped with 'Embedding model not downloaded' when no model is ready", async () => {
      seed(COMMIT_A, [A_V1]);
      const embed = stubEmbed();
      const { result, events } = await run({ requestAi: embed.requestAi, embeddingModel: null });
      expect(NO_EMBEDDING_MODEL_REASON).toBe('Embedding model not downloaded');
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_SKIPPED)).toMatchObject({ stage: 'embed_code', reason: 'Embedding model not downloaded' });
      expect(stageRow(result.runId)).toMatchObject({ status: 'skipped', error: 'Embedding model not downloaded' });
      expect(embed.requestAi).not.toHaveBeenCalled();
    });

    it('says semantic search is off first when both conditions hold', async () => {
      seed(COMMIT_A, [A_V1]);
      const { result } = await run({ requestAi: stubEmbed().requestAi, semanticSearch: false, embeddingModel: null });
      expect(stageRow(result.runId)).toMatchObject({ status: 'skipped', error: 'Semantic search is off' });
    });
  });

  describe('embedding', () => {
    it('chunks every included text blob, sends batches to embed and stores one vector per chunk', async () => {
      seed(COMMIT_A, [A_V1, B_V1, LOGO]);
      const embed = stubEmbed();
      const { result, events } = await run({ requestAi: embed.requestAi });

      // 3 chunks in batches of 2 -> 2 embed requests.
      expect(embed.calls).toHaveLength(2);
      expect(embed.calls.every((c) => c.kind === EMBED_REQUEST_KIND && c.kind === 'embed')).toBe(true);
      expect(embed.calls.map((c) => c.texts.length)).toEqual([2, 1]);
      expect(embed.texts().every((t) => /^(a|b)\.js\n/.test(t))).toBe(true);

      const rows = chunkRows();
      expect(rows.map((r) => [r.path, r.start_line, r.end_line])).toEqual([
        ['a.js', 1, 5],
        ['b.js', 1, 40],
        ['b.js', 31, 60],
      ]);
      for (const r of rows) {
        expect(r).toMatchObject({ model_id: MODEL.id, dimensions: DIM });
        expect(decodeVector(r.vector, DIM)).toHaveLength(DIM);
      }
      expect(rows.find((r) => r.path === 'a.js').blob_sha).toBe(A_V1.sha);

      expect(result.status).toBe('done');
      expect(stageRow(result.runId)).toMatchObject({ status: 'done', rows_written: 3 });
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED && e.stage === 'embed_code')).toMatchObject({ rowsWritten: 3 });
    });

    it('stores the vectors main answered, in chunk order', async () => {
      seed(COMMIT_A, [A_V1]);
      const embed = stubEmbed();
      await run({ requestAi: embed.requestAi });
      const [row] = chunkRows();
      expect(Array.from(decodeVector(row.vector, DIM))).toEqual(Array.from(Float32Array.from([0.1, 1.1, 2.1, 3.1])));
    });
  });

  describe('incremental (blob-keyed)', () => {
    it('re-analysis after changing one file re-embeds only that blob', async () => {
      seed(COMMIT_A, [A_V1, B_V1]);
      const first = stubEmbed();
      await run({ requestAi: first.requestAi });
      expect(first.calls).toHaveLength(2);

      seed(COMMIT_B, [A_V1, B_V2]);
      const second = stubEmbed();
      const { result } = await run({ commitSha: COMMIT_B, requestAi: second.requestAi });

      // Only b.js changed: its 2 chunks go in one batch of 2.
      expect(second.requestAi).toHaveBeenCalledTimes(1);
      expect(second.texts()).toHaveLength(2);
      expect(second.texts().every((t) => t.startsWith('b.js\n') && t.includes('let b2'))).toBe(true);
      expect(stageRow(result.runId)).toMatchObject({ status: 'done', rows_written: 2 });
      const byBlob = (sha) => chunkRows().filter((r) => r.blob_sha === sha).length;
      expect(byBlob(A_V1.sha)).toBe(1);
      expect(byBlob(B_V2.sha)).toBe(2);
    });

    it('re-analysis with no changed blobs makes zero embed calls', async () => {
      seed(COMMIT_A, [A_V1, B_V1]);
      await run({ requestAi: stubEmbed().requestAi });
      const before = chunkRows().length;

      const again = stubEmbed();
      const { result } = await run({ requestAi: again.requestAi });
      expect(again.requestAi).toHaveBeenCalledTimes(0);
      expect(stageRow(result.runId)).toMatchObject({ status: 'done', rows_written: 0 });
      expect(chunkRows()).toHaveLength(before);
    });

    it('a different model id embeds the blobs again', async () => {
      seed(COMMIT_A, [A_V1]);
      await run({ requestAi: stubEmbed().requestAi });
      const other = stubEmbed();
      await run({ requestAi: other.requestAi, embeddingModel: { id: 'other-model', dimensions: DIM } });
      expect(other.requestAi).toHaveBeenCalledTimes(1);
      expect(new Set(chunkRows().map((r) => r.model_id))).toEqual(new Set([MODEL.id, 'other-model']));
    });
  });

  describe('progress', () => {
    it('emits per-chunk STAGE_PROGRESS events on the Indexing channel', async () => {
      seed(COMMIT_A, [A_V1, B_V1]);
      const { events } = await run({ requestAi: stubEmbed().requestAi });
      const progress = events.filter((e) => e.type === WORKER_MSG.STAGE_PROGRESS && e.stage === 'embed_code');
      expect(progress.every((e) => e.unit === 'chunks' && e.total === 3 && e.label === 'Embed code')).toBe(true);
      const dones = progress.map((e) => e.done);
      for (const n of [1, 2, 3]) expect(dones).toContain(n);
      expect(dones.at(-1)).toBe(3);
      expect(dones).toEqual([...dones].sort((x, y) => x - y));
    });
  });

  describe('failure isolation', () => {
    const after = () => ({ id: 'load_reporting', label: 'Load reporting', run: vi.fn(() => 0) });

    it('an embed error fails the stage, and the run still completes', async () => {
      seed(COMMIT_A, [A_V1, B_V1]);
      const next = after();
      const { result, events } = await run({
        stages: [createEmbedCodeStage({ batchSize: 2 }), next],
        requestAi: stubEmbed({ failOnCall: 1 }).requestAi,
      });
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_FAILED)).toMatchObject({ stage: 'embed_code' });
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_FAILED).error).toContain('inference host crashed');
      expect(stageRow(result.runId).status).toBe('failed');
      expect(result.status).toBe('done');
      expect(events.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
      expect(next.run).toHaveBeenCalledTimes(1);
      expect(h.db.prepare('SELECT status FROM pipeline_run WHERE id = ?').get(result.runId).status).toBe('done');
    });

    it('a rejected request fails the stage, not the run', async () => {
      seed(COMMIT_A, [A_V1]);
      const { result } = await run({ requestAi: stubEmbed({ failOnCall: 1, reject: true }).requestAi });
      expect(stageRow(result.runId)).toMatchObject({ status: 'failed' });
      expect(result.status).toBe('done');
    });

    it('keeps blobs fully embedded before the failure and re-embeds a half-done blob next time', async () => {
      // a.js (1 chunk) + b.js chunk 1 in batch 1; b.js chunk 2 in batch 2, which fails.
      seed(COMMIT_A, [A_V1, B_V1]);
      const { result } = await run({ requestAi: stubEmbed({ failOnCall: 2 }).requestAi });
      expect(stageRow(result.runId).status).toBe('failed');
      expect(chunkRows().map((r) => r.path)).toEqual(['a.js']);

      const retry = stubEmbed();
      await run({ requestAi: retry.requestAi });
      expect(retry.texts()).toHaveLength(2);
      expect(retry.texts().every((t) => t.startsWith('b.js\n'))).toBe(true);
      expect(chunkRows()).toHaveLength(3);
    });

    it('a vector of the wrong dimension fails the stage and stores nothing for that blob', async () => {
      seed(COMMIT_A, [A_V1]);
      const requestAi = async (p) => ({ ok: true, vectors: p.texts.map(() => [1, 2]) });
      const { result, events } = await run({ requestAi });
      expect(stageRow(result.runId).status).toBe('failed');
      expect(events.find((e) => e.type === WORKER_MSG.STAGE_FAILED).error).toMatch(/dimension/i);
      expect(chunkRows()).toHaveLength(0);
      expect(result.status).toBe('done');
    });
  });

  describe('worker message loop', () => {
    class FakePort extends EventEmitter {
      constructor() {
        super();
        this.posted = [];
      }
      postMessage(msg) {
        this.posted.push(msg);
      }
    }

    it('passes semanticSearch and embeddingModel from START_RUN to the stage', () => {
      const seen = [];
      const port = new FakePort();
      attachWorker(port, { stages: [{ id: 'embed_code', label: 'Embed code', run: (ctx) => (seen.push(ctx), 0) }] });
      h.db.close();
      port.emit('message', {
        data: {
          type: WORKER_MSG.START_RUN,
          repoPath: h.repoPath,
          repoId: repoIdOf(h.repoPath),
          userDataDir: h.userDataPath,
          headSha: COMMIT_A,
          semanticSearch: true,
          embeddingModel: MODEL,
        },
      });
      expect(port.posted.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
      expect(seen[0].semanticSearch).toBe(true);
      expect(seen[0].embeddingModel).toEqual(MODEL);
    });

    it('defaults to semantic search off and no model when START_RUN leaves them out', () => {
      const seen = [];
      const port = new FakePort();
      attachWorker(port, { stages: [{ id: 'embed_code', label: 'Embed code', run: (ctx) => (seen.push(ctx), 0) }] });
      h.db.close();
      port.emit('message', {
        data: { type: WORKER_MSG.START_RUN, repoPath: h.repoPath, repoId: repoIdOf(h.repoPath), userDataDir: h.userDataPath, headSha: COMMIT_A },
      });
      expect(seen[0].semanticSearch).toBe(false);
      expect(seen[0].embeddingModel).toBeNull();
    });
  });
});
