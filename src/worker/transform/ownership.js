// Line ownership and bus factor per file at HEAD (FR-025, epic 4). Feeds
// metric_ownership and metric_file.author_count, bus_factor, top_owner_id and
// top_owner_share.
//
// Lines owned come from raw_blame_range (each range's lines credited to the
// author of the commit git blame named) for the exact (blob, path) at the
// analysed commit. Author records are grouped into identities by
// metric_author (epic 46 FR-224 / FR-225, AUTHID-005): one owner row per
// identity, and only human identities count as owners (author count, bus
// factor, top owner). Bot and agent identities keep their rows.
// commit_count is the number of commits by that identity touching the file,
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
import { AUTHOR_KINDS } from '../../shared/history/authorIdentity.js';

const HUMAN = AUTHOR_KINDS.HUMAN;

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
 * Ownership summary of one file over identities (epic 46 FR-225, AUTHID-005).
 *
 * Author records are grouped by identity (metric_author.identity_id): lines
 * and commit counts are summed over an identity's records and the owner row
 * carries the identity id. A human identity's share is its lines over the
 * file's human-owned lines; a bot or agent identity keeps its row, with share
 * = its lines over all blamed lines, but never counts as an owner: author
 * count, bus factor and top owner are over human identities only. A file
 * with no human-owned line has authorCount 0, busFactor 0 ("no human owner")
 * and no top owner. An author missing from `identities` is its own human
 * identity.
 *
 * @param {Map<number, number>} linesByAuthor  author id -> lines owned (blame)
 * @param {Map<number, number>} commitsByAuthor  author id -> commits touching the file
 * @param {Map<number, {identityId: number, kind: string}>} [identities]  author id -> identity (metric_author)
 * @returns {{owners: Array<{authorId: number, linesOwned: number, commitCount: number, share: number, kind: string}>,
 *            authorCount: number, busFactor: number, topOwnerId: number|null, topOwnerShare: number|null}}
 *   owners (authorId = identity id) sorted by lines owned, largest first, ties by lowest id.
 */
export function computeFileOwnership(linesByAuthor, commitsByAuthor, identities = new Map()) {
  const identityOf = (authorId) => identities.get(authorId) ?? { identityId: authorId, kind: HUMAN };
  const byIdentity = new Map(); // identity id -> { authorId, linesOwned, commitCount, kind }
  const entryOf = (authorId) => {
    const { identityId, kind } = identityOf(authorId);
    let e = byIdentity.get(identityId);
    if (!e) byIdentity.set(identityId, (e = { authorId: identityId, linesOwned: 0, commitCount: 0, kind }));
    return e;
  };
  for (const [authorId, n] of linesByAuthor) if (n > 0) entryOf(authorId).linesOwned += n;
  for (const [authorId, n] of commitsByAuthor) {
    const e = byIdentity.get(identityOf(authorId).identityId);
    if (e) e.commitCount += n; // only identities that own lines get a row
  }
  const entries = [...byIdentity.values()];
  const total = entries.reduce((s, e) => s + e.linesOwned, 0);
  const humans = entries.filter((e) => e.kind === HUMAN);
  const humanTotal = humans.reduce((s, e) => s + e.linesOwned, 0);
  const owners = entries
    .sort((a, b) => b.linesOwned - a.linesOwned || a.authorId - b.authorId)
    .map((e) => ({
      authorId: e.authorId,
      linesOwned: e.linesOwned,
      commitCount: e.commitCount,
      share: e.linesOwned / (e.kind === HUMAN ? humanTotal : total),
      kind: e.kind,
    }));
  const top = owners.find((o) => o.kind === HUMAN) ?? null;
  return {
    owners,
    authorCount: humans.length,
    busFactor: busFactor(humans.map((e) => e.linesOwned)),
    topOwnerId: top ? top.authorId : null,
    topOwnerShare: top ? top.share : null,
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

/**
 * Author id -> identity from metric_author (written earlier in the same
 * Transform). Empty when the table is empty (history unavailable).
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {Map<number, {identityId: number, kind: string}>}
 */
export function loadAuthorIdentities(db) {
  const rows = db.prepare('SELECT author_id AS authorId, identity_id AS identityId, kind FROM metric_author').all();
  return new Map(rows.map((r) => [r.authorId, { identityId: r.identityId, kind: r.kind }]));
}
