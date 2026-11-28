// Read-only Commit History queries for epic 4 (FR-027): the stat strip, the
// 26-week activity heatmap, the reverts and review-concentration insight
// cards, the paginated commit list behind the git graph, and the commit
// inspector. Over raw_commit / raw_commit_file / raw_author for one analysed
// commit, plus metric_file for the hotspot flags. Nothing writes.
//
// Scoping: only commits reachable from the analysed commit count (a side
// branch never merged into HEAD does not), ordered newest first by the same
// topological walk as Transform (orderNewestFirst). Every window is relative
// to HEAD's commit time (raw_snapshot.committed_at), not the wall clock, so an
// old checkout still shows its own last 90 days. Windows and the heatmap use
// committed_at; off-hours uses authored_at (when the author worked).
//
// No history: when getHistoryStatus says history is unavailable, the queries
// return nulls, empty lists and empty grids, never an error.
//
// The rules (reverts, merged-PR estimate, off-hours, large change, hotspot
// touched, hotspot touched without tests) live in src/shared/history/commitNotes.js. The lane layout for the
// git graph is src/shared/history/gitGraph.js, run by the renderer on a page.
//
// Identities (AUTHID-008, epic 46 FR-229): author counts are distinct human
// identities (metric_author; bots and agents left out), and listed commits
// carry the author's identityName and authorKind beside the name and email
// git recorded. Without metric_author rows each record is its own human
// identity (identityQueries.js).
import { orderNewestFirst } from '../../worker/transform/churn.js';
import { getHistoryStatus } from './historyQueries.js';
import { HUMAN, identityColumns, identityJoin } from './identityQueries.js';
import {
  commitAutoNotes,
  hotspotPaths,
  hotspotPathsTouched,
  isMergeCommit,
  isMergedPrCommit,
  isOffHours,
  isPullRequestSubject,
  isRevertSubject,
  revertedShaFromBody,
  untestedHotspotPathsTouched,
} from '../../shared/history/commitNotes.js';

const DAY = 86_400;

/** Days in the stat strip's and insight cards' window, ending at HEAD's commit time. */
export const STATS_WINDOW_DAYS = 90;

/** Weeks (columns) in the activity heatmap. */
export const HEATMAP_WEEKS = 26;

/** Default commit list page size. */
export const COMMIT_PAGE_SIZE = 100;

/** Largest commit list page a caller may ask for. */
export const MAX_COMMIT_PAGE_SIZE = 1000;

/** How many committers the review-concentration card lists. */
const CONCENTRATION_COMMITTERS = 5;

// --- shared loading ------------------------------------------------------------------

function headCommittedAt(db, commitSha) {
  return db.prepare('SELECT committed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha)?.committed_at ?? null;
}

const splitParents = (s) => (s === '' ? [] : s.split(' '));

/**
 * Every commit with its author and committer, plus per-commit line totals, and
 * the reachable order from `commitSha`, newest first.
 */
function loadHistory(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT c.sha, c.parent_shas, c.authored_at, c.committed_at, c.subject, c.body,
              c.author_id, a.name AS author_name, a.email AS author_email, ${identityColumns('a', 'ma')},
              c.committer_id, k.name AS committer_name, k.email AS committer_email,
              COALESCE(f.added, 0) AS lines_added, COALESCE(f.deleted, 0) AS lines_deleted, COALESCE(f.files, 0) AS files_changed
       FROM raw_commit c
       JOIN raw_author a ON a.id = c.author_id
       ${identityJoin('ma', 'c.author_id')}
       JOIN raw_author k ON k.id = c.committer_id
       LEFT JOIN (
         SELECT commit_sha, SUM(COALESCE(lines_added, 0)) AS added, SUM(COALESCE(lines_deleted, 0)) AS deleted, COUNT(*) AS files
         FROM raw_commit_file GROUP BY commit_sha
       ) f ON f.commit_sha = c.sha`,
    )
    .all();
  const info = new Map();
  for (const r of rows) {
    info.set(r.sha, {
      sha: r.sha,
      parentShas: splitParents(r.parent_shas),
      authoredAt: r.authored_at,
      committedAt: r.committed_at,
      subject: r.subject,
      body: r.body,
      authorId: r.author_id,
      authorName: r.author_name,
      authorEmail: r.author_email,
      identityId: r.identity_id,
      identityName: r.identity_name,
      authorKind: r.author_kind,
      committerId: r.committer_id,
      committerName: r.committer_name,
      committerEmail: r.committer_email,
      linesAdded: r.lines_added,
      linesDeleted: r.lines_deleted,
      filesChanged: r.files_changed,
    });
  }
  return { order: orderNewestFirst(commitSha, info.values()), info };
}

/** HEAD's first-parent chain, newest first. */
function firstParentChain(commitSha, info) {
  const chain = [];
  const seen = new Set();
  let sha = commitSha;
  while (sha !== undefined && info.has(sha) && !seen.has(sha)) {
    seen.add(sha);
    chain.push(sha);
    sha = info.get(sha).parentShas[0];
  }
  return chain;
}

/** History context for a query, or null when history is unavailable. */
function historyContext(db, commitSha) {
  const status = getHistoryStatus(db, commitSha);
  const headAt = headCommittedAt(db, commitSha);
  if (!status.available || headAt === null) return { headAt, history: null };
  return { headAt, history: loadHistory(db, commitSha) };
}

/** Reachable commits committed in the `days` before `endAt` (exclusive start; later times count, for clock skew). */
function inWindow(history, endAt, days, offsetDays = 0) {
  const end = endAt - offsetDays * DAY;
  const start = end - days * DAY;
  const out = [];
  for (const sha of history.order) {
    const c = history.info.get(sha);
    if (c.committedAt > start && (offsetDays === 0 || c.committedAt <= end)) out.push(c);
  }
  return out;
}

/** Distinct human identities among the commits' authors. */
function humanIdentities(commits) {
  const ids = new Set();
  for (const c of commits) if (c.authorKind === HUMAN) ids.add(c.identityId);
  return ids.size;
}

/** A loaded commit's author as git recorded it, with its identity name and kind (AUTHID-008). */
function commitAuthor(c) {
  return { authorName: c.authorName, authorEmail: c.authorEmail, authorKind: c.authorKind, identityName: c.identityName };
}

function tzOffset(options) {
  const n = Number(options?.tzOffsetMinutes);
  return Number.isFinite(n) && Math.abs(n) <= 24 * 60 ? n : 0;
}

// --- stat strip ----------------------------------------------------------------------

/**
 * The Commit History stat strip over the STATS_WINDOW_DAYS days before HEAD's
 * commit time:
 *   - commits, and commitsPrior for the window before it (trend);
 *   - activeAuthors (distinct human identities in the window) of totalAuthors
 *     (all reachable history); bots and agents are not counted (AUTHID-008);
 *   - mergedPrs, an estimate: merge commits plus non-merge commits with a PR
 *     subject (squash merges), counted once each;
 *   - reverts;
 *   - avgSize: mean lines added / deleted per non-merge commit;
 *   - offHours: commits authored off-hours and their share of the window.
 * Without history every value is null.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{tzOffsetMinutes?: number}} [options]  Date#getTimezoneOffset minutes for off-hours (default UTC)
 */
export function getCommitStats(db, commitSha, options = {}) {
  const { headAt, history } = historyContext(db, commitSha);
  const base = { commitSha, historyAvailable: history !== null, headCommittedAt: headAt, windowDays: STATS_WINDOW_DAYS };
  if (!history) {
    return { ...base, commits: null, commitsPrior: null, activeAuthors: null, totalAuthors: null, mergedPrs: null, reverts: null, avgSize: null, offHours: null };
  }
  const tz = tzOffset(options);
  const window = inWindow(history, headAt, STATS_WINDOW_DAYS);
  const prior = inWindow(history, headAt, STATS_WINDOW_DAYS, STATS_WINDOW_DAYS);

  const totalAuthors = humanIdentities(history.order.map((sha) => history.info.get(sha)));
  const merges = window.filter(isMergeCommit).length;
  const prSubjects = window.filter((c) => !isMergeCommit(c) && isPullRequestSubject(c.subject)).length;
  const nonMerge = window.filter((c) => !isMergeCommit(c));
  const sum = (list, key) => list.reduce((n, c) => n + c[key], 0);
  const added = nonMerge.length ? sum(nonMerge, 'linesAdded') / nonMerge.length : 0;
  const deleted = nonMerge.length ? sum(nonMerge, 'linesDeleted') / nonMerge.length : 0;
  const off = window.filter((c) => isOffHours(c.authoredAt, tz)).length;

  return {
    ...base,
    commits: window.length,
    commitsPrior: prior.length,
    activeAuthors: humanIdentities(window),
    totalAuthors,
    mergedPrs: { count: merges + prSubjects, merges, prSubjects, estimate: true },
    reverts: window.filter((c) => isRevertSubject(c.subject)).length,
    avgSize: { commits: nonMerge.length, added, deleted, lines: added + deleted },
    offHours: { commits: off, share: window.length ? off / window.length : 0 },
  };
}

// --- heatmap -------------------------------------------------------------------------

const isoDate = (dayNumber) => new Date(dayNumber * DAY * 1000).toISOString().slice(0, 10);

/**
 * The activity heatmap: HEATMAP_WEEKS weeks × 7 days (Monday first) of
 * reachable commits per local day (committed_at), oldest week first. The last
 * week holds HEAD's day; its days after HEAD have `commits: null`.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{tzOffsetMinutes?: number}} [options]  Date#getTimezoneOffset minutes for day boundaries (default UTC)
 * @returns {{commitSha: string, historyAvailable: boolean, headCommittedAt: number|null,
 *            startDate: string|null, endDate: string|null, total: number, max: number,
 *            weeks: Array<{weekStart: string, days: Array<{date: string, commits: number|null}>}>}}
 */
export function getCommitHeatmap(db, commitSha, options = {}) {
  const { headAt, history } = historyContext(db, commitSha);
  const empty = { commitSha, historyAvailable: false, headCommittedAt: headAt, startDate: null, endDate: null, total: 0, max: 0, weeks: [] };
  if (!history) return empty;

  const tz = tzOffset(options);
  const localDay = (t) => Math.floor((t - tz * 60) / DAY);
  const headDay = localDay(headAt);
  const weekday = (new Date(headDay * DAY * 1000).getUTCDay() + 6) % 7; // Monday = 0
  const startDay = headDay - weekday - (HEATMAP_WEEKS - 1) * 7;

  const counts = new Map();
  for (const sha of history.order) {
    // Commits dated after HEAD (clock skew) count on HEAD's day.
    const d = Math.min(localDay(history.info.get(sha).committedAt), headDay);
    if (d >= startDay) counts.set(d, (counts.get(d) ?? 0) + 1);
  }

  let total = 0;
  let max = 0;
  const weeks = [];
  for (let w = 0; w < HEATMAP_WEEKS; w++) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = startDay + w * 7 + i;
      const commits = d > headDay ? null : (counts.get(d) ?? 0);
      if (commits) {
        total += commits;
        max = Math.max(max, commits);
      }
      days.push({ date: isoDate(d), commits });
    }
    weeks.push({ weekStart: isoDate(startDay + w * 7), days });
  }
  return { ...empty, historyAvailable: true, startDate: isoDate(startDay), endDate: isoDate(headDay), total, max, weeks };
}

// --- insight cards -------------------------------------------------------------------

/**
 * The reverts card and the review-concentration card, over the
 * STATS_WINDOW_DAYS days before HEAD's commit time.
 *
 *   - reverts: the revert commits (newest first, with the reverted sha when
 *     git recorded it) and the file most often touched by them (ties by path).
 *   - reviewConcentration: who merges. Over the merged-PR estimate (merge
 *     commits and PR subjects), the share merged by each committer; `top` is
 *     every committer tied for the most merges and `topShare` their combined share.
 * Without history both cards are null.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getCommitInsights(db, commitSha) {
  const { headAt, history } = historyContext(db, commitSha);
  const base = { commitSha, historyAvailable: history !== null, headCommittedAt: headAt, windowDays: STATS_WINDOW_DAYS };
  if (!history) return { ...base, reverts: null, reviewConcentration: null };
  const window = inWindow(history, headAt, STATS_WINDOW_DAYS);

  const reverts = window.filter((c) => isRevertSubject(c.subject));
  const pathsOf = db.prepare('SELECT path FROM raw_commit_file WHERE commit_sha = ?');
  const fileCounts = new Map();
  for (const c of reverts) for (const { path } of pathsOf.all(c.sha)) fileCounts.set(path, (fileCounts.get(path) ?? 0) + 1);
  let topFile = null;
  for (const [path, n] of fileCounts) {
    if (!topFile || n > topFile.reverts || (n === topFile.reverts && path < topFile.path)) topFile = { path, reverts: n };
  }

  const merged = window.filter(isMergedPrCommit);
  const byCommitter = new Map();
  for (const c of merged) {
    const e = byCommitter.get(c.committerId) ?? { name: c.committerName, merges: 0 };
    e.merges++;
    byCommitter.set(c.committerId, e);
  }
  const committers = [...byCommitter.values()]
    .map((e) => ({ name: e.name, merges: e.merges, share: e.merges / merged.length }))
    .sort((a, b) => b.merges - a.merges || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const top = committers.filter((e) => e.merges === committers[0]?.merges);

  return {
    ...base,
    reverts: {
      count: reverts.length,
      windowDays: STATS_WINDOW_DAYS,
      commits: reverts.map((c) => ({
        sha: c.sha,
        subject: c.subject,
        authorName: c.authorName,
        committedAt: c.committedAt,
        revertedSha: revertedShaFromBody(c.body),
      })),
      topFile,
    },
    reviewConcentration: {
      merges: merged.length,
      windowDays: STATS_WINDOW_DAYS,
      top,
      topShare: merged.length ? top.reduce((n, e) => n + e.merges, 0) / merged.length : 0,
      committers: committers.slice(0, CONCENTRATION_COMMITTERS),
    },
  };
}

// --- commit list ---------------------------------------------------------------------

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/**
 * One page of the commit list behind the git graph: reachable commits newest
 * first (topological), or HEAD's first-parent chain with `firstParent`. Each
 * commit keeps all its parent_shas; layoutGitGraph decides what to draw.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * With `since` (unix seconds; the Commit History period select, epic 14
 * FR-092) only commits committed at or after it are listed; `since` is echoed
 * back (null = the whole analysed window).
 *
 * @param {{offset?: number, limit?: number, firstParent?: boolean, since?: number}} [options]
 *        limit defaults to COMMIT_PAGE_SIZE, capped at MAX_COMMIT_PAGE_SIZE
 * @returns {{commitSha: string, historyAvailable: boolean, firstParent: boolean, since: number|null, offset: number,
 *            limit: number, total: number, hasMore: boolean,
 *            commits: Array<{sha: string, parentShas: string[], subject: string, authorName: string,
 *                            authorEmail: string, authorKind: string, identityName: string, authoredAt: number, committedAt: number, linesAdded: number, linesDeleted: number,
 *                            filesChanged: number, isMerge: boolean, isRevert: boolean}>}}
 */
export function getCommitList(db, commitSha, options = {}) {
  const firstParent = options.firstParent === true;
  const offset = clampInt(options.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(options.limit, COMMIT_PAGE_SIZE, 1, MAX_COMMIT_PAGE_SIZE);
  const since = Number.isFinite(options.since) ? options.since : null;
  const { history } = historyContext(db, commitSha);
  const page = { commitSha, historyAvailable: history !== null, firstParent, since, offset, limit, total: 0, hasMore: false, commits: [] };
  if (!history) return page;

  const chain = firstParent ? firstParentChain(commitSha, history.info) : history.order;
  const order = since === null ? chain : chain.filter((sha) => history.info.get(sha).committedAt >= since);
  const commits = order.slice(offset, offset + limit).map((sha) => {
    const c = history.info.get(sha);
    return {
      sha: c.sha,
      parentShas: c.parentShas,
      subject: c.subject,
      ...commitAuthor(c),
      authoredAt: c.authoredAt,
      committedAt: c.committedAt,
      linesAdded: c.linesAdded,
      linesDeleted: c.linesDeleted,
      filesChanged: c.filesChanged,
      isMerge: isMergeCommit(c),
      isRevert: isRevertSubject(c.subject),
    };
  });
  return { ...page, total: order.length, hasMore: offset + commits.length < order.length, commits };
}

// --- commit detail -------------------------------------------------------------------

/**
 * The commit inspector: hash, full message (subject, blank line, body),
 * author (name and email as git recorded them, with authorKind and
 * identityName) and committer, +/- lines, auto-notes (revert, large change, hotspot
 * touched, hotspot touched without tests; see commitNotes.js) and the files changed, each with its lines and
 * whether it is a hotspot at HEAD. Null for a sha that is not reachable from
 * the analysed commit, or without history.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha  the analysed commit (HEAD)
 * @param {string} sha        the commit to inspect
 */
export function getCommitDetail(db, commitSha, sha) {
  if (typeof sha !== 'string') throw new TypeError('commitHistoryQueries: sha must be a string');
  const { history } = historyContext(db, commitSha);
  if (!history || !history.order.includes(sha)) return null;
  const c = history.info.get(sha);

  const fileRows = db.prepare('SELECT path, churn_commits, complexity_sum, has_test FROM metric_file WHERE commit_sha = ?').all(commitSha);
  const hotspots = hotspotPaths(fileRows.map((r) => ({ path: r.path, churnCommits: r.churn_commits, complexitySum: r.complexity_sum })));
  const hasTest = new Map(fileRows.map((r) => [r.path, r.has_test]));
  const files = db
    .prepare('SELECT path, old_path, change_type, lines_added, lines_deleted FROM raw_commit_file WHERE commit_sha = ? ORDER BY path')
    .all(sha)
    .map((r) => ({
      path: r.path,
      oldPath: r.old_path,
      changeType: r.change_type,
      linesAdded: r.lines_added,
      linesDeleted: r.lines_deleted,
      isHotspot: hotspots.has(r.path),
    }));

  return {
    commitSha,
    sha: c.sha,
    parentShas: c.parentShas,
    subject: c.subject,
    body: c.body,
    message: c.body ? `${c.subject}\n\n${c.body}` : c.subject,
    ...commitAuthor(c),
    authoredAt: c.authoredAt,
    committerName: c.committerName,
    committerEmail: c.committerEmail,
    committedAt: c.committedAt,
    linesAdded: c.linesAdded,
    linesDeleted: c.linesDeleted,
    isMerge: isMergeCommit(c),
    isRevert: isRevertSubject(c.subject),
    notes: commitAutoNotes({
      subject: c.subject,
      body: c.body,
      linesAdded: c.linesAdded,
      linesDeleted: c.linesDeleted,
      hotspotPaths: hotspotPathsTouched(
        files.map((f) => f.path),
        hotspots,
      ),
      untestedHotspotPaths: untestedHotspotPathsTouched(
        files.map((f) => f.path),
        hotspots,
        hasTest,
      ),
    }),
    files,
  };
}
