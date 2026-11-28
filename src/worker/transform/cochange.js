// Co-change pairs (MODST-004, FR-039, NFR-011): files that change together
// over the history window. Fills metric_cochange from raw_commit /
// raw_commit_file (the Epic 3 commit file lists) and the commit's
// metric_import_edge rows.
//
// For every commit in the window (newest first, renames followed to the HEAD
// path exactly as churn does, src/worker/transform/churn.js):
//   - commits with no file rows (merges) are not counted;
//   - commits listing more than MAX_FILES_PER_COMMIT files are skipped
//     entirely (NFR-011): they add no pairs and do not count in any
//     denominator. Mass renames, reformatting and vendoring drops say nothing
//     about coupling, and one 5,000-file commit would otherwise yield 12.5M
//     pairs;
//   - commits with no code file (fileRole 'source' or 'test', STRAC-006,
//     FR-238) are not counted either: a lockfile bump or a docs edit says
//     nothing about how code moves;
//   - every other commit counts once in "commits in window", once for each
//     HEAD code file it touches, and once for each unordered pair of those
//     files.
// Only paths that exist at HEAD are paired: files deleted or renamed away
// before HEAD map to nothing. Only code files (source / test) are paired:
// manifest, lockfile, snapshot, docs, config, data and generated files are
// not, so package.json / package-lock.json pairs do not bury real coupling.
//
// Per pair (path_a < path_b, compared as UTF-8 bytes like SQLite's BINARY
// collation so the table's CHECK holds):
//   co_commits      commits touching both;
//   support         co_commits / commits in window;
//   confidence      co_commits / min(commits touching a, commits touching b);
//   has_import_edge 1 when metric_import_edge has a → b or b → a, else 0
//                   (0 = hidden coupling).
// Pairs with co_commits < MIN_CO_COMMITS or confidence < MIN_CONFIDENCE are
// not stored, keeping the table bounded to couplings worth showing.
import { followRenames, historyAvailable, orderNewestFirst } from './churn.js';
import { fileRole } from '../../shared/files/fileRoles.js';

/** File roles that take part in co-change (epic 48 decision 4). */
export const COCHANGE_ROLES = Object.freeze(['source', 'test']);

/** The role of a path when the caller gives none: from the path alone. */
const roleFromPath = (path) => fileRole({ path });

/**
 * Commits listing more files than this are skipped for co-change (NFR-011).
 * 50 keeps a single commit to at most 1,225 pairs.
 */
export const MAX_FILES_PER_COMMIT = 50;

/** A pair must change together in at least this many commits to be stored. */
export const MIN_CO_COMMITS = 3;

/**
 * A pair must have at least this confidence (co_commits over the less-changed
 * file's commits) to be stored.
 */
export const MIN_CONFIDENCE = 0.3;

/** A UTF-8 byte comparator (SQLite BINARY order) with its own encoding cache. */
function bytewiseComparator() {
  const cache = new Map();
  const utf8 = (s) => {
    let b = cache.get(s);
    if (b === undefined) {
      b = Buffer.from(s, 'utf8');
      cache.set(s, b);
    }
    return b;
  };
  return (a, b) => (a === b ? 0 : Buffer.compare(utf8(a), utf8(b)));
}

/**
 * Computes co-change pairs from history walked newest first. Pure.
 *
 * @param {object} args
 * @param {Iterable<string>} args.headPaths  paths at HEAD
 * @param {Array<{sha: string, files: Array<{path: string, oldPath: string|null, changeType: string}>}>} args.commitsNewestFirst
 *        commits in the history window, newest first
 * @param {Iterable<{fromPath: string, toPath: string}>} [args.importEdges]  the commit's import edges
 * @param {(path: string) => string} [args.roleOf]  fileRole of a path (default: from the path alone);
 *        only COCHANGE_ROLES paths are paired
 * @param {number} [args.maxFilesPerCommit]
 * @param {number} [args.minCoCommits]
 * @param {number} [args.minConfidence]
 * @returns {Array<{pathA: string, pathB: string, coCommits: number, support: number, confidence: number, hasImportEdge: 0|1}>}
 *          sorted by pathA, pathB
 */
export function computeCochange({
  headPaths,
  commitsNewestFirst,
  importEdges = [],
  roleOf = roleFromPath,
  maxFilesPerCommit = MAX_FILES_PER_COMMIT,
  minCoCommits = MIN_CO_COMMITS,
  minConfidence = MIN_CONFIDENCE,
}) {
  const cmpBytes = bytewiseComparator();
  const commits = [...commitsNewestFirst];
  const codeCache = new Map();
  const isCode = (path) => {
    let code = codeCache.get(path);
    if (code === undefined) codeCache.set(path, (code = COCHANGE_ROLES.includes(roleOf(path))));
    return code;
  };
  const counted = (c) => c.files.length > 0 && c.files.length <= maxFilesPerCommit && c.files.some((f) => isCode(f.path));
  const headCode = [...headPaths].filter(isCode);

  let windowCommits = 0;
  for (const c of commits) if (counted(c)) windowCommits++;
  if (windowCommits === 0) return [];

  // HEAD paths touched per counted commit. Skipped commits still go through
  // followRenames so their renames keep the name map right.
  const touched = new Map(); // sha → Set<headPath>
  followRenames(headCode, commits, (head, commit) => {
    if (!counted(commit)) return;
    let set = touched.get(commit.sha);
    if (!set) touched.set(commit.sha, (set = new Set()));
    set.add(head);
  });

  const fileCommits = new Map(); // headPath → commits touching it
  const coCommits = new Map(); // a \0 b → commits touching both
  for (const set of touched.values()) {
    const heads = [...set].sort(cmpBytes);
    for (const h of heads) fileCommits.set(h, (fileCommits.get(h) ?? 0) + 1);
    for (let i = 0; i < heads.length; i++) {
      for (let j = i + 1; j < heads.length; j++) {
        const key = `${heads[i]}\0${heads[j]}`;
        coCommits.set(key, (coCommits.get(key) ?? 0) + 1);
      }
    }
  }

  const edgeSet = new Set();
  for (const e of importEdges) edgeSet.add(`${e.fromPath}\0${e.toPath}`);

  const rows = [];
  for (const [key, co] of coCommits) {
    if (co < minCoCommits) continue;
    const [pathA, pathB] = key.split('\0');
    const confidence = co / Math.min(fileCommits.get(pathA), fileCommits.get(pathB));
    if (confidence < minConfidence) continue;
    rows.push({
      pathA,
      pathB,
      coCommits: co,
      support: co / windowCommits,
      confidence,
      hasImportEdge: edgeSet.has(key) || edgeSet.has(`${pathB}\0${pathA}`) ? 1 : 0,
    });
  }
  rows.sort((x, y) => cmpBytes(x.pathA, y.pathA) || cmpBytes(x.pathB, y.pathB));
  return rows;
}

/**
 * Reads the analysed commit's history window from raw_commit /
 * raw_commit_file and returns its co-change pairs. Empty when history is not
 * available (shallow or unreadable, or no raw_commit rows at all). The window
 * starts at raw_snapshot.history_since (NULL = full history).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, runId?: number|null, headPaths: Iterable<string>,
 *          importEdges?: Iterable<{fromPath: string, toPath: string}>,
 *          roleOf?: (path: string) => string}} args
 * @returns {ReturnType<typeof computeCochange>}
 */
export function loadCochange(db, { commitSha, runId = null, headPaths, importEdges = [], roleOf = roleFromPath }) {
  if (!historyAvailable(db, commitSha, runId)) return [];

  const since = db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').pluck().get(commitSha) ?? null;
  const commits = db
    .prepare('SELECT sha, parent_shas, committed_at FROM raw_commit')
    .all()
    .map((r) => ({
      sha: r.sha,
      parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '),
      committedAt: r.committed_at,
    }));
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const filesOf = db.prepare('SELECT path, old_path, change_type FROM raw_commit_file WHERE commit_sha = ?');
  const window = orderNewestFirst(commitSha, commits)
    .filter((sha) => since === null || bySha.get(sha).committedAt >= since)
    .map((sha) => ({
      sha,
      files: filesOf.all(sha).map((r) => ({ path: r.path, oldPath: r.old_path, changeType: r.change_type })),
    }));

  return computeCochange({ headPaths, commitsNewestFirst: window, importEdges, roleOf });
}
