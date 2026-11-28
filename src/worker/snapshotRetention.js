// Snapshot retention and pruning of unreferenced raw rows (epic 14 FR-088,
// TREND-003). Architecture §3 ("Snapshots and retention") points here.
//
// Every analysed commit keeps its own raw_snapshot, and with it its
// raw_tree_entry, metric_* and report_* rows (all keyed by the analysed commit
// and ON DELETE CASCADE from raw_snapshot). Re-analysing a commit replaces its
// rows: the stages delete-then-insert per commit_sha. raw_* parse output and
// history are shared between snapshots (keyed by blob and commit sha), so they
// are only deleted once no remaining snapshot needs them.
//
// RETENTION RULE, applied after every run that finishes `done` (a failed run
// prunes nothing):
//
//   1. Which snapshots are kept. A snapshot is kept when
//        a. it is the commit just analysed (always, even on a detached HEAD), or
//        b. it is among the SNAPSHOT_RETENTION_COUNT newest by analysed_at, or
//           it is the newest snapshot of its branch (raw_snapshot.branch, when
//           not NULL), so switching back to a branch still finds its
//           snapshot (FR-091),
//      and, for (b), its commit is still on some ref of the repository
//      (`git for-each-ref --contains`: branches, remote-tracking branches and
//      tags; the reflog does not count). A commit rebased or force-pushed away,
//      or only on a deleted branch, therefore loses its snapshot at the next
//      run. When git cannot tell (not a repository, object gone, git error) the
//      snapshot is kept; the count cap still bounds it.
//      Every other snapshot is deleted, which cascades to its tree entries,
//      metric_*, report_*, pipeline_run / pipeline_stage and ai_* rows.
//
//   2. Which raw rows are then deleted ("unreferenced"):
//        - raw_blame_range rows whose (blob_sha, path) is in no remaining
//          snapshot's raw_tree_entry;
//        - raw_blob rows in no remaining raw_tree_entry and pointed at by no
//          non-cascading foreign key (an AI answer's citation). Their content (and FTS rows, by trigger),
//          symbols, functions, imports, TODOs, fingerprints, blame and
//          lockfile rows go with them by cascade;
//        - raw_commit rows not reachable through parent_shas from any
//          remaining snapshot's commit and not credited by any remaining
//          blame range or secret finding (first_seen_sha): the orphaned
//          commits a rebase or force-push leaves behind. Their
//          raw_commit_file rows go by cascade. Skipped entirely when a
//          remaining snapshot's own commit is not in raw_commit (shallow or
//          skipped history, or an all-excluded HEAD): its ancestry is then
//          unknown and nothing could be safely called unreachable;
//        - raw_author rows no remaining commit, metric_file, metric_ownership
//          or report_hotspot row points at, and that are not the identity of
//          another author (metric_author.identity_id). Their own
//          metric_author row goes with them by cascade.
//      Lookup caches that are not per snapshot (raw_package,
//      raw_package_version, raw_advisory, raw_advisory_query) are kept: they
//      are refreshed by their own freshness windows.
//
// Keeping every commit reachable from a remaining snapshot preserves the
// invariant incremental history relies on (extract_history's known tips have
// their whole ancestry in raw_commit).
import { runGitSync as defaultRunGitSync } from '../shared/git/gitRunner.js';

/** Newest snapshots kept regardless of branch (rule 1b). */
export const SNAPSHOT_RETENTION_COUNT = 30;

const SHA_RE = /^[0-9a-f]{7,64}$/i;

/**
 * A checker for rule 1's "still on some ref": true when a ref contains the
 * commit, false when git says none does, null when git cannot tell.
 *
 * @param {string} repoPath
 * @param {{runGitSync?: Function}} [deps]
 * @returns {(sha: string) => boolean|null}
 */
export function createCommitOnRefChecker(repoPath, { runGitSync = defaultRunGitSync } = {}) {
  return (sha) => {
    if (typeof repoPath !== 'string' || repoPath === '' || !SHA_RE.test(sha)) return null;
    try {
      const { stdout } = runGitSync(['for-each-ref', '--count=1', '--contains', sha, '--format=%(refname)'], {
        cwd: repoPath,
        encoding: 'utf8',
      });
      return String(stdout).trim() !== '';
    } catch {
      // Unknown object, not a repository, git missing: keep the snapshot.
      return null;
    }
  };
}

const splitParents = (text) => (text === '' ? [] : text.split(' '));

/**
 * Applies the retention rule above for a run of `commitSha` that finished.
 * One transaction. Returns what it deleted.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, repoPath?: string, keepCount?: number,
 *          isCommitOnRef?: (sha: string) => boolean|null}} args
 * @returns {{snapshotsDeleted: number, blameRangesDeleted: number, blobsDeleted: number,
 *            commitsDeleted: number, authorsDeleted: number}}
 */
export function applySnapshotRetention(db, { commitSha, repoPath, keepCount = SNAPSHOT_RETENTION_COUNT, isCommitOnRef } = {}) {
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('applySnapshotRetention: commitSha is required');
  const onRef = typeof isCommitOnRef === 'function' ? isCommitOnRef : createCommitOnRefChecker(repoPath);
  const cap = Number.isInteger(keepCount) && keepCount > 0 ? keepCount : SNAPSHOT_RETENTION_COUNT;

  // Rule 1: pick the snapshots to keep. git runs here, outside the write
  // transaction, and only for snapshots the count / branch rule would keep.
  const all = db.prepare('SELECT commit_sha AS sha, branch FROM raw_snapshot ORDER BY analysed_at DESC, rowid DESC').all();
  const seenBranches = new Set();
  const drop = [];
  all.forEach((s, rank) => {
    const newestOfBranch = s.branch !== null && !seenBranches.has(s.branch);
    if (s.branch !== null) seenBranches.add(s.branch);
    if (s.sha === commitSha) return;
    const candidate = rank < cap || newestOfBranch;
    if (!candidate || onRef(s.sha) === false) drop.push(s.sha);
  });

  return db.transaction(() => {
    const stats = { snapshotsDeleted: 0, blameRangesDeleted: 0, blobsDeleted: 0, commitsDeleted: 0, authorsDeleted: 0 };
    const deleteSnapshot = db.prepare('DELETE FROM raw_snapshot WHERE commit_sha = ?');
    for (const sha of drop) stats.snapshotsDeleted += deleteSnapshot.run(sha).changes;

    // Rule 2: unreferenced raw rows.
    stats.blameRangesDeleted = db
      .prepare(
        `DELETE FROM raw_blame_range
          WHERE NOT EXISTS (SELECT 1 FROM raw_tree_entry t
                             WHERE t.blob_sha = raw_blame_range.blob_sha AND t.path = raw_blame_range.path)`,
      )
      .run().changes;

    stats.blobsDeleted = pruneUnreferencedBlobs(db);

    stats.commitsDeleted = pruneUnreachableCommits(db);

    stats.authorsDeleted = db
      .prepare(
        `DELETE FROM raw_author
          WHERE NOT EXISTS (SELECT 1 FROM raw_commit c WHERE c.author_id = raw_author.id)
            AND NOT EXISTS (SELECT 1 FROM raw_commit c WHERE c.committer_id = raw_author.id)
            AND NOT EXISTS (SELECT 1 FROM metric_file f WHERE f.top_owner_id = raw_author.id)
            AND NOT EXISTS (SELECT 1 FROM metric_ownership o WHERE o.author_id = raw_author.id)
            AND NOT EXISTS (SELECT 1 FROM report_hotspot h WHERE h.top_owner_id = raw_author.id)
            AND NOT EXISTS (SELECT 1 FROM metric_author m WHERE m.identity_id = raw_author.id AND m.author_id <> raw_author.id)`,
      )
      .run().changes;
    return stats;
  })();
}

const isForeignKeyError = (err) => err?.code === 'SQLITE_CONSTRAINT_FOREIGNKEY';

/**
 * Deletes raw_blob rows in no remaining raw_tree_entry (rule 2). A blob that a
 * non-cascading foreign key still points at (an AI citation of a kept answer)
 * makes its own DELETE fail; that blob is kept and the rest go on. The
 * pipeline never names ai_* tables (NFR-018/021), so the constraint does the
 * check. Returns the number deleted.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {number}
 */
function pruneUnreferencedBlobs(db) {
  const candidates = db
    .prepare('SELECT blob_sha FROM raw_blob b WHERE NOT EXISTS (SELECT 1 FROM raw_tree_entry t WHERE t.blob_sha = b.blob_sha)')
    .pluck()
    .all();
  const del = db.prepare('DELETE FROM raw_blob WHERE blob_sha = ?');
  let n = 0;
  for (const sha of candidates) {
    try {
      n += del.run(sha).changes;
    } catch (err) {
      // SQLite rolls back just this statement; the transaction carries on.
      if (!isForeignKeyError(err)) throw err;
    }
  }
  return n;
}

/**
 * Deletes raw_commit rows no remaining snapshot reaches (rule 2). Returns the
 * number deleted; 0 without touching anything when a snapshot's commit is
 * missing from raw_commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {number}
 */
function pruneUnreachableCommits(db) {
  const roots = db.prepare('SELECT commit_sha FROM raw_snapshot').pluck().all();
  const parentsOf = new Map(
    db
      .prepare('SELECT sha, parent_shas FROM raw_commit')
      .all()
      .map((r) => [r.sha, splitParents(r.parent_shas)]),
  );
  if (parentsOf.size === 0) return 0;
  if (roots.some((sha) => !parentsOf.has(sha))) return 0;

  const keep = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const sha = stack.pop();
    if (keep.has(sha) || !parentsOf.has(sha)) continue;
    keep.add(sha);
    for (const p of parentsOf.get(sha)) if (!keep.has(p)) stack.push(p);
  }
  const credited = db
    .prepare(
      `SELECT commit_sha FROM raw_blame_range
       UNION SELECT first_seen_sha FROM metric_secret_finding WHERE first_seen_sha IS NOT NULL`,
    )
    .pluck()
    .all();
  for (const sha of credited) keep.add(sha);

  const del = db.prepare('DELETE FROM raw_commit WHERE sha = ?');
  let n = 0;
  for (const sha of parentsOf.keys()) if (!keep.has(sha)) n += del.run(sha).changes;
  return n;
}
