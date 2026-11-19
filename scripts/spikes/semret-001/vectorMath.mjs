// SEMRET-001 vector maths: unit vectors, brute-force top-k cosine, int8
// quantisation, and the recall / extrapolation sums the bench reports.

/** @returns {Float32Array} v scaled to length 1 (a zero vector stays zero). */
export function normalise(v) {
  const out = Float32Array.from(v);
  let s = 0;
  for (let i = 0; i < out.length; i++) s += out[i] * out[i];
  const n = Math.sqrt(s);
  if (n > 0) for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/**
 * Brute-force cosine top-k over a row-major matrix of unit vectors.
 *
 * @param {Float32Array} matrix  rows × dims
 * @param {number} dims
 * @param {Float32Array|number[]} query  a unit vector
 * @param {number} k
 * @returns {Array<{index: number, score: number}>} best first
 */
export function topK(matrix, dims, query, k) {
  const rows = matrix.length / dims;
  const best = []; // ascending by score, at most k
  for (let r = 0; r < rows; r++) {
    const off = r * dims;
    let s = 0;
    for (let i = 0; i < dims; i++) s += matrix[off + i] * query[i];
    if (best.length < k) {
      best.push({ index: r, score: s });
      best.sort((a, b) => a.score - b.score);
    } else if (s > best[0].score) {
      best[0] = { index: r, score: s };
      best.sort((a, b) => a.score - b.score);
    }
  }
  return best.reverse();
}

/** Symmetric int8 quantisation of a vector: values ≈ q * scale. */
export function quantiseInt8(v) {
  let max = 0;
  for (const x of v) max = Math.max(max, Math.abs(x));
  const scale = max > 0 ? max / 127 : 1;
  const values = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) values[i] = Math.round(v[i] / scale);
  return { values, scale };
}

/** Cosine of two int8-quantised vectors. */
export function cosineInt8(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.values.length; i++) {
    dot += a.values[i] * b.values[i];
    na += a.values[i] * a.values[i];
    nb += b.values[i] * b.values[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * 1-based rank of the first result in the target's file whose line range
 * overlaps the target's, or null.
 */
export function hitRank(ranked, target) {
  for (let i = 0; i < ranked.length; i++) {
    const r = ranked[i];
    if (r.path === target.path && r.startLine <= target.endLine && r.endLine >= target.startLine) return i + 1;
  }
  return null;
}

/** Share of questions whose target rank is ≤ k. */
export function recallAtK(ranks, k) {
  if (!ranks.length) return 0;
  return ranks.filter((r) => r !== null && r <= k).length / ranks.length;
}

export function meanReciprocalRank(ranks) {
  if (!ranks.length) return 0;
  return ranks.reduce((s, r) => s + (r ? 1 / r : 0), 0) / ranks.length;
}

/** Recall at the reported cut-offs, rounded for the results file. */
export function recallTable(ranks, ks = [1, 3, 5, 10]) {
  return Object.fromEntries(ks.map((k) => [String(k), Math.round(recallAtK(ranks, k) * 1000) / 1000]));
}

/**
 * Indexing time for a repo of targetLines, from a measured rate and the
 * measured chunk density of a real corpus.
 */
export function extrapolateIndexing({ chunksPerSec, chunks, lines, targetLines }) {
  const chunksPerLine = chunks / lines;
  const estimatedChunks = Math.round(chunksPerLine * targetLines);
  return { targetLines, chunksPerLine, estimatedChunks, estimatedSeconds: estimatedChunks / chunksPerSec };
}

/**
 * Reciprocal-rank fusion of ranked lists (score Σ 1 / (c + rank)), as epic 16
 * describes: an item whose file and line range overlap an item already fused
 * merges into it (the range grows, the scores add). Ties keep the order of
 * the lists as given.
 */
export function rrfFuse(lists, c = 60) {
  const fused = [];
  lists.forEach((list, li) => {
    list.forEach((item, i) => {
      const score = 1 / (c + i + 1);
      const hit = fused.find((f) => f.path === item.path && f.startLine <= item.endLine && f.endLine >= item.startLine);
      if (hit) {
        hit.score += score;
        hit.startLine = Math.min(hit.startLine, item.startLine);
        hit.endLine = Math.max(hit.endLine, item.endLine);
      } else {
        fused.push({ path: item.path, startLine: item.startLine, endLine: item.endLine, score, order: li * 1e6 + i });
      }
    });
  });
  return fused
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ path, startLine, endLine }) => ({ path, startLine, endLine }));
}

/** p50 / p95 / mean of a list of milliseconds. */
export function summariseMs(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const round = (x) => Math.round(x * 1000) / 1000;
  return { p50Ms: round(at(0.5)), p95Ms: round(at(0.95)), meanMs: round(s.reduce((a, b) => a + b, 0) / s.length), n: s.length };
}
