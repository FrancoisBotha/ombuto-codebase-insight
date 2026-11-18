// TODO age from blame (CQUAL-005, FR-046), for the Code Quality Docs & TODOs
// tab and any other query that needs it. Read-only.
//
// Each raw_todo row of a commit's files is joined to the raw_blame_range
// covering its line, for the exact (blob, path) at that commit, and through it
// to raw_commit: the TODO's age is the date of the commit that last wrote the
// line (authored_at, as git blame reports it; committed_at is returned too).
// A TODO in a file that was not blamed (blame skipped, failed, or history
// unavailable) has NULL dates: its age is unknown, never "new".
// Generated and vendored blobs are left out (they are never TODO-scanned, and
// this filter keeps it so for rows left by older runs).

/**
 * CTE `todo_age` over the TODOs of `@commitSha`: path, line, tag, text,
 * blame_sha, authored_at, committed_at (the last three NULL when unblamed).
 * Prepend to a query and bind `{ commitSha }`.
 */
export const TODO_AGE_CTE = `
  WITH todo_age AS (
    SELECT e.path AS path, td.line AS line, td.tag AS tag, td.text AS text,
           r.commit_sha AS blame_sha, c.authored_at AS authored_at, c.committed_at AS committed_at
    FROM raw_todo td
    JOIN raw_tree_entry e ON e.blob_sha = td.blob_sha AND e.commit_sha = @commitSha
    JOIN raw_blob b ON b.blob_sha = td.blob_sha AND b.is_generated = 0
    LEFT JOIN raw_blame_range r
      ON r.blob_sha = e.blob_sha AND r.path = e.path
     AND td.line >= r.start_line AND td.line < r.start_line + r.line_count
    LEFT JOIN raw_commit c ON c.sha = r.commit_sha
  )`;

/**
 * Every TODO / FIXME / HACK / XXX of the commit with the blame commit and its
 * dates (unix seconds), ordered by path and line.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{path?: string}} [options]  restrict to one file
 * @returns {Array<{path: string, line: number, tag: string, text: string,
 *                  blameSha: string|null, authoredAt: number|null, committedAt: number|null}>}
 */
export function listTodosWithAge(db, commitSha, options = {}) {
  const byPath = typeof options.path === 'string';
  const rows = db
    .prepare(
      `${TODO_AGE_CTE}
       SELECT path, line, tag, text, blame_sha, authored_at, committed_at
       FROM todo_age
       ${byPath ? 'WHERE path = @path' : ''}
       ORDER BY path, line`,
    )
    .all(byPath ? { commitSha, path: options.path } : { commitSha });
  return rows.map((r) => ({
    path: r.path,
    line: r.line,
    tag: r.tag,
    text: r.text,
    blameSha: r.blame_sha ?? null,
    authoredAt: r.authored_at ?? null,
    committedAt: r.committed_at ?? null,
  }));
}

/**
 * Whole days from a TODO's blame date to `nowSec` (both unix seconds); 0 for
 * a date in the future, null when the date is unknown.
 *
 * @param {number|null|undefined} atSec
 * @param {number} nowSec
 * @returns {number|null}
 */
export function todoAgeDays(atSec, nowSec) {
  if (atSec === null || atSec === undefined || !Number.isFinite(atSec)) return null;
  return Math.max(0, Math.floor((nowSec - atSec) / 86_400));
}
