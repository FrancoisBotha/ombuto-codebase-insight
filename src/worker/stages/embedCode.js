// Stage "Embed code" (optional; epic 16 FR-101, NFR-029, SEMRET-004). Runs
// after Transform, as the last stage: NFR-029 says embedding runs after the
// report is ready and blocks neither the report (load_reporting) nor Ask
// (ai_enrichment), so every other stage finishes first. Chunks every included text blob of the commit (SEMRET-003,
// src/worker/embed/chunker.js), sends the chunk texts in batches to main as
// AI requests of kind 'embed' (ctx.requestAi; main hands each batch to the
// inference host's embed message, SEMRET-002, see src/main/ai/embedRequests.js)
// and stores one vector per chunk in raw_code_chunk.
//
// - Skipped, with the reason in pipeline_stage.error and on STAGE_SKIPPED,
//   while "Semantic search" is off (the default) or no embedding model is
//   downloaded (startRun.embeddingModel is null). Off is reported first.
// - Incremental by blob SHA and model id (epic 14's rule): a blob that already
//   has raw_code_chunk rows for the run's model is not chunked or embedded
//   again, so a run with no changed blobs makes no embed request. A blob's
//   rows are written in one transaction once all its chunks have vectors, so
//   a failure part-way through a blob leaves nothing for it and the next run
//   embeds it again.
// - Progress: one STAGE_PROGRESS per embedded chunk (unit 'chunks').
// - The stage is `async` (it awaits main) and `optional`: an embed error, a
//   wrong-sized vector or any throw marks the stage failed and the run goes on.
import { encodeVector } from '../../shared/vectorBlob.js';
import { chunkCommit, embedText } from '../embed/chunker.js';

export const EMBED_CODE_STAGE_ID = 'embed_code';

/** The worker AI_REQUEST kind main answers with vectors (src/main/ai/embedRequests.js). */
export const EMBED_REQUEST_KIND = 'embed';

export const SEMANTIC_SEARCH_OFF_REASON = 'Semantic search is off';
export const NO_EMBEDDING_MODEL_REASON = 'Embedding model not downloaded';
export const NO_EMBED_SERVICE_REASON = 'The embedding service is not connected to the pipeline';

/** Chunks per embed request. */
export const EMBED_BATCH_SIZE = 16;

const PROGRESS_UNIT = 'chunks';

function isModelRef(model) {
  return (
    !!model &&
    typeof model === 'object' &&
    typeof model.id === 'string' &&
    model.id !== '' &&
    Number.isSafeInteger(model.dimensions) &&
    model.dimensions > 0
  );
}

function requestError(answer) {
  return typeof answer?.error === 'string' && answer.error !== '' ? answer.error : 'no answer';
}

async function embedChunks(ctx, chunks, model, batchSize) {
  const { db } = ctx;
  const total = chunks.length;
  const del = db.prepare('DELETE FROM raw_code_chunk WHERE blob_sha = ? AND model_id = ?');
  const ins = db.prepare(
    `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
     VALUES (@blobSha, @path, @startLine, @endLine, @symbolName, @chunkKind, @modelId, @dimensions, @vector)`,
  );
  const writeBlob = db.transaction((blobSha, items) => {
    del.run(blobSha, model.id);
    for (const { chunk, vector } of items) {
      ins.run({
        blobSha,
        path: chunk.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        symbolName: chunk.symbolName ?? null,
        chunkKind: chunk.chunkKind,
        modelId: model.id,
        dimensions: model.dimensions,
        vector: encodeVector(vector),
      });
    }
  });

  let written = 0;
  let blobs = 0;
  /** Embedded chunks whose blob is not written yet; chunks arrive grouped by blob. */
  let pending = [];
  const flush = (keepBlobSha) => {
    const keep = [];
    const byBlob = new Map();
    for (const item of pending) {
      if (item.chunk.blobSha === keepBlobSha) keep.push(item);
      else {
        if (!byBlob.has(item.chunk.blobSha)) byBlob.set(item.chunk.blobSha, []);
        byBlob.get(item.chunk.blobSha).push(item);
      }
    }
    for (const [blobSha, items] of byBlob) {
      writeBlob(blobSha, items);
      written += items.length;
      blobs++;
    }
    pending = keep;
  };

  ctx.progress({ done: 0, total, unit: PROGRESS_UNIT, message: null });
  let done = 0;
  for (let start = 0; start < total; start += batchSize) {
    const batch = chunks.slice(start, start + batchSize);
    const answer = await ctx.requestAi({ kind: EMBED_REQUEST_KIND, modelId: model.id, texts: batch.map(embedText) });
    if (answer?.ok !== true) throw new Error(`Embedding failed: ${requestError(answer)}`);
    const vectors = answer.vectors;
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new Error(`Embedding failed: expected ${batch.length} vectors, got ${Array.isArray(vectors) ? vectors.length : 'none'}`);
    }
    batch.forEach((chunk, k) => {
      const vector = vectors[k];
      if (!vector || vector.length !== model.dimensions) {
        throw new Error(
          `Embedding failed: a vector for ${chunk.path} has ${vector?.length ?? 0} values, expected dimension ${model.dimensions}`,
        );
      }
      pending.push({ chunk, vector });
      done++;
      ctx.progress({ done, total, unit: PROGRESS_UNIT, message: chunk.path });
    });
    // Every blob before the next unembedded chunk's is complete.
    flush(chunks[start + batchSize]?.blobSha ?? null);
  }
  flush(null);
  return { rowsWritten: written, stats: { chunks: total, blobs } };
}

/**
 * @param {{batchSize?: number}} [options]
 */
export function createEmbedCodeStage({ batchSize = EMBED_BATCH_SIZE } = {}) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new TypeError('embed code stage: batchSize must be a positive integer');
  return Object.freeze({
    id: EMBED_CODE_STAGE_ID,
    label: 'Embed code',
    async: true,
    optional: true,
    run(ctx) {
      if (ctx.semanticSearch !== true) return { skipped: SEMANTIC_SEARCH_OFF_REASON };
      if (!isModelRef(ctx.embeddingModel)) return { skipped: NO_EMBEDDING_MODEL_REASON };
      if (typeof ctx.requestAi !== 'function') return { skipped: NO_EMBED_SERVICE_REASON };
      const model = ctx.embeddingModel;
      const chunks = chunkCommit(ctx.db, { commitSha: ctx.commitSha, isExcluded: ctx.isExcluded, modelId: model.id });
      // Nothing new to embed: done synchronously, with no request.
      if (chunks.length === 0) return { rowsWritten: 0, stats: { chunks: 0, blobs: 0 } };
      return embedChunks(ctx, chunks, model, batchSize);
    },
  });
}

export const embedCodeStage = createEmbedCodeStage();
