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
//
// Identities (AUTHID-008, epic 46 FR-229): owners are metric_ownership rows,
// one per identity (metric_author.identity_id), named by the identity's
// display name with its kind and member records; blame ranges carry the
// recorded author name and email plus the identity name and kind. Without
// metric_author rows each record is its own identity, kind human
// (identityQueries.js).
import { getHistoryStatus } from './historyQueries.js';
import { blamedLinesSql, identityColumns, identityJoin, identityMembers, machineShareOf } from './identityQueries.js';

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

/** The file's blamed lines at the commit (raw_blame_range of its tree entry); null when it has none. */
function fileBlamedLines(db, commitSha, filePath) {
  return (
    db.prepare(`SELECT ${blamedLinesSql('t')} AS n FROM raw_tree_entry t WHERE t.commit_sha = ? AND t.path = ?`).get(commitSha, filePath)?.n ?? null
  );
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
 * One file's line ownership at the analysed commit: human author count, bus
 * factor (fewest human identities owning at least 50% of human-owned lines; 0
 * = no human owner), top owner and the owners ordered by lines owned (largest
 * first, ties by lowest identity id), each with lines owned, share (0..1) and
 * commits touching the file (following renames).
 *
 * Owners are identities (AUTHID-008, epic 46 FR-225 / FR-229):
 * `{identityId, name, kind, linesOwned, share, commitCount, members}`, name =
 * metric_author.display_name, kind human | bot | agent, members = the
 * identity's raw_author records as git recorded them. Bot and agent identities
 * are listed (share over all blamed lines) but are never the top owner.
 * `authors` is the same list in the older shape (identity name, the first
 * member's email, linesOwned, share, commitCount). The file's `machineLines`
 * (blamed to a bot or agent), `assistedLines` (a human commit with an agent
 * co-author trailer), `blamedLines` and `machineShare` (machine over blamed)
 * come with them; null without blame.
 *
 * `blamed` is false, and the ownership fields null / empty, when the file has
 * no ownership (see the module comment).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @param {{limit?: number}} [options]  limit the owners list (default: every owner); authorCount is always the total
 * @returns {{commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *            authorCount: number|null, busFactor: number|null,
 *            topOwner: {identityId: number, name: string, email: string, kind: string, share: number} | null,
 *            owners: Array<{identityId: number, name: string, kind: string, linesOwned: number, share: number,
 *                           commitCount: number, members: Array<{name: string, email: string}>}>,
 *            authors: Array<{name: string, email: string|null, linesOwned: number, share: number, commitCount: number}>,
 *            machineLines: number|null, assistedLines: number|null, blamedLines: number|null, machineShare: number|null}}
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
    owners: [],
    authors: [],
    machineLines: null,
    assistedLines: null,
    blamedLines: null,
    machineShare: null,
  };
  if (!status.available) return empty;

  const row = db
    .prepare(
      `SELECT m.author_count, m.bus_factor, m.top_owner_id, m.top_owner_share, m.machine_lines, m.assisted_lines,
              a.email AS top_email, ${identityColumns('a', 'ma', 'top_')}
         FROM metric_file m
         LEFT JOIN raw_author a ON a.id = m.top_owner_id
         ${identityJoin('ma', 'm.top_owner_id')}
        WHERE m.commit_sha = ? AND m.path = ?`,
    )
    .get(commitSha, filePath);
  if (!row || row.author_count === null) return empty;

  const limit = clampLimit(options?.limit);
  const rows = db
    .prepare(
      `SELECT o.author_id, o.lines_owned, o.share, o.commit_count, ${identityColumns('a', 'ma')}
         FROM metric_ownership o
         JOIN raw_author a ON a.id = o.author_id
         ${identityJoin('ma', 'o.author_id')}
        WHERE o.commit_sha = ? AND o.path = ?
        ORDER BY o.lines_owned DESC, o.author_id
        LIMIT ?`,
    )
    .all(commitSha, filePath, limit ?? -1);
  const members = identityMembers(
    db,
    rows.map((r) => r.author_id),
  );
  const owners = rows.map((r) => ({
    identityId: r.author_id,
    name: r.identity_name,
    kind: r.author_kind,
    linesOwned: r.lines_owned,
    share: r.share,
    commitCount: r.commit_count,
    members: members.get(r.author_id) ?? [],
  }));
  const blamedLines = fileBlamedLines(db, commitSha, filePath);
  const machineLines = blamedLines === null ? null : row.machine_lines;

  return {
    ...empty,
    blamed: true,
    authorCount: row.author_count,
    busFactor: row.bus_factor,
    topOwner:
      row.top_owner_id === null || row.top_email === null
        ? null
        : {
            identityId: row.top_owner_id,
            name: row.top_identity_name,
            email: row.top_email,
            kind: row.top_author_kind,
            share: row.top_owner_share,
          },
    owners,
    authors: owners.map((o) => ({
      name: o.name,
      email: o.members[0]?.email ?? null,
      linesOwned: o.linesOwned,
      share: o.share,
      commitCount: o.commitCount,
    })),
    machineLines,
    assistedLines: blamedLines === null ? null : row.assisted_lines,
    blamedLines,
    machineShare: machineShareOf(machineLines, blamedLines),
  };
}

/**
 * The Files blame-age strip for one path at the analysed commit: its blamed
 * line ranges in line order, each with the blamed commit's sha, authored_at
 * (unix seconds), author name and email (as git recorded them) and the
 * author's identity name and kind (human | bot | agent; AUTHID-008), so the
 * renderer can colour lines from new to old. `oldestAt` / `newestAt` bound the authored times for the colour scale;
 * `headCommittedAt` is HEAD's commit time. Empty `ranges` (and `blamed`
 * false) when there is no blame (see the module comment).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *            headCommittedAt: number|null, oldestAt: number|null, newestAt: number|null,
 *            ranges: Array<{startLine: number, endLine: number, lineCount: number, sha: string,
 *                           authoredAt: number, authorName: string, authorEmail: string,
 *                           identityName: string, authorKind: string}>}}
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
      `SELECT r.start_line, r.line_count, r.commit_sha, c.authored_at, a.name AS author_name, a.email AS author_email,
              ${identityColumns('a', 'ma')}
         FROM raw_tree_entry t
         JOIN raw_blame_range r ON r.blob_sha = t.blob_sha AND r.path = t.path
         JOIN raw_commit c ON c.sha = r.commit_sha
         JOIN raw_author a ON a.id = c.author_id
         ${identityJoin('ma', 'c.author_id')}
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
      authorEmail: r.author_email,
      identityName: r.identity_name,
      authorKind: r.author_kind,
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
