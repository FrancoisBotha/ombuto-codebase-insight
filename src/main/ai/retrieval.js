// Ask retrieval (epic 10, FR-062): candidate snippets for a question, from the
// database only. The repo is never read directly.
//
//   1. The question becomes a list of terms (words, plus the parts of camelCase
//      and snake_case identifiers), minus stop words. Each term is a run of
//      letters, digits and '_' only, and is double-quoted before it reaches
//      MATCH, so FTS5 syntax in the question (quotes, NEAR, *, ^, col:, -,
//      parentheses, AND/OR/NOT) can never be interpreted as a query.
//   2. FTS5 over raw_content_fts, ranked by bm25, gives the best blobs; inside
//      each blob the lines holding the most terms become windows of context.
//   3. raw_symbol names equal to a term (case-insensitive) add the whole
//      declaration as a range.
//   4. Ranges in one file that overlap or touch are merged; a merged range's
//      score combines its FTS and symbol parts.
//   5. An optional file scope (Ask About File) restricts the search to that
//      file, or boosts it so its snippets come first.
//   6. Snippets, best first, are packed into a token budget the caller sizes
//      from the active model's context. A snippet that does not fit whole is
//      trimmed from its end.
//
// Everything is scoped by raw_tree_entry.commit_sha, so only the current
// commit's blobs are searched, and paths excluded by epic 15 (never written to
// raw_tree_entry) are absent. Read-only.

/** Characters FTS5's unicode61 tokenizer (with tokenchars '_') keeps in a token. */
const TOKEN_RE = /[\p{L}\p{N}_]+/gu;

const STOP_WORDS = new Set(
  `a an and any are as at be been but by can could did do does doing done for from had has have how i if in into is it its
   me my no nor not of on or our out over should so some than that the their them then there these they this those to
   too under up use used uses using via was we were what when where which while who whom why will with would you your
   near code file files function functions method show tell explain work works find please does about`
    .split(/\s+/)
    .filter(Boolean),
);

export const MAX_TERMS = 24;
/** Candidate blobs taken from FTS before line windows are built. */
export const MAX_FTS_BLOBS = 40;
/** Symbol-name hits considered. */
export const MAX_SYMBOL_HITS = 60;
/** Lines of context either side of a matching line. */
export const CONTEXT_LINES = 3;
/** Matching lines turned into windows per blob (the best ones). */
export const MAX_WINDOWS_PER_BLOB = 6;
/** A symbol range longer than this is cut to its first lines. */
export const MAX_SYMBOL_LINES = 80;
/** Lines taken from the top of a scoped file when nothing in it matches. */
export const MAX_SCOPE_FALLBACK_LINES = 80;
/** Tokens per snippet for its header (path, blob, line range) in the prompt. */
export const SNIPPET_OVERHEAD_TOKENS = 8;
/** A lower-ranked snippet is only trimmed to fit when at least this many lines remain. */
export const MIN_TRIMMED_LINES = 3;

/** Weights. FTS parts are 0..1 (bm25 relative to the best blob); a symbol hit is 1. */
const SYMBOL_SCORE = 1;
const FTS_EXTRA_WINDOW_WEIGHT = 0.25;
const FTS_PART_CAP = 1.5;
/** Added to scoped-file snippets in boost mode: above any unscoped score. */
const SCOPE_BOOST = FTS_PART_CAP + SYMBOL_SCORE;
const SCOPE_FALLBACK_SCORE = 1;

/** Estimated tokens for a text: about four characters per token. */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text === '') return 0;
  return Math.ceil(text.length / 4);
}

function splitIdentifier(word) {
  const parts = word
    .split('_')
    .flatMap((p) => p.split(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u))
    .filter(Boolean);
  return parts.length > 1 ? parts : [];
}

function isUseful(term) {
  return term.length >= 2 && !STOP_WORDS.has(term);
}

/**
 * Search terms for a question: lowercase, deduplicated, stop words dropped,
 * each made only of letters, digits and '_'. Identifiers also contribute their
 * camelCase / snake_case parts.
 *
 * @param {string} question
 * @returns {string[]}
 */
export function extractTerms(question) {
  if (typeof question !== 'string') return [];
  const seen = new Set();
  const terms = [];
  const add = (t) => {
    const term = t.toLowerCase();
    if (!isUseful(term) || seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  for (const word of question.match(TOKEN_RE) ?? []) {
    add(word);
    for (const part of splitIdentifier(word)) add(part);
  }
  return terms.slice(0, MAX_TERMS);
}

/** Wraps a term for FTS5 MATCH as a string literal. */
function quoteTerm(term) {
  return `"${term.replaceAll('"', '""')}"`;
}

/**
 * The FTS5 MATCH expression for a question: quoted terms joined by OR, or null
 * when the question has nothing searchable. User text never reaches MATCH
 * unquoted.
 *
 * @param {string} question
 * @returns {string|null}
 */
export function buildFtsQuery(question) {
  return ftsQueryFromTerms(extractTerms(question));
}

function ftsQueryFromTerms(terms) {
  const safe = terms.filter((t) => /^[\p{L}\p{N}_]+$/u.test(t));
  return safe.length ? safe.map(quoteTerm).join(' OR ') : null;
}

/** A blob's content as 1-based lines (a trailing newline adds no line). */
export function splitLines(content) {
  const lines = content.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

function normalisePath(p) {
  return String(p).replaceAll('\\', '/').replace(/^\.\//, '');
}

function treeFilter(scopePath) {
  return `SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = @commitSha${scopePath ? ' AND path = @scopePath' : ''}`;
}

function searchFts(db, { query, commitSha, scopePath }) {
  return db
    .prepare(
      `SELECT c.blob_sha AS blobSha, bm25(raw_content_fts) AS rank
       FROM raw_content_fts
       JOIN raw_blob_content c ON c.rowid = raw_content_fts.rowid
       WHERE raw_content_fts MATCH @query
         AND c.blob_sha IN (${treeFilter(scopePath)})
       ORDER BY rank
       LIMIT @limit`,
    )
    .all({ query, commitSha, scopePath: scopePath ?? null, limit: MAX_FTS_BLOBS });
}

function searchSymbols(db, { terms, commitSha, scopePath }) {
  return db
    .prepare(
      `SELECT s.blob_sha AS blobSha, s.name, s.start_line AS startLine, s.end_line AS endLine
       FROM raw_symbol s
       WHERE lower(s.name) IN (SELECT value FROM json_each(@terms))
         AND s.blob_sha IN (${treeFilter(scopePath)})
       ORDER BY s.blob_sha, s.start_line
       LIMIT @limit`,
    )
    .all({ terms: JSON.stringify(terms), commitSha, scopePath: scopePath ?? null, limit: MAX_SYMBOL_HITS });
}

function loadBlobs(db, commitSha, blobShas, scopePath) {
  const blobs = new Map();
  if (!blobShas.length) return blobs;
  const rows = db
    .prepare(
      `SELECT t.blob_sha AS blobSha, t.path, c.content
       FROM raw_tree_entry t
       JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
       WHERE t.commit_sha = @commitSha AND t.blob_sha IN (SELECT value FROM json_each(@shas))
       ORDER BY t.path`,
    )
    .all({ commitSha, shas: JSON.stringify(blobShas) });
  for (const r of rows) {
    const existing = blobs.get(r.blobSha);
    // One path per blob: the scoped path when it is one of them, else the first.
    if (!existing) blobs.set(r.blobSha, { blobSha: r.blobSha, path: r.path, lines: splitLines(r.content) });
    else if (scopePath && r.path === scopePath) existing.path = r.path;
  }
  return blobs;
}

/** Windows around the lines of a blob that hold the most terms. */
function ftsWindows(blob, termSet, ftsNorm) {
  const hits = [];
  blob.lines.forEach((line, i) => {
    let n = 0;
    const seen = new Set();
    for (const tok of line.match(TOKEN_RE) ?? []) {
      const t = tok.toLowerCase();
      if (termSet.has(t) && !seen.has(t)) {
        seen.add(t);
        n++;
      }
    }
    if (n) hits.push({ line: i + 1, n });
  });
  if (!hits.length) return [];
  const maxN = Math.max(...hits.map((h) => h.n));
  return hits
    .sort((a, b) => b.n - a.n || a.line - b.line)
    .slice(0, MAX_WINDOWS_PER_BLOB)
    .map((h) => ({
      start: Math.max(1, h.line - CONTEXT_LINES),
      end: Math.min(blob.lines.length, h.line + CONTEXT_LINES),
      fts: ftsNorm * (0.5 + 0.5 * (h.n / maxN)),
      symbol: 0,
    }));
}

function symbolRange(blob, sym) {
  const start = Math.max(1, Math.min(sym.startLine, blob.lines.length));
  const end = Math.max(start, Math.min(sym.endLine, blob.lines.length, start + MAX_SYMBOL_LINES - 1));
  return { start, end, fts: 0, symbol: SYMBOL_SCORE };
}

/** Merges overlapping or adjacent ranges and scores each merged range. */
export function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const r of sorted) {
    const cur = merged.at(-1);
    if (cur && r.start <= cur.end + 1) {
      cur.end = Math.max(cur.end, r.end);
      cur.parts.push(r);
    } else {
      merged.push({ start: r.start, end: r.end, parts: [r] });
    }
  }
  return merged.map(({ start, end, parts }) => {
    const ftsParts = parts.map((p) => p.fts).filter((x) => x > 0);
    const maxFts = ftsParts.length ? Math.max(...ftsParts) : 0;
    const restFts = ftsParts.reduce((n, x) => n + x, 0) - maxFts;
    const fts = Math.min(FTS_PART_CAP, maxFts + FTS_EXTRA_WINDOW_WEIGHT * restFts);
    const symbol = Math.max(0, ...parts.map((p) => p.symbol));
    const source = fts > 0 && symbol > 0 ? 'fts+symbol' : symbol > 0 ? 'symbol' : 'fts';
    return { start, end, score: fts + symbol, source };
  });
}

function makeSnippet(blob, start, end, score, source) {
  return {
    path: blob.path,
    blobSha: blob.blobSha,
    startLine: start,
    endLine: end,
    text: blob.lines.slice(start - 1, end).join('\n'),
    score: Math.round(score * 1e6) / 1e6,
    source,
  };
}

function snippetCost(path, text) {
  return SNIPPET_OVERHEAD_TOKENS + estimateTokens(path) + estimateTokens(text);
}

/**
 * Packs ranked snippets into the budget, trimming one that does not fit whole.
 * Also used by the semantic leg and hybrid fusion (SEMRET-005), so every mode
 * packs by the same rule.
 */
export function applyBudget(ranked, tokenBudget) {
  const out = [];
  let used = 0;
  for (const s of ranked) {
    const remaining = tokenBudget - used;
    const cost = snippetCost(s.path, s.text);
    if (cost <= remaining) {
      out.push(s);
      used += cost;
      continue;
    }
    const lines = s.text.split('\n');
    let keep = 0;
    let keepCost = 0;
    for (let n = 1; n < lines.length; n++) {
      const c = snippetCost(s.path, lines.slice(0, n).join('\n'));
      if (c > remaining) break;
      keep = n;
      keepCost = c;
    }
    const isFirst = out.length === 0;
    if (keep >= 1 && (isFirst || keep >= MIN_TRIMMED_LINES)) {
      out.push({ ...s, endLine: s.startLine + keep - 1, text: lines.slice(0, keep).join('\n') });
      used += keepCost;
    }
  }
  return { snippets: out, tokensUsed: used };
}

/**
 * Retrieves snippets for a question from one commit of insight.db.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} opts
 * @param {string} opts.question
 * @param {string} opts.commitSha        the current (analysed) commit
 * @param {number} opts.tokenBudget      estimated tokens available for snippets,
 *                                       sized by the caller from the active model's context
 * @param {{path: string, mode?: 'restrict'|'boost'}} [opts.scope]  Ask About File (default mode: boost)
 * @returns {{commitSha: string, query: string|null, terms: string[],
 *            snippets: Array<{path: string, blobSha: string, startLine: number, endLine: number,
 *                             text: string, score: number, source: 'fts'|'symbol'|'fts+symbol'|'scope'}>,
 *            tokenBudget: number, tokensUsed: number, filesRead: number, linesRead: number}}
 */
export function retrieve(db, opts = {}) {
  const { question, commitSha, tokenBudget, scope } = opts;
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('retrieve: commitSha is required');
  if (!Number.isFinite(tokenBudget) || tokenBudget <= 0) throw new TypeError('retrieve: tokenBudget must be a positive number');

  const scopePathRaw = scope?.path ? normalisePath(scope.path) : null;
  const restrict = Boolean(scopePathRaw) && scope.mode === 'restrict';
  const sqlScope = restrict ? scopePathRaw : null;

  const terms = extractTerms(question);
  const query = ftsQueryFromTerms(terms);

  const ftsRows = query ? searchFts(db, { query, commitSha, scopePath: sqlScope }) : [];
  const symRows = terms.length ? searchSymbols(db, { terms, commitSha, scopePath: sqlScope }) : [];

  const blobShas = [...new Set([...ftsRows.map((r) => r.blobSha), ...symRows.map((r) => r.blobSha)])];
  const blobs = loadBlobs(db, commitSha, blobShas, scopePathRaw);

  // bm25 is negative, more negative is better: normalise to (0, 1] against the best.
  const bestRank = ftsRows.length ? ftsRows[0].rank : 0;
  const termSet = new Set(terms);
  const rangesByBlob = new Map();
  const push = (sha, r) => {
    if (!rangesByBlob.has(sha)) rangesByBlob.set(sha, []);
    rangesByBlob.get(sha).push(r);
  };
  for (const row of ftsRows) {
    const blob = blobs.get(row.blobSha);
    if (!blob) continue;
    const norm = bestRank < 0 && row.rank < 0 ? row.rank / bestRank : 1;
    for (const w of ftsWindows(blob, termSet, norm)) push(row.blobSha, w);
  }
  for (const sym of symRows) {
    const blob = blobs.get(sym.blobSha);
    if (blob) push(sym.blobSha, symbolRange(blob, sym));
  }

  let ranked = [];
  for (const [sha, ranges] of rangesByBlob) {
    const blob = blobs.get(sha);
    for (const m of mergeRanges(ranges)) {
      const boosted = scopePathRaw && !restrict && blob.path === scopePathRaw;
      ranked.push(makeSnippet(blob, m.start, m.end, m.score + (boosted ? SCOPE_BOOST : 0), m.source));
    }
  }

  if (restrict && ranked.length === 0) {
    const fallback = scopeFallback(db, commitSha, scopePathRaw);
    if (fallback) ranked.push(fallback);
  }

  ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.startLine - b.startLine);

  const { snippets, tokensUsed } = applyBudget(ranked, tokenBudget);
  return {
    commitSha,
    query,
    terms,
    snippets,
    tokenBudget,
    tokensUsed,
    filesRead: new Set(snippets.map((s) => s.path)).size,
    linesRead: snippets.reduce((n, s) => n + (s.endLine - s.startLine + 1), 0),
  };
}

/** The top of a scoped file, for a restricted question that matched nothing in it. */
function scopeFallback(db, commitSha, scopePath) {
  const row = db
    .prepare(
      `SELECT t.blob_sha AS blobSha, t.path, c.content
       FROM raw_tree_entry t JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND t.path = ?`,
    )
    .get(commitSha, scopePath);
  if (!row) return null;
  const blob = { blobSha: row.blobSha, path: row.path, lines: splitLines(row.content) };
  if (!blob.lines.length || (blob.lines.length === 1 && blob.lines[0] === '')) return null;
  return makeSnippet(blob, 1, Math.min(blob.lines.length, MAX_SCOPE_FALLBACK_LINES), SCOPE_FALLBACK_SCORE, 'scope');
}
