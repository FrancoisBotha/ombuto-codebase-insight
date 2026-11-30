// Read-only Size & Inventory aggregates that need the parser (FR-015), as a
// companion to inventoryQueries.js (which stays on raw_tree_entry / raw_blob
// and is cheap before any parsing has happened). For one commit:
//
//   lines            code / comment / blank split of every text file. Code is
//                    metric_file.loc (Transform, no blank or comment lines);
//                    blank lines are counted from raw_blob_content; comment
//                    lines are the remainder. Null until Transform has run.
//   linesByLanguage  the same split per raw_blob.language, most lines first.
//   symbols          functions, classes, methods and types from raw_symbol
//                    kinds (SYMBOL_GROUPS), plus the raw per-kind map.
//   largestFunctions raw_function rows by line count, with cyclomatic when
//                    metric_function exists.
//   languageUnits    per language: symbol count, exported symbol count and the
//                    per-kind map. The Inventory card maps kinds to its unit
//                    labels (Classes, Interfaces, Enums, Exports, ...); units
//                    that need more than symbol kinds stay "—" (epic 2 §3).
//   symbols and languageUnits count a Ruby class or module reopened in several
//   files (or twice in one), and a C++ namespace opened in several files, once
//   per qualified name (REOPENABLE_KINDS, RUBY-002, CCPP-003); everything else
//   counts raw_symbol rows. A C++ class declared in its header and defined out
//   of line in its source is one class row already: the source's
//   `Client::send` definitions are methods, not a second class (cpp.js).
//
// Everything is scoped by raw_tree_entry.commit_sha. Nothing writes.

/** raw_symbol kinds behind each Inventory stat-strip count. */
export const SYMBOL_GROUPS = Object.freeze({
  functions: Object.freeze(['function']),
  classes: Object.freeze(['class', 'struct']),
  methods: Object.freeze(['method']),
  types: Object.freeze(['interface', 'type', 'enum']),
});

export const DEFAULT_LARGEST_LIMIT = 10;

const BLOBS_IN_COMMIT = `SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = @commitSha`;

/**
 * Kinds that can be reopened across files, per language: each reopening is
 * its own raw_symbol row with the same qualified name, so these count once per
 * qualified name (exported when any row is). Ruby classes and modules
 * (RUBY-002, epic 30 §10); C++ namespaces (CCPP-003), which a header and its
 * source both open. Other kinds count rows.
 */
export const REOPENABLE_KINDS = Object.freeze({ ruby: Object.freeze(['class', 'module']), cpp: Object.freeze(['namespace']) });
export const REOPENABLE_LANGUAGES = Object.freeze(Object.keys(REOPENABLE_KINDS));
const REOPENABLE = `(${Object.entries(REOPENABLE_KINDS)
  .map(([language, kinds]) => `(coalesce(language, '') = '${language}' AND kind IN (${kinds.map((k) => `'${k}'`).join(', ')}))`)
  .join(' OR ')})`;

/**
 * The commit's symbols as (language, kind, is_exported) rows, one per raw_symbol
 * row except reopenable classes / modules, which give one row per qualified name.
 */
const SYMBOLS_IN_COMMIT = `
  WITH syms AS (
    SELECT b.language, s.kind, s.qualified_name, s.name, s.is_exported
    FROM raw_symbol s JOIN raw_blob b ON b.blob_sha = s.blob_sha
    WHERE s.blob_sha IN (${BLOBS_IN_COMMIT})
  ),
  counted AS (
    SELECT language, kind, is_exported FROM syms
    WHERE NOT (${REOPENABLE})
    UNION ALL
    SELECT language, kind, max(is_exported) FROM syms
    WHERE ${REOPENABLE}
    GROUP BY language, kind, coalesce(qualified_name, name)
  )`;

function clampLimit(limit, fallback) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 1000);
}

/** Blank lines in a text, with the same line splitting as countLoc / countLines. */
export function countBlankLines(text) {
  if (typeof text !== 'string' || text === '') return 0;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let blank = 0;
  for (const line of lines) if (line.trim() === '') blank++;
  return blank;
}

function getLineSplit(db, commitSha) {
  const { total } = db
    .prepare(
      `SELECT coalesce(sum(b.line_count), 0) AS total
       FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND b.is_binary = 0`,
    )
    .get(commitSha);

  // Only files Transform has measured (metric_file) have a code count; before
  // that there is nothing to split and the split is "not analysed yet".
  const rows = db
    .prepare(
      `SELECT b.language, b.line_count, f.loc, c.content
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN metric_file f ON f.commit_sha = t.commit_sha AND f.path = t.path
       LEFT JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND b.is_binary = 0`,
    )
    .iterate(commitSha);

  const byLanguage = new Map();
  let analysed = false;
  let code = 0;
  let comment = 0;
  let blank = 0;
  for (const r of rows) {
    analysed = true;
    const fileBlank = Math.min(r.line_count, countBlankLines(r.content));
    const fileCode = Math.min(r.loc, r.line_count - fileBlank);
    const fileComment = Math.max(0, r.line_count - fileCode - fileBlank);
    code += fileCode;
    comment += fileComment;
    blank += fileBlank;
    const lang = byLanguage.get(r.language) ?? { language: r.language, files: 0, total: 0, code: 0, comment: 0, blank: 0 };
    lang.files++;
    lang.total += r.line_count;
    lang.code += fileCode;
    lang.comment += fileComment;
    lang.blank += fileBlank;
    byLanguage.set(r.language, lang);
  }

  const linesByLanguage = [...byLanguage.values()].sort(
    (a, b) => b.total - a.total || b.files - a.files || String(a.language).localeCompare(String(b.language)),
  );
  return {
    lines: analysed ? { total, code, comment, blank } : { total, code: null, comment: null, blank: null },
    linesByLanguage,
  };
}

function getSymbolCounts(db, commitSha) {
  const kinds = {};
  for (const r of db.prepare(`${SYMBOLS_IN_COMMIT} SELECT kind, count(*) AS n FROM counted GROUP BY kind`).all({ commitSha })) {
    kinds[r.kind] = r.n;
  }
  const sumOf = (group) => group.reduce((n, k) => n + (kinds[k] ?? 0), 0);
  return {
    functions: sumOf(SYMBOL_GROUPS.functions),
    classes: sumOf(SYMBOL_GROUPS.classes),
    methods: sumOf(SYMBOL_GROUPS.methods),
    types: sumOf(SYMBOL_GROUPS.types),
    kinds,
  };
}

function getLargestFunctions(db, commitSha, limit) {
  return db
    .prepare(
      `SELECT s.id AS symbol_id, s.kind, s.name, s.qualified_name, s.start_line, s.end_line,
              min(t.path) AS path, r.line_count, m.cyclomatic
       FROM raw_function r
       JOIN raw_symbol s ON s.id = r.symbol_id
       JOIN raw_tree_entry t ON t.blob_sha = r.blob_sha AND t.commit_sha = @commitSha
       LEFT JOIN metric_function m ON m.symbol_id = r.symbol_id
       GROUP BY s.id
       ORDER BY r.line_count DESC, path, s.start_line
       LIMIT @limit`,
    )
    .all({ commitSha, limit })
    .map((r) => ({
      symbolId: r.symbol_id,
      name: r.name,
      qualifiedName: r.qualified_name,
      kind: r.kind,
      path: r.path,
      startLine: r.start_line,
      endLine: r.end_line,
      lines: r.line_count,
      cyclomatic: r.cyclomatic ?? null,
    }));
}

function getLanguageUnits(db, commitSha) {
  const byLanguage = new Map();
  const rows = db
    .prepare(
      `${SYMBOLS_IN_COMMIT}
       SELECT language, kind, count(*) AS n, coalesce(sum(is_exported), 0) AS exports
       FROM counted
       GROUP BY language, kind`,
    )
    .all({ commitSha });
  for (const r of rows) {
    const unit = byLanguage.get(r.language) ?? { language: r.language, symbols: 0, exports: 0, kinds: {} };
    unit.symbols += r.n;
    unit.exports += r.exports;
    unit.kinds[r.kind] = r.n;
    byLanguage.set(r.language, unit);
  }
  return [...byLanguage.values()].sort((a, b) => b.symbols - a.symbols || String(a.language).localeCompare(String(b.language)));
}

/**
 * The parser-derived half of the Size & Inventory screen for one commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{largestLimit?: number}} [options]
 * @returns {{commitSha: string,
 *            lines: {total: number, code: number|null, comment: number|null, blank: number|null},
 *            linesByLanguage: Array<{language: string|null, files: number, total: number, code: number, comment: number, blank: number}>,
 *            symbols: {functions: number, classes: number, methods: number, types: number, kinds: Record<string, number>},
 *            largestFunctions: Array<{symbolId: number, name: string, qualifiedName: string|null, kind: string, path: string,
 *                                     startLine: number, endLine: number, lines: number, cyclomatic: number|null}>,
 *            languageUnits: Array<{language: string|null, symbols: number, exports: number, kinds: Record<string, number>}>}}
 */
export function getInventorySymbols(db, commitSha, options = {}) {
  return {
    commitSha,
    ...getLineSplit(db, commitSha),
    symbols: getSymbolCounts(db, commitSha),
    largestFunctions: getLargestFunctions(db, commitSha, clampLimit(options.largestLimit, DEFAULT_LARGEST_LIMIT)),
    languageUnits: getLanguageUnits(db, commitSha),
  };
}
