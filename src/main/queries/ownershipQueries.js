// Read-only ownership queries for epic 4: the Hotspots inspector's file
// ownership (Authors, Top owner, Bus factor, Top Authors bars; FR-026) and the
// Files blame-age strip (FR-028). Over metric_file / metric_ownership (written
// by Transform, src/worker/stages/transform.js) and raw_blame_range /
// raw_commit / raw_author for one analysed commit. Nothing writes. The
// Hotspots Ownership metric itself is in historyQueries.getHotspots
// (src/shared/history/hotspotMetrics.js, ownershipScore).
//
// No blame: when history is unavailable (shallow clone, git error, not
// analysed; see historyQueries.getHistoryStatus), or the file was not blamed
// (binary, generated, empty, blame failed), or the path is not at the commit,
// both queries return nulls and empty lists, never an error. Blame rows left
// by an earlier run are not shown while history is unavailable, matching
// Transform, which leaves ownership NULL then.
import { getHistoryStatus } from './historyQueries.js';

function requirePath(filePath) {
  if (typeof filePath !== 'string') throw new TypeError('ownershipQueries: path must be a string');
}

function clampLimit(limit) {
  if (limit === undefined || limit === null) return null;
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.floor(n);
}

function headCommittedAt(db, commitSha) {
  return db.prepare('SELECT committed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha)?.committed_at ?? null;
}

function fileLines(db, commitSha, filePath) {
  return (
    db
      .prepare(
        `SELECT b.line_count FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
          WHERE t.commit_sha = ? AND t.path = ?`,
      )
      .get(commitSha, filePath)?.line_count ?? null
  );
}

/**
 * One file's line ownership at the analysed commit: author count, bus factor
 * (fewest authors owning at least 50% of lines), top owner and the authors
 * ordered by lines owned (largest first, ties by lowest author id), each with
 * lines owned, share (0..1) and commits touching the file (following renames).
 * Authors are raw_author rows as-is (same name and email = same author).
 *
 * `blamed` is false, and the ownership fields null / empty, when the file has
 * no ownership (see the module comment).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @param {{limit?: number}} [options]  limit the authors list (default: every author); authorCount is always the total
 * @returns {{commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *            authorCount: number|null, busFactor: number|null,
 *            topOwner: {name: string, email: string, share: number} | null,
 *            authors: Array<{name: string, email: string, linesOwned: number, share: number, commitCount: number}>}}
 */
export function getFileOwnership(db, commitSha, filePath, options = {}) {
  requirePath(filePath);
  const status = getHistoryStatus(db, commitSha);
  const empty = {
    commitSha,
    path: filePath,
    historyAvailable: status.available,
    blamed: false,
    lines: fileLines(db, commitSha, filePath),
    authorCount: null,
    busFactor: null,
    topOwner: null,
    authors: [],
  };
  if (!status.available) return empty;

  const row = db
    .prepare(
      `SELECT m.author_count, m.bus_factor, m.top_owner_share, a.name AS top_name, a.email AS top_email
         FROM metric_file m LEFT JOIN raw_author a ON a.id = m.top_owner_id
        WHERE m.commit_sha = ? AND m.path = ?`,
    )
    .get(commitSha, filePath);
  if (!row || row.author_count === null) return empty;

  const limit = clampLimit(options?.limit);
  const authors = db
    .prepare(
      `SELECT a.name, a.email, o.lines_owned, o.share, o.commit_count
         FROM metric_ownership o JOIN raw_author a ON a.id = o.author_id
        WHERE o.commit_sha = ? AND o.path = ?
        ORDER BY o.lines_owned DESC, o.author_id
        LIMIT ?`,
    )
    .all(commitSha, filePath, limit ?? -1)
    .map((r) => ({ name: r.name, email: r.email, linesOwned: r.lines_owned, share: r.share, commitCount: r.commit_count }));

  return {
    ...empty,
    blamed: true,
    authorCount: row.author_count,
    busFactor: row.bus_factor,
    topOwner: row.top_name === null ? null : { name: row.top_name, email: row.top_email, share: row.top_owner_share },
    authors,
  };
}

/**
 * The Files blame-age strip for one path at the analysed commit: its blamed
 * line ranges in line order, each with the blamed commit's sha, authored_at
 * (unix seconds) and author name, so the renderer can colour lines from new to
 * old. `oldestAt` / `newestAt` bound the authored times for the colour scale;
 * `headCommittedAt` is HEAD's commit time. Empty `ranges` (and `blamed`
 * false) when there is no blame (see the module comment).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *            headCommittedAt: number|null, oldestAt: number|null, newestAt: number|null,
 *            ranges: Array<{startLine: number, endLine: number, lineCount: number, sha: string,
 *                           authoredAt: number, authorName: string}>}}
 */
export function getBlameStrip(db, commitSha, filePath) {
  requirePath(filePath);
  const status = getHistoryStatus(db, commitSha);
  const empty = {
    commitSha,
    path: filePath,
    historyAvailable: status.available,
    blamed: false,
    lines: fileLines(db, commitSha, filePath),
    headCommittedAt: headCommittedAt(db, commitSha),
    oldestAt: null,
    newestAt: null,
    ranges: [],
  };
  if (!status.available) return empty;

  const ranges = db
    .prepare(
      `SELECT r.start_line, r.line_count, r.commit_sha, c.authored_at, a.name AS author_name
         FROM raw_tree_entry t
         JOIN raw_blame_range r ON r.blob_sha = t.blob_sha AND r.path = t.path
         JOIN raw_commit c ON c.sha = r.commit_sha
         JOIN raw_author a ON a.id = c.author_id
        WHERE t.commit_sha = ? AND t.path = ?
        ORDER BY r.start_line`,
    )
    .all(commitSha, filePath)
    .map((r) => ({
      startLine: r.start_line,
      endLine: r.start_line + r.line_count - 1,
      lineCount: r.line_count,
      sha: r.commit_sha,
      authoredAt: r.authored_at,
      authorName: r.author_name,
    }));
  if (ranges.length === 0) return empty;

  let oldestAt = Infinity;
  let newestAt = -Infinity;
  for (const r of ranges) {
    if (r.authoredAt < oldestAt) oldestAt = r.authoredAt;
    if (r.authoredAt > newestAt) newestAt = r.authoredAt;
  }
  return { ...empty, blamed: true, oldestAt, newestAt, ranges };
}
