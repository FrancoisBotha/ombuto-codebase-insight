// TODO / FIXME / HACK / XXX comments (CQUAL-001, FR-042), written to raw_todo.
//
// Only comment nodes are scanned (COMMENT_TYPE_RE in fingerprints.js), so tags
// inside string literals, Python docstrings and JSX text are never reported.
// Tags are matched upper-case and as whole words (`todo`, `TODOS` and `XXXL`
// do not count). Each comment line holds at most one tag (raw_todo's key is
// blob_sha + line); the first on the line wins. `text` is the rest of the line
// after the tag, with a leading `:` or `-` and a trailing `*/` removed, trimmed.
import { scanTokens } from './fingerprints.js';

/** Tags recorded in raw_todo.tag. */
export const TODO_TAGS = Object.freeze(['TODO', 'FIXME', 'HACK', 'XXX']);

const TAG_RE = new RegExp(`\\b(${TODO_TAGS.join('|')})\\b(.*)$`);

/**
 * Tags in one comment's text.
 *
 * @param {string} text   the comment, delimiters included
 * @param {number} line   1-based line the comment starts on
 * @returns {Array<{line: number, tag: string, text: string}>}
 */
export function todosFromComment(text, line) {
  const out = [];
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = TAG_RE.exec(lines[i]);
    if (!m) continue;
    const rest = m[2]
      .replace(/\*\/\s*$/, '')
      .replace(/^\s*[:\-–—]?/, '')
      .trim();
    out.push({ line: line + i, tag: m[1], text: rest });
  }
  return out;
}

/**
 * Tags in a list of comments, one per line (first wins), in line order.
 *
 * @param {Array<{text: string, line: number}>} comments
 */
export function todosFromComments(comments) {
  const byLine = new Map();
  for (const c of comments) {
    for (const t of todosFromComment(c.text, c.line)) if (!byLine.has(t.line)) byLine.set(t.line, t);
  }
  return [...byLine.values()].sort((a, b) => a.line - b.line);
}

/**
 * Tags in one parsed tree.
 *
 * @param {import('web-tree-sitter').Node} root
 */
export function extractTodos(root) {
  return todosFromComments(scanTokens(root).comments);
}
