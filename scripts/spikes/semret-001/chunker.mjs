// SEMRET-001 chunker: the candidate rule for epic 16's "Embed code" stage.
//
// 1. Every outermost symbol (raw_symbol range from the tree-sitter parse) of
//    at most maxSymbolLines lines is one chunk. A class that fits is one
//    chunk with its methods inside it.
// 2. A symbol that is longer descends into its child symbols; a long symbol
//    with no children is cut into windows of maxSymbolLines lines that
//    overlap by windowOverlap lines and keep the symbol's name.
// 3. Lines no chunk covers (imports, top-level statements, a long class's
//    fields, and whole files with no symbols) become line windows of
//    windowLines lines overlapping by windowOverlap, when the run holds at
//    least minGapLines non-blank lines.
// 4. The text sent to the model is capped at maxChunkTokens tokens (the
//    host truncates), with the path and symbol name on the first line.

export const CHUNK_PARAMS = Object.freeze({
  maxSymbolLines: 80,
  windowLines: 40,
  windowOverlap: 10,
  minGapLines: 3,
  maxChunkTokens: 512,
});

function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

/** [start, end] cut into windows of `size` lines overlapping by `overlap`. */
export function lineWindows(start, end, size, overlap) {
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
 * @param {object} args
 * @param {string} args.path
 * @param {string} args.text
 * @param {Array<{kind: string, name: string, parentIndex: number|null, startLine: number, endLine: number}>} args.symbols
 * @param {typeof CHUNK_PARAMS} [args.params]
 * @returns {Array<{path: string, kind: string, name: string|null, startLine: number, endLine: number, text: string}>}
 */
export function chunkSource({ path, text, symbols = [], params = CHUNK_PARAMS }) {
  const lines = splitLines(text);
  const nLines = lines.length;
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
  const add = (kind, name, start, end) => {
    const s = Math.max(1, start);
    const e = Math.min(nLines, end);
    if (e >= s) spans.push({ kind, name, startLine: s, endLine: e });
  };

  const visit = (i) => {
    const sym = symbols[i];
    const len = sym.endLine - sym.startLine + 1;
    if (len <= params.maxSymbolLines) return add(sym.kind, sym.name, sym.startLine, sym.endLine);
    const kids = children.get(i);
    if (kids?.length) return kids.forEach(visit);
    for (const [s, e] of lineWindows(sym.startLine, sym.endLine, params.maxSymbolLines, params.windowOverlap)) add(sym.kind, sym.name, s, e);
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
      for (const [ws, we] of lineWindows(s, t, params.windowLines, params.windowOverlap)) add('window', null, ws, we);
    }
    l = e + 1;
  }

  spans.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
  return spans.map((c) => ({ path, ...c, text: lines.slice(c.startLine - 1, c.endLine).join('\n') }));
}

/** The text embedded for a chunk: path (and symbol) on the first line, then the code. */
export function embedText(chunk, prefix = '') {
  const label = chunk.name ? ` (${chunk.kind} ${chunk.name})` : '';
  return `${prefix}${chunk.path}${label}\n${chunk.text}`;
}
