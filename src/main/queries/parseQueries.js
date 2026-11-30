// Read-only query behind the Pipeline screen's partial-parse note (CCPP-002,
// epic 53 D2, §6): "n C/C++ files parsed partially (macros)". Extract files
// keeps a C/C++ file whose tree has macro-induced ERROR nodes as
// parse_status = parsed, with a "parsed partially (macros): …" note in
// parse_error (src/worker/parse/extractSymbols.js PARTIAL_PARSE_NOTE). A clean
// parse has no parse_error. Never writes.

/** Languages whose partial parses the note counts. */
const C_FAMILY = ['c', 'cpp'];

/**
 * Number of the commit's files (paths) that are C/C++ blobs parsed partially.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} commitSha
 * @returns {number}
 */
export function getPartialParseCount(db, commitSha) {
  if (typeof commitSha !== 'string' || commitSha === '') return 0;
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND b.parse_status = 'parsed' AND b.parse_error IS NOT NULL
         AND b.language IN (${C_FAMILY.map(() => '?').join(', ')})`,
    )
    .get(commitSha, ...C_FAMILY);
  return row?.n ?? 0;
}

/**
 * The Pipeline screen's parse summary for the commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} commitSha
 * @returns {{partialCFamilyFiles: number}}
 */
export function getParseSummary(db, commitSha) {
  return { partialCFamilyFiles: getPartialParseCount(db, commitSha) };
}
