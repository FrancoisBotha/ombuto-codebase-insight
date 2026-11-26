// Normalised token-window fingerprints for duplication detection (CQUAL-001,
// FR-042, NFR-012). Written to raw_fingerprint and clustered by Transform.
//
// This module is the single home of the window sizes and normalisation rules.
//
// Tokens: the leaves of the tree-sitter syntax tree, in document order, after
// these normalisation rules:
//   1. Whitespace and layout never become tokens (tree-sitter does not emit
//      them), and zero-width or whitespace-only leaves (JS automatic
//      semicolons, Go/Python statement-ending newlines) are skipped.
//   2. Comments are dropped: any named node whose type matches
//      COMMENT_TYPE_RE, with everything inside it (Rust doc comments, SQL
//      marginalia).
//   3. Literals become LITERAL_TOKEN: any named node whose type matches
//      LITERAL_TYPE_RE counts as one token, children included (a string with
//      escapes or `${}` substitutions, a number, a boolean, null/nil/None,
//      JSX text).
//   4. Identifiers become IDENTIFIER_TOKEN: any named leaf whose type matches
//      IDENTIFIER_TYPE_RE (identifier, property_identifier, type_identifier,
//      field_identifier, package_identifier, label_name, ...).
//   5. Tokens in DROPPED_TOKENS are skipped: optional semicolons and trailing
//      commas are style choices that formatters add or remove.
//   6. Every other leaf (keywords, operators, punctuation, `this`/`self`,
//      primitive types, SQL keyword_* nodes) becomes its node type, which is
//      the same whatever the spelling or case (SQL `select` = `SELECT`).
// So two pieces of code that differ only in formatting, comments, identifier
// names or literal values give the same token sequence (type-1 and type-2
// clones in the usual clone taxonomy).
//
// Windows: a Rabin–Karp rolling hash over every run of
// FINGERPRINT_WINDOW_TOKENS consecutive tokens. Storing every window would
// mean about one row per token, so the hashes are winnowed (Schleimer, Wilkerson
// and Aiken, SIGMOD 2003): of each WINNOW_WINDOW consecutive window hashes the
// smallest (rightmost on ties) is kept. Selection depends only on the hash
// sequence, so formatting changes keep the same hashes, and any run of
// matching tokens at least FINGERPRINT_WINDOW_TOKENS + WINNOW_WINDOW - 1 long
// (DUPLICATE_GUARANTEE_TOKENS) is guaranteed to share at least one stored
// hash. About 2 / (WINNOW_WINDOW + 1) of the windows are stored.
//
// Each fingerprint carries the 1-based lines its window spans: start_line is
// the line of the window's first token, end_line the line where its last token
// ends.

/** Tokens per hashed window (k). Shorter blobs have no fingerprints. */
export const FINGERPRINT_WINDOW_TOKENS = 30;

/** Consecutive window hashes per winnowing window (w); the smallest is kept. */
export const WINNOW_WINDOW = 21;

/** Shortest duplicated token run guaranteed to share a fingerprint (k + w - 1). */
export const DUPLICATE_GUARANTEE_TOKENS = FINGERPRINT_WINDOW_TOKENS + WINNOW_WINDOW - 1;

/** Normalised token for every identifier (rule 4). */
export const IDENTIFIER_TOKEN = '$id';

/** Normalised token for every literal (rule 3). */
export const LITERAL_TOKEN = '$lit';

/** Leaf tokens dropped as formatting (rule 5). */
export const DROPPED_TOKENS = Object.freeze(new Set([';', ',']));

/** Named node types that are comments (rule 2). Shared with todos.js. */
export const COMMENT_TYPE_RE = /comment|^marginalia$/;

/** Named node types that are literals, kept whole as one token (rule 3). */
export const LITERAL_TYPE_RE =
  /string|_literal$|^literal$|^char$|^number$|^integer$|^float$|^(true|false|null|nil|none|undefined)$|^regex$|^jsx_text$|^dollar_quote$/;

/** Named leaf types that are identifiers (rule 4). */
export const IDENTIFIER_TYPE_RE = /identifier|^label_name$/;

// Rolling-hash arithmetic: modulus the Mersenne prime 2^31 - 1 so every hash
// fits a SQLite INTEGER and every intermediate product stays below 2^53.
const MOD = 2147483647;
const BASE = 1000003;

/** (a * b) mod MOD for 0 <= a, b < MOD, exact in doubles. */
function mulMod(a, b) {
  const hi = Math.floor(b / 65536);
  const lo = b % 65536;
  return (((a * hi) % MOD) * 65536 + a * lo) % MOD;
}

/** 32-bit FNV-1a of a token string, reduced into [0, MOD). */
function tokenHash(token) {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % MOD;
}

const tokenHashCache = new Map();
function cachedTokenHash(token) {
  let h = tokenHashCache.get(token);
  if (h === undefined) {
    h = tokenHash(token);
    tokenHashCache.set(token, h);
  }
  return h;
}

/**
 * Walks a syntax tree once and returns its normalised tokens (rules 1–6) and
 * its comments. Comments are returned for todos.js so both come from one walk.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {{tokens: Array<{token: string, startLine: number, endLine: number}>,
 *            comments: Array<{text: string, line: number}>}}
 */
export function scanTokens(root) {
  const tokens = [];
  const comments = [];
  const cursor = root.walk();
  try {
    for (;;) {
      const type = cursor.nodeType;
      const named = cursor.nodeIsNamed;
      let token = null;
      let descend = false;
      if (named && COMMENT_TYPE_RE.test(type)) {
        comments.push({ text: cursor.nodeText, line: cursor.startPosition.row + 1 });
      } else if (named && LITERAL_TYPE_RE.test(type)) {
        token = LITERAL_TOKEN;
      } else if (cursor.gotoFirstChild()) {
        descend = true;
      } else if (cursor.startIndex !== cursor.endIndex) {
        // A leaf (rules 1, 4, 5, 6).
        if (named && IDENTIFIER_TYPE_RE.test(type)) token = IDENTIFIER_TOKEN;
        else if (!DROPPED_TOKENS.has(type) && type.trim() !== '') token = type;
      }
      if (token !== null) {
        tokens.push({ token, startLine: cursor.startPosition.row + 1, endLine: cursor.endPosition.row + 1 });
      }
      if (descend) continue;
      // Next sibling, or climb until one exists.
      let moved = cursor.gotoNextSibling();
      while (!moved) {
        if (!cursor.gotoParent()) return { tokens, comments };
        moved = cursor.gotoNextSibling();
      }
    }
  } finally {
    cursor.delete();
  }
}

/**
 * Rolling window hashes over a token list, winnowed.
 *
 * @param {Array<{token: string, startLine: number, endLine: number}>} tokens
 * @returns {Array<{hash: number, startLine: number, endLine: number}>} in token order
 */
export function fingerprintTokens(tokens) {
  const k = FINGERPRINT_WINDOW_TOKENS;
  const n = tokens.length - k + 1;
  if (n <= 0) return [];

  const th = tokens.map((t) => cachedTokenHash(t.token));
  // BASE^(k-1) mod MOD, the weight of the token leaving the window.
  let outWeight = 1;
  for (let i = 0; i < k - 1; i++) outWeight = mulMod(outWeight, BASE);

  const windows = new Array(n);
  let h = 0;
  for (let i = 0; i < k; i++) h = (mulMod(h, BASE) + th[i]) % MOD;
  windows[0] = h;
  for (let i = 1; i < n; i++) {
    h = (h - mulMod(th[i - 1], outWeight) + MOD) % MOD;
    h = (mulMod(h, BASE) + th[i + k - 1]) % MOD;
    windows[i] = h;
  }

  // Winnowing: the rightmost minimum of each WINNOW_WINDOW-wide range, each
  // selected window recorded once.
  const w = Math.min(WINNOW_WINDOW, n);
  const out = [];
  let last = -1;
  for (let start = 0; start + w <= n; start++) {
    let min = start;
    for (let j = start + 1; j < start + w; j++) if (windows[j] <= windows[min]) min = j;
    if (min !== last) {
      out.push({ hash: windows[min], startLine: tokens[min].startLine, endLine: tokens[min + k - 1].endLine,
        startToken: min, endToken: min + k });
      last = min;
    }
  }
  return out;
}

/**
 * Fingerprints for one parsed tree.
 *
 * @param {import('web-tree-sitter').Node} root
 */
export function extractFingerprints(root) {
  return fingerprintTokens(scanTokens(root).tokens);
}
