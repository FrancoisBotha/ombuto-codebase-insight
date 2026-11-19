// Code chunker for the "Embed code" stage (SEMRET-003, epic 16 FR-101).
//
// The rule and sizes are the SEMRET-001 decision (epic 16 §13, measured in
// scripts/spikes/semret-001/chunker.mjs):
//
// 1. Every outermost function/class symbol (raw_symbol range; functions and
//    methods are the symbols with a raw_function row) of at most
//    maxSymbolLines lines is one chunk. A class that fits is one chunk with
//    its methods inside it.
// 2. A longer symbol descends into its child function/class symbols; a long
//    symbol with none is cut into windows of maxSymbolLines lines that
//    overlap by windowOverlap lines and keep the symbol's name and kind.
// 3. Lines no symbol chunk covers (imports, top-level statements, a long
//    class's fields, and whole files with no symbols) become line windows of
//    windowLines lines overlapping by windowOverlap, when the run holds at
//    least minGapLines non-blank lines. Blank lines at a run's edges are
//    trimmed.
// 4. The text sent to the model (embedText) has the path and symbol on the
//    first line and is capped at maxChunkTokens by the inference host.
//
// Variables, type aliases and SQL tables/views are not chunk roots; their
// lines fall into line windows.
//
// Every chunk carries path, blob SHA and a 1-based inclusive line range, so
// a vector hit maps straight to a citation.
//
// Which blobs are chunked (loadChunkSources): the text blobs of one analysed
// commit (raw_tree_entry + raw_blob_content, is_binary = 0), minus paths the
// repo's analysis exclusions match (epic 15; Extract files already drops
// them, `isExcluded` is the same matcher applied again) and minus
// generated/vendored files (raw_blob.is_generated or a generated path), the
// automatic exclusion. A blob under several included paths is chunked once,
// under the first path in path order. With `modelId`, blobs that already have
// raw_code_chunk rows for that model are skipped (epic 14 incremental rule).
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

export const CHUNK_PARAMS = Object.freeze({
  maxSymbolLines: 80,
  windowLines: 40,
  windowOverlap: 10,
  minGapLines: 3,
  maxChunkTokens: 512,
});

/** Symbol kinds that start a chunk even without a raw_function row. */
export const CHUNK_SYMBOL_KINDS = Object.freeze(['class', 'interface', 'struct', 'enum', 'module', 'function', 'method']);

export const WINDOW_KIND = 'window';

function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/** [start, end] cut into windows of `size` lines overlapping by `overlap`. */
export function lineWindows(start, end, size, overlap) {
  if (size <= overlap) throw new RangeError('chunker: window size must exceed the overlap');
  const out = [];
  let s = start;
  for (;;) {
    const e = Math.min(end, s + size - 1);
    out.push([s, e]);
    if (e >= end) break;
    s = e - overlap + 1;
  }
  return out;
}

/**
 * Chunks one file.
 *
 * @param {object} args
 * @param {string} args.path
 * @param {string} args.blobSha
 * @param {string} args.text
 * @param {Array<{kind: string, name: string, parentIndex: number|null, startLine: number, endLine: number}>} [args.symbols]
 *   chunk-root candidates; parentIndex points into this array
 * @param {typeof CHUNK_PARAMS} [args.params]
 * @returns {Array<{blobSha: string, path: string, chunkKind: string, symbolName: string|null,
 *                  startLine: number, endLine: number, text: string}>}  in line order
 */
export function chunkSource({ path, blobSha, text, symbols = [], params = CHUNK_PARAMS }) {
  const lines = splitLines(text ?? '');
  const nLines = lines.length === 1 && lines[0] === '' ? 0 : lines.length;
  if (nLines === 0) return [];

  const children = new Map();
  const roots = [];
  symbols.forEach((s, i) => {
    if (s.parentIndex == null) roots.push(i);
    else {
      if (!children.has(s.parentIndex)) children.set(s.parentIndex, []);
      children.get(s.parentIndex).push(i);
    }
  });

  const spans = [];
  const add = (chunkKind, symbolName, start, end) => {
    const s = Math.max(1, start);
    const e = Math.min(nLines, end);
    if (e >= s) spans.push({ chunkKind, symbolName, startLine: s, endLine: e });
  };

  const visit = (i) => {
    const sym = symbols[i];
    const len = sym.endLine - sym.startLine + 1;
    if (len <= params.maxSymbolLines) return add(sym.kind, sym.name, sym.startLine, sym.endLine);
    const kids = children.get(i);
    if (kids?.length) return kids.forEach(visit);
    for (const [s, e] of lineWindows(sym.startLine, sym.endLine, params.maxSymbolLines, params.windowOverlap)) {
      add(sym.kind, sym.name, s, e);
    }
  };
  roots.forEach(visit);

  const covered = new Uint8Array(nLines + 2);
  for (const c of spans) for (let l = c.startLine; l <= c.endLine; l++) covered[l] = 1;
  const blank = (l) => lines[l - 1].trim() === '';
  let l = 1;
  while (l <= nLines) {
    if (covered[l]) {
      l++;
      continue;
    }
    let e = l;
    while (e + 1 <= nLines && !covered[e + 1]) e++;
    let s = l;
    let t = e;
    while (s <= t && blank(s)) s++;
    while (t >= s && blank(t)) t--;
    let nonBlank = 0;
    for (let k = s; k <= t; k++) if (!blank(k)) nonBlank++;
    if (nonBlank >= params.minGapLines) {
      for (const [ws, we] of lineWindows(s, t, params.windowLines, params.windowOverlap)) add(WINDOW_KIND, null, ws, we);
    }
    l = e + 1;
  }

  spans.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return spans.map((c) => ({
    blobSha,
    path,
    ...c,
    text: lines.slice(c.startLine - 1, c.endLine).join('\n'),
  }));
}

/** The text embedded for a chunk: path (and symbol) on the first line, then the code. */
export function embedText(chunk) {
  const label = chunk.symbolName ? ` (${chunk.chunkKind} ${chunk.symbolName})` : '';
  return `${chunk.path}${label}\n${chunk.text}`;
}

/**
 * Keeps the function/class symbols of a blob and re-points each at its
 * nearest kept ancestor.
 *
 * @param {Array<{id: number, parent_id: number|null, kind: string, name: string,
 *                start_line: number, end_line: number, is_function: number}>} rows
 */
function chunkRootSymbols(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const keep = rows.filter((r) => r.is_function || CHUNK_SYMBOL_KINDS.includes(r.kind));
  const indexOf = new Map(keep.map((r, i) => [r.id, i]));
  return keep.map((r) => {
    let p = r.parent_id;
    while (p != null && !indexOf.has(p)) p = byId.get(p)?.parent_id ?? null;
    return {
      kind: r.kind,
      name: r.name,
      startLine: r.start_line,
      endLine: r.end_line,
      parentIndex: p == null ? null : indexOf.get(p),
    };
  });
}

/**
 * The files of a commit to chunk, one per blob.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} opts
 * @param {string} opts.commitSha
 * @param {(path: string) => boolean} [opts.isExcluded]  epic 15 matcher (createPathMatcher)
 * @param {string} [opts.modelId]  skip blobs already embedded with this model
 * @returns {Array<{path: string, blobSha: string, text: string, symbols: ReturnType<typeof chunkRootSymbols>}>}
 */
export function loadChunkSources(db, { commitSha, isExcluded = () => false, modelId = null }) {
  const files = db
    .prepare(
      `SELECT t.path, t.blob_sha, b.is_generated, c.content
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
       WHERE t.commit_sha = @commitSha AND b.is_binary = 0
         AND (@modelId IS NULL OR NOT EXISTS (
           SELECT 1 FROM raw_code_chunk k WHERE k.blob_sha = t.blob_sha AND k.model_id = @modelId))
       ORDER BY t.path`,
    )
    .all({ commitSha, modelId });
  const symbolsOf = db.prepare(
    `SELECT s.id, s.parent_id, s.kind, s.name, s.start_line, s.end_line,
            (f.symbol_id IS NOT NULL) AS is_function
     FROM raw_symbol s
     LEFT JOIN raw_function f ON f.symbol_id = s.id
     WHERE s.blob_sha = ?
     ORDER BY s.start_line, s.id`,
  );

  const seen = new Set();
  const out = [];
  for (const f of files) {
    if (seen.has(f.blob_sha)) continue;
    if (f.is_generated || isGeneratedPath(f.path) || isExcluded(f.path)) continue;
    seen.add(f.blob_sha);
    out.push({ path: f.path, blobSha: f.blob_sha, text: f.content, symbols: chunkRootSymbols(symbolsOf.all(f.blob_sha)) });
  }
  return out;
}

/**
 * All chunks of a commit (see loadChunkSources for which blobs).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Parameters<typeof loadChunkSources>[1] & {params?: typeof CHUNK_PARAMS}} opts
 */
export function chunkCommit(db, opts) {
  const params = opts.params ?? CHUNK_PARAMS;
  return loadChunkSources(db, opts).flatMap((src) => chunkSource({ ...src, params }));
}
