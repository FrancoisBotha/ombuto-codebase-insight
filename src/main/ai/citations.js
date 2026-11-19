// Ask citations (epic 10 ASK-006, FR-063).
//
// The prompt asks for one strict format, `[path:start-end]` (or
// `[path:line]`). Small local models follow it loosely, so the parser accepts
// the common variants too:
//   [path:12]  [path:L12-L18]  [path#L12-L18]  (path:12-18)  `path:12-18`
//   [`path`:12-18]  path lines 12-18  path (lines 12–18)  path, line 7
//   [path:12 to 18]  back-slashed or ./-prefixed paths, reversed ranges,
//   several citations in one bracket, and snippet numbers: [1] [S1] [1:4-6],
//   and the echoed snippet header: [1] path (blob abc1234) lines 12-18.
// Validation checks each citation against the real lines of the cited blob
// in raw_blob_content for the commit; a citation that fails is kept and
// marked invalid, never dropped.

/** The strict format the prompt asks for. */
export const CITATION_FORMAT = '[path:start-end]';
export const CITATION_EXAMPLE = '[src/auth/session.js:3-12]';

/** Formats a citation in the strict format. */
export function formatCitation({ path, startLine, endLine }) {
  return startLine === endLine ? `[${path}:${startLine}]` : `[${path}:${startLine}-${endLine}]`;
}

const RANGE_SEP = String.raw`\s*(?:-|–|—|to|\.\.)\s*L?`;
const LINES = String.raw`L?(\d+)(?:${RANGE_SEP}(\d+))?`;

// Snippet numbers: [1], [S1], [#1], [snippet 1], [1:4-6].
const SNIPPET_RE = new RegExp(String.raw`\[\s*(?:S|#|snippet\s*)?(\d+)(?:\s*[:,]\s*(?:lines?\s*)?${LINES})?\s*\]`, 'gi');
// A bracketed path, extension or not: [Makefile:1-4], [`a/b.js`:3].
const BRACKET_RE = new RegExp(String.raw`\[\s*\x60?([^\]\s:\x60#,()\[]+)\x60?\s*(?::|#)\s*(?:lines?\s*)?${LINES}\s*\]`, 'gi');
// A path with an extension anywhere in the text, followed by ':' / '#' or a
// "line(s)" keyword, then the line numbers.
const PATH = String.raw`(?:\.[\\/])?(?:[\w@+~-][\w@+~.-]*[\\/])*[\w@+~-][\w@+~-]*(?:\.[\w-]+)*\.[A-Za-z][\w]*`;
const BARE_RE = new RegExp(
  String.raw`(?<![\w/\\.:-])\x60?(${PATH})\x60?(?:\s*[:#]\s*(?:lines?\s*)?|\s*,?\s*\(?\s*(?:lines?|ll?\.)\s*)${LINES}`,
  'gi',
);
// The prompt's snippet header, which models often echo as their citation
// (ASK-013): `path (blob <sha>) lines a-b`, optionally after its snippet
// number `[n]`. The stated path and lines win over the number, and the
// number is consumed so it doesn't add a second citation.
const HEADER_RE = new RegExp(
  String.raw`(?:\[\s*(?:S|#|snippet\s*)?\d+\s*\]\s*)?(?<![\w/\\.:-])\x60?(${PATH})\x60?\s*\(\s*blob\s+[0-9a-f]+\s*\)\s*,?\s*(?:lines?|ll?\.)\s*${LINES}`,
  'gi',
);

/** Repo-relative, forward slashes, no leading './'. */
export function normaliseCitationPath(p) {
  return String(p).trim().replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
}

function range(start, end) {
  const a = Number(start);
  const b = end === undefined ? a : Number(end);
  return a <= b ? [a, b] : [b, a];
}

/**
 * Finds the citations in an answer, in order of first appearance, without
 * duplicates. Positions are not checked here (see validateCitationList).
 *
 * @param {string} text
 * @param {Array<{path: string, startLine: number, endLine: number}>} [snippets]  the prompt's numbered snippets
 * @returns {Array<{ordinal: number, path: string, startLine: number, endLine: number, raw: string}>}
 */
export function parseCitations(text, snippets = []) {
  if (typeof text !== 'string' || text === '') return [];
  const found = [];
  const taken = [];
  const overlaps = (s, e) => taken.some(([a, b]) => s < b && a < e);
  const add = (index, raw, citation) => {
    if (overlaps(index, index + raw.length)) return;
    taken.push([index, index + raw.length]);
    found.push({ index, raw, ...citation });
  };

  for (const m of text.matchAll(HEADER_RE)) {
    const [startLine, endLine] = range(m[2], m[3]);
    add(m.index, m[0], { path: normaliseCitationPath(m[1]), startLine, endLine });
  }
  for (const m of text.matchAll(SNIPPET_RE)) {
    const snippet = snippets[Number(m[1]) - 1];
    if (!snippet) continue;
    const [startLine, endLine] = m[2] === undefined ? [snippet.startLine, snippet.endLine] : range(m[2], m[3]);
    add(m.index, m[0], { path: snippet.path, startLine, endLine });
  }
  for (const m of text.matchAll(BRACKET_RE)) {
    if (/^(?:S|#)?\d+$/i.test(m[1])) continue;
    const [startLine, endLine] = range(m[2], m[3]);
    add(m.index, m[0], { path: normaliseCitationPath(m[1]), startLine, endLine });
  }
  for (const m of text.matchAll(BARE_RE)) {
    const [startLine, endLine] = range(m[2], m[3]);
    add(m.index, m[0], { path: normaliseCitationPath(m[1]), startLine, endLine });
  }

  found.sort((a, b) => a.index - b.index);
  const seen = new Set();
  const out = [];
  for (const { path, startLine, endLine, raw } of found) {
    const key = `${path}\0${startLine}\0${endLine}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ordinal: out.length + 1, path, startLine, endLine, raw });
  }
  return out;
}

function lineCount(content) {
  if (typeof content !== 'string' || content === '') return 0;
  const n = content.split('\n').length;
  return content.endsWith('\n') ? n - 1 : n;
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Resolves a cited path to a file of the commit: the exact path, else the one
 * path (preferring the prompt's snippets) that ends with it.
 */
function resolvePath(db, commitSha, citedPath, snippets) {
  const rows = db
    .prepare(
      `SELECT path, blob_sha AS blobSha FROM raw_tree_entry
       WHERE commit_sha = ? AND (path = ? OR path LIKE ? ESCAPE '\\')`,
    )
    .all(commitSha, citedPath, `%/${escapeLike(citedPath)}`);
  const exact = rows.find((r) => r.path === citedPath);
  if (exact) return exact;
  const inSnippets = rows.filter((r) => snippets.some((s) => s.path === r.path));
  if (inSnippets.length === 1) return inSnippets[0];
  return rows.length === 1 ? rows[0] : null;
}

/**
 * Checks each citation against raw_blob_content: valid when the cited file is
 * in the commit and 1 <= start <= end <= the blob's line count. Invalid ones
 * are kept, with isValid false (and blobSha null when the file isn't in the
 * commit at all). Read-only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, citations: ReturnType<typeof parseCitations>, snippets?: object[]}} opts
 * @returns {Array<{ordinal: number, path: string, blobSha: string|null, startLine: number, endLine: number, isValid: boolean, raw: string}>}
 */
export function validateCitationList(db, { commitSha, citations, snippets = [] }) {
  const contentStmt = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
  const counts = new Map();
  return citations.map((c) => {
    const hit = resolvePath(db, commitSha, c.path, snippets);
    if (!hit) return { ...c, blobSha: null, isValid: false };
    if (!counts.has(hit.blobSha)) counts.set(hit.blobSha, lineCount(contentStmt.get(hit.blobSha)?.content));
    const lines = counts.get(hit.blobSha);
    const isValid = c.startLine >= 1 && c.startLine <= c.endLine && c.endLine <= lines;
    return { ...c, path: hit.path, blobSha: hit.blobSha, isValid };
  });
}

const LEG_ORDER = ['lexical', 'semantic'];

/**
 * Tags each citation with the retrieval legs (epic 16 SEMRET-006, FR-103) of
 * the prompt's snippets it overlaps (same path, overlapping lines): `legs`
 * ('lexical' before 'semantic') and `leg`, their '+'-joined form, or null
 * when it overlaps no snippet.
 *
 * @param {Array<{path: string, startLine: number, endLine: number}>} citations
 * @param {Array<{path: string, startLine: number, endLine: number, leg?: string, legs?: string[]}>} [snippets]
 */
export function attachCitationLegs(citations, snippets = []) {
  return citations.map((c) => {
    const found = new Set();
    for (const s of snippets) {
      if (s.path !== c.path || s.startLine > c.endLine || c.startLine > s.endLine) continue;
      const legs = Array.isArray(s.legs) && s.legs.length ? s.legs : typeof s.leg === 'string' ? s.leg.split('+') : [];
      for (const leg of legs) found.add(leg);
    }
    const legs = LEG_ORDER.filter((l) => found.has(l)).concat([...found].filter((l) => !LEG_ORDER.includes(l)).sort());
    return { ...c, legs, leg: legs.length ? legs.join('+') : null };
  });
}
