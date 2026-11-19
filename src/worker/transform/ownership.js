// Line ownership and bus factor per file at HEAD (FR-025, epic 4). Feeds
// metric_ownership and metric_file.author_count, bus_factor, top_owner_id and
// top_owner_share.
//
// Lines owned come from raw_blame_range (each range's lines credited to the
// author of the commit git blame named) for the exact (blob, path) at the
// analysed commit. Authors are raw_author rows as-is: raw_author is unique on
// (name, email), so only identical name and email merge; no alias guessing.
// commit_count is the number of commits by that author touching the file,
// following renames exactly as churn does (src/worker/transform/churn.js),
// and counting only commits in the history window (raw_snapshot.history_since,
// epic 14 FR-092). Lines owned are not windowed: they describe the file as it
// is at the analysed commit.
//
// A file is "blamed" when it has at least one raw_blame_range row for its
// blob and path. Files without (binary, generated, empty, blame failed, or
// history unavailable) get no ownership: the caller leaves the columns NULL,
// never 0. Pure apart from `loadBlameLines`, which reads raw_* only.
import { followRenames } from './churn.js';

/**
 * Bus factor: the fewest authors, taking the largest owners first, whose
 * combined lines are at least 50% of the file's lines. 0 for a file with no
 * blamed lines.
 *
 * @param {Iterable<number>} linesPerAuthor  lines owned by each author
 * @returns {number}
 */
export function busFactor(linesPerAuthor) {
  const lines = [...linesPerAuthor].filter((n) => n > 0).sort((a, b) => b - a);
  const total = lines.reduce((s, n) => s + n, 0);
  if (total === 0) return 0;
  let covered = 0;
  for (let i = 0; i < lines.length; i++) {
    covered += lines[i];
    if (covered * 2 >= total) return i + 1; // integer test: no float rounding at exactly 50%
  }
  return lines.length; // unreachable: all lines cover 100%
}

/**
 * Ownership summary of one file.
 *
 * @param {Map<number, number>} linesByAuthor  author id -> lines owned (blame)
 * @param {Map<number, number>} commitsByAuthor  author id -> commits touching the file
 * @returns {{owners: Array<{authorId: number, linesOwned: number, commitCount: number, share: number}>,
 *            authorCount: number, busFactor: number, topOwnerId: number|null, topOwnerShare: number|null}}
 *   owners sorted by lines owned, largest first, ties by lowest author id.
 */
export function computeFileOwnership(linesByAuthor, commitsByAuthor) {
  const entries = [...linesByAuthor].filter(([, n]) => n > 0);
  const total = entries.reduce((s, [, n]) => s + n, 0);
  const owners = entries
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([authorId, linesOwned]) => ({
      authorId,
      linesOwned,
      commitCount: commitsByAuthor.get(authorId) ?? 0,
      share: linesOwned / total,
    }));
  return {
    owners,
    authorCount: owners.length,
    busFactor: busFactor(owners.map((o) => o.linesOwned)),
    topOwnerId: owners.length > 0 ? owners[0].authorId : null,
    topOwnerShare: owners.length > 0 ? owners[0].share : null,
  };
}

/**
 * A `followRenames` visitor that counts, per HEAD path, the commits each
 * author made touching that file. Pass `onTouch` to `computeChurn` /
 * `loadFileChurn` to count in the same history walk as churn.
 *
 * @param {Iterable<string>} [onlyPaths]  count only these HEAD paths (default: all touched)
 * @returns {{onTouch: (headPath: string, commit: {sha: string, authorId: number}) => void,
 *            counts: Map<string, Map<number, number>>}}
 */
export function authorCommitCounter(onlyPaths) {
  const counts = new Map();
  const lastSha = new Map();
  const only = onlyPaths ? new Set(onlyPaths) : null;
  if (only) for (const p of only) counts.set(p, new Map());
  return {
    counts,
    onTouch(headPath, commit) {
      if (only && !only.has(headPath)) return;
      if (lastSha.get(headPath) === commit.sha) return; // one commit, one count per file
      lastSha.set(headPath, commit.sha);
      let byAuthor = counts.get(headPath);
      if (!byAuthor) counts.set(headPath, (byAuthor = new Map()));
      byAuthor.set(commit.authorId, (byAuthor.get(commit.authorId) ?? 0) + 1);
    },
  };
}

/**
 * Commits per author per HEAD path from history walked newest first,
 * following renames like churn. Every HEAD path gets a (possibly empty) map.
 *
 * @param {Iterable<string>} headPaths
 * @param {Iterable<{sha: string, authorId: number,
 *          files: Array<{path: string, oldPath: string|null, changeType: string}>}>} commitsNewestFirst
 * @returns {Map<string, Map<number, number>>}
 */
export function countAuthorCommits(headPaths, commitsNewestFirst) {
  const paths = [...headPaths];
  const counter = authorCommitCounter(paths);
  followRenames(paths, commitsNewestFirst, counter.onTouch);
  return counter.counts;
}

/**
 * Lines owned per author per path for the files of `commitSha` that were
 * blamed: raw_blame_range for the tree entry's exact (blob, path), joined to
 * raw_commit.author_id. Paths with no blame rows are absent.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Map<string, Map<number, number>>}
 */
export function loadBlameLines(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT t.path AS path, c.author_id AS authorId, SUM(r.line_count) AS lines
         FROM raw_tree_entry t
         JOIN raw_blame_range r ON r.blob_sha = t.blob_sha AND r.path = t.path
         JOIN raw_commit c ON c.sha = r.commit_sha
        WHERE t.commit_sha = ?
        GROUP BY t.path, c.author_id`,
    )
    .all(commitSha);
  const byPath = new Map();
  for (const r of rows) {
    let m = byPath.get(r.path);
    if (!m) byPath.set(r.path, (m = new Map()));
    m.set(r.authorId, r.lines);
  }
  return byPath;
}
