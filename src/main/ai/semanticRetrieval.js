// Semantic retrieval for Ask (epic 16 SEMRET-005, FR-102): the vector leg
// next to the lexical one in ./retrieval.js, and reciprocal-rank fusion of the
// two.
//
//   1. The question is embedded with the embedding model (inferenceClient.embed,
//      run in the inference host; NFR-030: nothing leaves the machine).
//   2. Brute-force cosine over raw_code_chunk vectors for the current
//      snapshot's blobs and the embedding model's id (the SEMRET-001 decision:
//      no sqlite-vec). The matrix is read once per snapshot and model and
//      cached; the cache is dropped when chunks are added or removed (the
//      "Embed code" stage runs after the report is ready, so vectors can
//      arrive while the same commit is open).
//   3. The top-k chunks become snippets tagged leg='semantic'.
//   4. Fusion: each leg's ranked list contributes 1 / (RRF_K + rank) per
//      snippet. Duplicate or overlapping line ranges in one file merge into one
//      snippet that keeps every leg tag. On equal scores the semantic list goes
//      first (SEMRET-001 note). The fused list is packed into the same snippet
//      budget as the lexical leg (applyBudget, sized by ./snippetBudget.js).
//
// Read-only: reads raw_code_chunk, raw_tree_entry and raw_blob_content.
import { decodeVector } from '../../shared/vectorBlob.js';
import { applyBudget, splitLines } from './retrieval.js';

/** Ask retrieval modes (FR-102, FR-104). */
export const RETRIEVAL_MODES = Object.freeze(['lexical', 'semantic', 'hybrid']);
export const DEFAULT_RETRIEVAL_MODE = 'lexical';

/** Snippet leg tags, in the order merged snippets list them. */
export const LEGS = Object.freeze(['lexical', 'semantic']);

/** The reciprocal-rank fusion constant (c = 60, as measured in SEMRET-001). */
export const RRF_K = 60;

/** Chunks the semantic leg takes from the vector search. */
export const SEMANTIC_TOP_K = 20;

/** Added to a scoped file's cosine in boost mode: above any unscoped score (cosine ≤ 1). */
const SCOPE_BOOST = 2;

/** Why semantic retrieval is not used for a question. */
export const SEMANTIC_UNAVAILABLE = Object.freeze({
  no_model: "Semantic search isn't available: no embedding model is downloaded. Searching by words (Lexical) instead.",
  no_vectors: "Semantic search isn't available: this snapshot has not been embedded yet. Searching by words (Lexical) instead.",
  embed_failed: 'Semantic search failed: the question could not be embedded. Searching by words (Lexical) instead.',
});

export function isRetrievalMode(mode) {
  return RETRIEVAL_MODES.includes(mode);
}

const CHUNKS_IN_SNAPSHOT = `FROM raw_code_chunk k
  WHERE k.model_id = @modelId
    AND k.blob_sha IN (SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = @commitSha)`;

function chunkSignature(db, commitSha, modelId) {
  const row = db.prepare(`SELECT COUNT(*) AS count, MAX(k.id) AS maxId ${CHUNKS_IN_SNAPSHOT}`).get({ commitSha, modelId });
  return { count: row?.count ?? 0, maxId: row?.maxId ?? null };
}

/**
 * How many vectors this snapshot has for the embedding model (the Ask mode
 * availability, SEMRET-006). Read-only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, modelId: string}} opts
 */
export function countSnapshotVectors(db, { commitSha, modelId } = {}) {
  if (typeof commitSha !== 'string' || typeof modelId !== 'string' || modelId === '') return 0;
  return chunkSignature(db, commitSha, modelId).count;
}

/**
 * Whether the semantic leg can run for this snapshot.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, semantic?: {embed?: Function, modelId?: string|null} | null}} opts
 * @returns {{available: boolean, reason: null|'no_model'|'no_vectors', chunks: number}}
 */
export function semanticStatus(db, { commitSha, semantic } = {}) {
  const modelId = semantic?.modelId;
  if (typeof semantic?.embed !== 'function' || typeof modelId !== 'string' || modelId === '') {
    return { available: false, reason: 'no_model', chunks: 0 };
  }
  const { count } = chunkSignature(db, commitSha, modelId);
  if (!count) return { available: false, reason: 'no_vectors', chunks: 0 };
  return { available: true, reason: null, chunks: count };
}

// --- the vector index (one per database file, snapshot and model) ------------------

const MAX_CACHED_INDEXES = 2;
const fileCache = new Map(); // db file name -> Map(key -> index); Ask opens a new connection per question
const memoryCache = new WeakMap(); // in-memory databases, per connection

function cacheFor(db) {
  const name = typeof db.name === 'string' ? db.name : '';
  if (name === '' || name === ':memory:') {
    if (!memoryCache.has(db)) memoryCache.set(db, new Map());
    return memoryCache.get(db);
  }
  if (!fileCache.has(name)) fileCache.set(name, new Map());
  return fileCache.get(name);
}

/** Drops every cached vector matrix (tests; a repo's database was deleted). */
export function clearVectorCache() {
  fileCache.clear();
}

function buildIndex(db, commitSha, modelId, signature) {
  const rows = db
    .prepare(
      `SELECT k.id, k.blob_sha AS blobSha, k.start_line AS startLine, k.end_line AS endLine,
              k.symbol_name AS symbolName, k.chunk_kind AS chunkKind, k.dimensions, k.vector,
              COALESCE(
                (SELECT t.path FROM raw_tree_entry t WHERE t.commit_sha = @commitSha AND t.blob_sha = k.blob_sha AND t.path = k.path),
                (SELECT MIN(t.path) FROM raw_tree_entry t WHERE t.commit_sha = @commitSha AND t.blob_sha = k.blob_sha)
              ) AS path
       ${CHUNKS_IN_SNAPSHOT}
       ORDER BY k.id`,
    )
    .all({ commitSha, modelId });
  const dims = rows.length ? rows[0].dimensions : 0;
  const kept = rows.filter((r) => r.dimensions === dims && r.vector?.byteLength === dims * 4);
  const matrix = new Float32Array(kept.length * dims);
  const invNorms = new Float32Array(kept.length);
  const meta = kept.map((r, i) => {
    const v = decodeVector(r.vector, dims);
    matrix.set(v, i * dims);
    let sq = 0;
    for (let d = 0; d < dims; d++) sq += v[d] * v[d];
    invNorms[i] = sq > 0 ? 1 / Math.sqrt(sq) : 0;
    return {
      chunkId: r.id,
      blobSha: r.blobSha,
      path: r.path,
      startLine: r.startLine,
      endLine: r.endLine,
      symbolName: r.symbolName,
      chunkKind: r.chunkKind,
    };
  });
  return { ...signature, dims, matrix, invNorms, meta };
}

function loadIndex(db, commitSha, modelId) {
  const signature = chunkSignature(db, commitSha, modelId);
  const cache = cacheFor(db);
  const key = `${commitSha}\0${modelId}`;
  const hit = cache.get(key);
  if (hit && hit.count === signature.count && hit.maxId === signature.maxId) return hit;
  const index = buildIndex(db, commitSha, modelId, signature);
  cache.delete(key);
  cache.set(key, index);
  while (cache.size > MAX_CACHED_INDEXES) cache.delete(cache.keys().next().value);
  return index;
}

function normalisePath(p) {
  return String(p).replaceAll('\\', '/').replace(/^\.\//, '');
}

/**
 * The top-k raw_code_chunk hits for a question in one snapshot, by cosine
 * similarity to the question's embedding.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} opts
 * @param {string} opts.question
 * @param {string} opts.commitSha
 * @param {(texts: string[]) => Promise<Float32Array[]>} opts.embed  inferenceClient.embed
 * @param {string} opts.modelId          the embedding model's registry id (raw_code_chunk.model_id)
 * @param {number} [opts.topK]
 * @param {{path: string, mode?: 'restrict'|'boost'}} [opts.scope]  Ask About File (default mode: boost)
 * @returns {Promise<{hits: Array<{chunkId: number, blobSha: string, path: string, startLine: number, endLine: number,
 *                                 symbolName: string|null, chunkKind: string, score: number}>, chunks: number}>}
 */
export async function vectorSearch(db, opts = {}) {
  const { question, commitSha, embed, modelId, topK = SEMANTIC_TOP_K, scope } = opts;
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('vectorSearch: commitSha is required');
  if (typeof embed !== 'function') throw new TypeError('vectorSearch: embed is required');
  if (typeof modelId !== 'string' || modelId === '') throw new TypeError('vectorSearch: modelId is required');
  const k = Math.max(1, Math.floor(Number.isFinite(topK) ? topK : SEMANTIC_TOP_K));

  const index = loadIndex(db, commitSha, modelId);
  if (!index.meta.length) return { hits: [], chunks: 0 };

  const [q] = await embed([String(question ?? '')]);
  if (!q || q.length !== index.dims) {
    throw new RangeError(`The question embedding has ${q?.length ?? 0} dimensions; the stored vectors have ${index.dims}.`);
  }
  let qsq = 0;
  for (let d = 0; d < q.length; d++) qsq += q[d] * q[d];
  const qInv = qsq > 0 ? 1 / Math.sqrt(qsq) : 0;

  const scopePath = scope?.path ? normalisePath(scope.path) : null;
  const restrict = Boolean(scopePath) && scope.mode === 'restrict';
  const { dims, matrix, invNorms, meta } = index;

  /** Best first; a later chunk replaces an earlier one only with a strictly higher score. */
  const top = [];
  for (let i = 0; i < meta.length; i++) {
    const inScope = scopePath !== null && meta[i].path === scopePath;
    if (restrict && !inScope) continue;
    let dot = 0;
    const off = i * dims;
    for (let d = 0; d < dims; d++) dot += matrix[off + d] * q[d];
    const score = dot * invNorms[i] * qInv + (inScope && !restrict ? SCOPE_BOOST : 0);
    if (top.length === k && score <= top[k - 1].score) continue;
    let at = top.length;
    while (at > 0 && top[at - 1].score < score) at--;
    top.splice(at, 0, { i, score });
    if (top.length > k) top.pop();
  }
  return { hits: top.map(({ i, score }) => ({ ...meta[i], score })), chunks: meta.length };
}

function loadBlobLines(db, blobShas) {
  const out = new Map();
  if (!blobShas.length) return out;
  const rows = db
    .prepare('SELECT blob_sha AS blobSha, content FROM raw_blob_content WHERE blob_sha IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...new Set(blobShas)]));
  for (const r of rows) out.set(r.blobSha, splitLines(r.content ?? ''));
  return out;
}

/**
 * The semantic leg: vector hits as snippets tagged leg='semantic', best first
 * (not yet packed into the budget; fuseSnippets does that).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Parameters<typeof vectorSearch>[1]} opts
 * @returns {Promise<{snippets: object[], matches: number, chunks: number}>}
 */
export async function semanticRetrieve(db, opts = {}) {
  const { hits, chunks } = await vectorSearch(db, opts);
  const lines = loadBlobLines(db, hits.map((h) => h.blobSha));
  const snippets = [];
  for (const h of hits) {
    const blob = lines.get(h.blobSha);
    if (!blob?.length) continue;
    const startLine = Math.max(1, Math.min(h.startLine, blob.length));
    const endLine = Math.max(startLine, Math.min(h.endLine, blob.length));
    snippets.push({
      path: h.path,
      blobSha: h.blobSha,
      startLine,
      endLine,
      text: blob.slice(startLine - 1, endLine).join('\n'),
      score: Math.round(h.score * 1e6) / 1e6,
      source: 'vector',
      leg: 'semantic',
      legs: ['semantic'],
    });
  }
  return { snippets, matches: hits.length, chunks };
}

const legsOf = (s, fallback) => (Array.isArray(s.legs) && s.legs.length ? s.legs : [s.leg ?? fallback]);
const orderLegs = (legs) => LEGS.filter((l) => legs.has(l)).concat([...legs].filter((l) => !LEGS.includes(l)).sort());

/**
 * Fuses ranked snippet lists by reciprocal-rank fusion and packs the result
 * into the snippet budget. With one list, its own scores and order are kept;
 * overlapping ranges still merge.
 *
 * @param {import('better-sqlite3').Database} db   for the lines of merged ranges
 * @param {Array<{leg: 'lexical'|'semantic', snippets: object[]}>} lists  in tie-break order (semantic first)
 * @param {{tokenBudget: number}} opts
 * @returns {{snippets: object[], tokensUsed: number, filesRead: number, linesRead: number}}
 */
export function fuseSnippets(db, lists, { tokenBudget } = {}) {
  if (!Number.isFinite(tokenBudget) || tokenBudget <= 0) throw new TypeError('fuseSnippets: tokenBudget must be a positive number');
  const fused = lists.length > 1;

  const byFile = new Map();
  lists.forEach((list, li) => {
    (list.snippets ?? []).forEach((s, i) => {
      const key = `${s.blobSha}\0${s.path}`;
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push({ s, leg: list.leg, li, rank: i + 1, rrf: 1 / (RRF_K + i + 1) });
    });
  });

  const groups = [];
  for (const parts of byFile.values()) {
    parts.sort((a, b) => a.s.startLine - b.s.startLine || a.s.endLine - b.s.endLine);
    let cur = null;
    for (const p of parts) {
      if (cur && p.s.startLine <= cur.endLine) {
        cur.endLine = Math.max(cur.endLine, p.s.endLine);
        cur.parts.push(p);
      } else {
        cur = { startLine: p.s.startLine, endLine: p.s.endLine, parts: [p] };
        groups.push(cur);
      }
    }
  }

  const needLines = groups.filter((g) => !g.parts.some((p) => p.s.startLine === g.startLine && p.s.endLine === g.endLine));
  const lines = loadBlobLines(db, needLines.map((g) => g.parts[0].s.blobSha));

  const ranked = groups.map((g) => {
    const first = g.parts[0].s;
    const legs = new Set(g.parts.flatMap((p) => legsOf(p.s, p.leg)));
    let score;
    if (fused) {
      const bestPerLeg = new Map();
      for (const p of g.parts) bestPerLeg.set(p.li, Math.max(bestPerLeg.get(p.li) ?? 0, p.rrf));
      score = [...bestPerLeg.values()].reduce((n, x) => n + x, 0);
    } else {
      score = Math.max(...g.parts.map((p) => p.s.score ?? 0));
    }
    const whole = g.parts.find((p) => p.s.startLine === g.startLine && p.s.endLine === g.endLine);
    let text;
    if (whole) text = whole.s.text;
    else {
      const blob = lines.get(first.blobSha);
      text = blob ? blob.slice(g.startLine - 1, g.endLine).join('\n') : g.parts.map((p) => p.s.text).join('\n');
    }
    const ordered = orderLegs(legs);
    return {
      snippet: {
        path: first.path,
        blobSha: first.blobSha,
        startLine: g.startLine,
        endLine: g.endLine,
        text,
        score,
        source: [...new Set(g.parts.map((p) => p.s.source).filter(Boolean))].join('+') || 'vector',
        leg: ordered.join('+'),
        legs: ordered,
      },
      bestList: Math.min(...g.parts.map((p) => p.li)),
      bestRank: Math.min(...g.parts.map((p) => p.rank)),
    };
  });

  ranked.sort(
    (a, b) =>
      b.snippet.score - a.snippet.score ||
      a.bestList - b.bestList ||
      a.bestRank - b.bestRank ||
      a.snippet.path.localeCompare(b.snippet.path) ||
      a.snippet.startLine - b.snippet.startLine,
  );

  const { snippets, tokensUsed } = applyBudget(
    ranked.map((r) => r.snippet),
    tokenBudget,
  );
  return {
    snippets,
    tokensUsed,
    filesRead: new Set(snippets.map((s) => s.path)).size,
    linesRead: snippets.reduce((n, s) => n + (s.endLine - s.startLine + 1), 0),
  };
}
