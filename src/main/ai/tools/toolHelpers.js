// Shared pieces of the raw, source and ai tools (TOOLS-002, epic 36 §3.2):
// argument schema builders, the row cap and secret masking of file content.
// Only src/main/ai/tools/ imports this module.
import { getFileSecretLines } from '../../queries/secretQueries.js';
import { detect as detectSecrets } from '../../../shared/secretRules.js';

export const COMMIT = Object.freeze({
  type: 'string',
  pattern: '^[0-9a-f]{7,64}$',
  description: 'Analysed commit sha; default: the latest analysed snapshot',
});

export const limitArg = (fallback, max) => ({
  type: 'integer',
  minimum: 1,
  maximum: max,
  description: `Rows to return (default ${fallback}, at most ${max})`,
});

export const pathArg = (description = 'Repo-relative file path') => ({ type: 'string', minLength: 1, maxLength: 1000, description });

export const pathPrefixArg = { type: 'string', maxLength: 1000, description: 'Only paths that start with this text' };

/** An object schema with `commit` and the given properties; nothing else is accepted. */
export function schema(properties, required = []) {
  return { type: 'object', properties: { commit: COMMIT, ...properties }, required, additionalProperties: false };
}

/** The first `limit` of `list` as a tool result. */
export function capped(list, limit, total = list.length) {
  const rows = list.slice(0, limit);
  return { rows, total, truncated: total > rows.length };
}

export const startsWith = (prefix) => (p) => typeof prefix !== 'string' || prefix === '' || p.startsWith(prefix);

/** `%`, `_` and `\` matched literally in a LIKE ... ESCAPE '\' pattern. */
export function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** A blob's content as 1-based lines (a trailing newline adds no line). */
export function splitLines(content) {
  const lines = content.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
}

/**
 * A file's lines with every secret masked, so no tool returns a secret's
 * value (epic 36 §3.2):
 * - a line with a secret finding at the commit (metric_secret_finding, the
 *   Dependencies > Secrets screen's rows) is replaced by its masked preview;
 * - anything else the shared secret rules detect is replaced by their masked
 *   preview, in place.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commit
 * @param {string} path
 * @param {string} content
 * @returns {string[]}
 */
export function maskedLines(db, commit, path, content) {
  const lines = splitLines(content);
  const found = detectSecrets(content);
  for (const f of [...found].reverse()) {
    if (f.line !== f.endLine) {
      for (let l = f.line; l <= f.endLine; l += 1) lines[l - 1] = `[secret masked: ${f.maskedPreview}]`;
      continue;
    }
    const text = lines[f.line - 1];
    if (text === undefined) continue;
    lines[f.line - 1] = `${text.slice(0, f.column - 1)}${f.maskedPreview}${text.slice(f.endColumn - 1)}`;
  }
  const byLine = new Map();
  for (const s of getFileSecretLines(db, commit, path).lines) {
    if (!byLine.has(s.line)) byLine.set(s.line, s.maskedPreview);
  }
  for (const [line, preview] of byLine) {
    if (line >= 1 && line <= lines.length) lines[line - 1] = `[secret masked: ${preview}]`;
  }
  return lines;
}
