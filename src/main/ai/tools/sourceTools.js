// The source-scope tools (TOOLS-002, epic 36 §3.2 / §3.4, FR-199): file
// contents and the FTS index (raw_blob_content, raw_content_fts).
//
//   search_code  FTS5 over the content of the analysed commit's files, ranked by
//                bm25: one row per matching line, { path, line, location
//                ('path:line'), snippet }; 50 by default, at most 200
//   read_file    a line range of a file at the analysed commit, one { path, line,
//                text } row per line, at most READ_FILE_MAX_LINES (400) lines per
//                call; `total` is the lines in the range asked for
//
// The query never reaches MATCH as written: it is cut into words and each is
// quoted (retrieval.buildFtsQuery, as Ask does), so FTS5 syntax is plain text.
// No row carries a secret's value: lines with a secret finding show its masked
// preview (toolHelpers.maskedLines). Only src/main/ai/tools/ imports this module.
import { getFileContent } from '../../queries/fileQueries.js';
import { buildFtsQuery, extractTerms } from '../retrieval.js';
import { ToolArgumentError } from './metricsTools.js';
import { schema, limitArg, pathArg, pathPrefixArg, escapeLike, maskedLines } from './toolHelpers.js';

/** read_file returns at most this many lines per call. */
export const READ_FILE_MAX_LINES = 400;

/** search_code reads at most this many of the best-ranked files. */
export const SEARCH_MAX_FILES = 200;

/** A snippet is the matching line, cut to this many characters around the first match. */
export const SNIPPET_MAX_CHARS = 240;

const def = (d) => Object.freeze({ scope: 'source', ...d });

function snippetOf(text, terms) {
  const trimmed = text.trim();
  if (trimmed.length <= SNIPPET_MAX_CHARS) return trimmed;
  const lower = trimmed.toLowerCase();
  const at = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0), trimmed.length);
  const start = Math.max(0, Math.min(at - Math.floor(SNIPPET_MAX_CHARS / 3), trimmed.length - SNIPPET_MAX_CHARS));
  const body = trimmed.slice(start, start + SNIPPET_MAX_CHARS);
  return `${start > 0 ? '…' : ''}${body}${start + SNIPPET_MAX_CHARS < trimmed.length ? '…' : ''}`;
}

export const SOURCE_TOOLS = Object.freeze([
  def({
    name: 'search_code',
    description: "Full-text search over the analysed commit's file contents: matching lines as path:line with a snippet.",
    rowCap: 200,
    inputSchema: schema(
      {
        query: { type: 'string', minLength: 1, maxLength: 500, description: 'Words to search for (any of them; FTS5 syntax is treated as text)' },
        path_prefix: pathPrefixArg,
        limit: limitArg(50, 200),
      },
      ['query'],
    ),
    handler(args, { db, commit }) {
      const match = buildFtsQuery(args.query);
      if (match === null) return { rows: [], total: 0, truncated: false };
      const terms = extractTerms(args.query);
      const files = db
        .prepare(
          `SELECT t.path, c.content
             FROM raw_content_fts
             JOIN raw_blob_content c ON c.rowid = raw_content_fts.rowid
             JOIN raw_tree_entry t ON t.blob_sha = c.blob_sha AND t.commit_sha = @commit
            WHERE raw_content_fts MATCH @match
              AND (@prefix IS NULL OR t.path LIKE @prefix ESCAPE '\\')
            ORDER BY bm25(raw_content_fts), t.path
            LIMIT @maxFiles`,
        )
        .all({
          commit,
          match,
          prefix: args.path_prefix ? `${escapeLike(args.path_prefix)}%` : null,
          maxFiles: SEARCH_MAX_FILES,
        });
      const limit = args.limit ?? 50;
      const rows = [];
      let total = 0;
      for (const f of files) {
        const raw = f.content.split('\n');
        let masked = null;
        for (let i = 0; i < raw.length; i += 1) {
          const lower = raw[i].toLowerCase();
          if (!terms.some((t) => lower.includes(t))) continue;
          total += 1;
          if (rows.length >= limit) continue;
          masked ??= maskedLines(db, commit, f.path, f.content);
          const line = i + 1;
          rows.push({ path: f.path, line, location: `${f.path}:${line}`, snippet: snippetOf(masked[i] ?? '', terms) });
        }
      }
      return { rows, total, truncated: total > rows.length };
    },
  }),

  def({
    name: 'read_file',
    description: `Lines of a file at the analysed commit (start_line to end_line, at most ${READ_FILE_MAX_LINES} lines per call), secrets masked.`,
    rowCap: READ_FILE_MAX_LINES,
    inputSchema: schema(
      {
        path: pathArg(),
        start_line: { type: 'integer', minimum: 1, description: 'First line (1-based; default 1)' },
        end_line: { type: 'integer', minimum: 1, description: `Last line (default: the end of the file; at most ${READ_FILE_MAX_LINES} lines are returned)` },
      },
      ['path'],
    ),
    handler(args, { db, commit }) {
      const file = getFileContent(db, commit, args.path);
      if (file === null) throw new ToolArgumentError('path', `${JSON.stringify(args.path)} is not a file in the analysed commit`);
      if (file.content === null) throw new ToolArgumentError('path', `${JSON.stringify(args.path)} is a binary file`);
      const lines = file.content === '' ? [] : maskedLines(db, commit, args.path, file.content);
      const start = args.start_line ?? 1;
      if (start > Math.max(lines.length, 1)) {
        throw new ToolArgumentError('start_line', `must be at most ${lines.length}, the file's last line`);
      }
      const end = args.end_line ?? lines.length;
      if (end < start) throw new ToolArgumentError('end_line', 'must not be before start_line');
      const last = Math.min(end, lines.length);
      const total = Math.max(0, last - start + 1);
      const shownLast = Math.min(last, start + READ_FILE_MAX_LINES - 1);
      const rows = [];
      for (let line = start; line <= shownLast; line += 1) rows.push({ path: args.path, line, text: lines[line - 1] });
      return { rows, total, truncated: total > rows.length };
    },
  }),
]);
