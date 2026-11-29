// Read-only history queries for epic 3: the Hotspots ranking (FR-020), the
// Hotspots inspector's file timeline (FR-021), the Files History tab (FR-022)
// and the history status behind the "History unavailable" states (FR-023).
// Over metric_file, raw_tree_entry / raw_blob and raw_commit /
// raw_commit_file / raw_author for one analysed commit. Nothing writes.
//
// Scoping: every query takes the analysed commit. Only commits reachable from
// it count (a side branch's commits never do), walked newest first with the
// same rename following as the Transform stage's churn (src/worker/transform/
// churn.js): a rename R old → new credits the file's older commits under its
// old name; an A or C ends the file's history. So a file's commit list here
// always has metric_file.churn_commits entries.
//
// No history: when Extract history was skipped (shallow clone, unreadable
// history), failed, or has not run for the commit, `getHistoryStatus` says why
// and the other queries return nulls and empty lists, never an error.
// Complexity still ranks. Fix commits come from commit subjects at query time
// (src/shared/history/hotspotMetrics.js); nothing is stored.
//
// Identities (AUTHID-008, epic 46 FR-229): the top owner is named by its
// identity (metric_author.display_name), each file carries its machine share
// (metric_file.machine_lines over its blamed lines), and every commit an
// author's identity name and kind beside the recorded name and email
// (identityQueries.js; without metric_author rows: the record, kind human).
import { orderNewestFirst } from '../../worker/transform/churn.js';
import { blamedLinesSql, identityColumns, identityJoin, machineShareOf } from './identityQueries.js';
import { SHALLOW_REASON } from '../../worker/stages/extractHistory.js';
import {
  DEFAULT_HOTSPOT_METRIC,
  FIX_COMMIT_KEYWORDS,
  HOTSPOT_METRICS,
  churnComplexityScore,
  compareRankValues,
  inHotspotScope,
  isFixCommitSubject,
  ownershipScore,
} from '../../shared/history/hotspotMetrics.js';
import { getReportHotspotRanks } from './reportQueries.js';

const DAY = 86_400;
const WEEK = 7 * DAY;

/** Weeks in the inspector's change timeline. */
export const TIMELINE_WEEKS = 26;

/**
 * Whether history is available for the analysed commit and, if not, why.
 *
 * Reads the extract_history stage of the latest run for the commit in which
 * that stage finished (done, skipped or failed), so a refresh still in
 * progress does not hide the previous run's history. Reasons:
 *   - 'shallow'      the stage skipped because the clone is shallow;
 *   - 'git_error'    git could not read the history (skipped with a git
 *                    error, or the stage failed);
 *   - 'not_analysed' no finished extract_history stage for the commit yet.
 * `message` is the stage's own explanation (pipeline_stage.error).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * Also reports the analysed window: `historySince` (raw_snapshot.history_since,
 * null = full history) and `headCommittedAt` (null without a snapshot).
 *
 * @returns {{commitSha: string, available: boolean, reason: 'shallow'|'git_error'|'not_analysed'|null,
 *            message: string|null, stageStatus: string|null, historySince: number|null,
 *            headCommittedAt: number|null}}
 */
export function getHistoryStatus(db, commitSha) {
  const stage = db
    .prepare(
      `SELECT s.status, s.error
       FROM pipeline_stage s JOIN pipeline_run r ON r.id = s.run_id
       WHERE r.commit_sha = ? AND s.stage = 'extract_history' AND s.status IN ('done', 'skipped', 'failed')
       ORDER BY r.id DESC LIMIT 1`,
    )
    .get(commitSha);
  // The analysed history window (epic 14 FR-092): the period selects disable
  // periods that start before history_since (NULL = full history).
  const snapshot = db.prepare('SELECT committed_at, history_since FROM raw_snapshot WHERE commit_sha = ?').get(commitSha);
  const result = (available, reason, message) => ({
    commitSha,
    available,
    reason,
    message: message ?? null,
    stageStatus: stage?.status ?? null,
    historySince: snapshot?.history_since ?? null,
    headCommittedAt: snapshot?.committed_at ?? null,
  });
  if (!stage) return result(false, 'not_analysed', null);
  if (stage.status === 'done') {
    const headInHistory = db.prepare('SELECT 1 FROM raw_commit WHERE sha = ?').get(commitSha) !== undefined;
    return headInHistory ? result(true, null, null) : result(false, 'not_analysed', null);
  }
  if (stage.status === 'failed') return result(false, 'git_error', stage.error);
  // skipped
  if (stage.error === SHALLOW_REASON) return result(false, 'shallow', stage.error);
  if (stage.error) return result(false, 'git_error', stage.error);
  return result(false, 'not_analysed', null); // skipped without a reason: the stage did not run
}

// --- history walk ------------------------------------------------------------------

/**
 * Commits reachable from `commitSha`, newest first, with their subject,
 * times, author name and email (as git recorded them) and the author's
 * identity name and kind (AUTHID-008; identityQueries.js).
 */
function loadCommits(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT c.sha, c.parent_shas, c.committed_at, c.authored_at, c.subject, a.name AS author_name, a.email AS author_email,
              ${identityColumns('a', 'ma')}
       FROM raw_commit c JOIN raw_author a ON a.id = c.author_id
       ${identityJoin('ma', 'c.author_id')}`,
    )
    .all();
  const info = new Map();
  for (const r of rows) {
    info.set(r.sha, {
      sha: r.sha,
      parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '),
      committedAt: r.committed_at,
      authoredAt: r.authored_at,
      subject: r.subject,
      authorName: r.author_name,
      authorEmail: r.author_email,
      identityName: r.identity_name,
      authorKind: r.author_kind,
    });
  }
  return { order: orderNewestFirst(commitSha, info.values()), info };
}

/**
 * Walks history newest first and lists, per HEAD path, the commits that
 * touched the file under any of its names. Same rename semantics as
 * computeChurn in src/worker/transform/churn.js. Several rows of one commit
 * that map to the same file are merged (lines summed; null only when every
 * row is binary).
 *
 * @param {Iterable<string>} headPaths
 * @param {Iterable<{sha: string, files: Array<{path: string, oldPath: string|null, changeType: string,
 *          linesAdded: number|null, linesDeleted: number|null}>}>} commitsNewestFirst
 * @returns {Map<string, Array<{sha: string, path: string, oldPath: string|null, changeType: string,
 *          linesAdded: number|null, linesDeleted: number|null}>>}
 */
export function traceFileCommits(headPaths, commitsNewestFirst) {
  const traces = new Map();
  const nameToHead = new Map();
  for (const p of headPaths) {
    traces.set(p, []);
    nameToHead.set(p, p);
  }
  const add = (a, b) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

  for (const commit of commitsNewestFirst) {
    if (nameToHead.size === 0) break;
    const renames = [];
    for (const file of commit.files) {
      const head = nameToHead.get(file.path);
      if (head === undefined) continue;
      const list = traces.get(head);
      const last = list[list.length - 1];
      if (last && last.sha === commit.sha) {
        last.linesAdded = add(last.linesAdded, file.linesAdded);
        last.linesDeleted = add(last.linesDeleted, file.linesDeleted);
      } else {
        list.push({
          sha: commit.sha,
          path: file.path,
          oldPath: file.oldPath,
          changeType: file.changeType,
          linesAdded: file.linesAdded,
          linesDeleted: file.linesDeleted,
        });
      }
      if (file.changeType === 'R' && file.oldPath) renames.push([file.path, file.oldPath, head]);
      else if (file.changeType === 'A' || file.changeType === 'C') nameToHead.delete(file.path);
    }
    for (const [newPath] of renames) nameToHead.delete(newPath);
    for (const [, oldPath, head] of renames) nameToHead.set(oldPath, head);
  }
  return traces;
}

/** Traces `headPaths` through the analysed commit's history. */
function traceHistory(db, commitSha, headPaths) {
  const { order, info } = loadCommits(db, commitSha);
  const filesOf = db.prepare(
    'SELECT path, old_path, change_type, lines_added, lines_deleted FROM raw_commit_file WHERE commit_sha = ? ORDER BY path',
  );
  function* walk() {
    for (const sha of order) {
      yield {
        sha,
        files: filesOf.all(sha).map((r) => ({
          path: r.path,
          oldPath: r.old_path,
          changeType: r.change_type,
          linesAdded: r.lines_added,
          linesDeleted: r.lines_deleted,
        })),
      };
    }
  }
  return { traces: traceFileCommits(headPaths, walk()), info };
}

function headCommittedAt(db, commitSha) {
  return db.prepare('SELECT committed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha)?.committed_at ?? null;
}

/** Whole days from the file's last change to HEAD's commit time; null without history. */
function codeAgeDays(headAt, lastCommitAt) {
  if (headAt === null || lastCommitAt === null || lastCommitAt === undefined) return null;
  return Math.max(0, Math.floor((headAt - lastCommitAt) / DAY));
}

/** A loaded commit's author as git recorded it, with its identity name and kind (AUTHID-008). */
function commitAuthor(ci) {
  return { authorName: ci.authorName, authorEmail: ci.authorEmail, authorKind: ci.authorKind, identityName: ci.identityName };
}

function countFixes(list, info) {
  let n = 0;
  for (const c of list) if (isFixCommitSubject(info.get(c.sha)?.subject)) n++;
  return n;
}

// --- Hotspots ------------------------------------------------------------------------

const FILE_ROWS = `
  SELECT m.path, m.module_path, m.language, m.loc, m.function_count, m.complexity_sum, m.complexity_max,
         m.churn_commits, m.churn_lines, m.first_commit_at, m.last_commit_at, m.is_test, m.has_test,
         m.author_count, m.bus_factor, m.top_owner_share, COALESCE(om.display_name, o.name) AS top_owner_name,
         m.machine_lines, m.assisted_lines, ${blamedLinesSql('t')} AS blamed_lines,
         b.line_count, b.is_generated
  FROM metric_file m
  JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
  JOIN raw_blob b ON b.blob_sha = t.blob_sha
  LEFT JOIN raw_author o ON o.id = m.top_owner_id
  ${identityJoin('om', 'm.top_owner_id')}
  WHERE m.commit_sha = ?`;

/** A FILE_ROWS row's machine-authored lines and share (AUTHID-008); null without history or blame. */
function machineFields(r, history) {
  const blamed = history ? (r.blamed_lines ?? null) : null;
  const machineLines = blamed === null ? null : r.machine_lines;
  return {
    machineLines,
    assistedLines: blamed === null ? null : r.assisted_lines,
    blamedLines: blamed,
    machineShare: machineShareOf(machineLines, blamed),
  };
}

function clampLimit(limit) {
  if (limit === undefined || limit === null) return null;
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.floor(n);
}

/**
 * Hotspots ranking for one commit: the files at HEAD (metric_file) in scope
 * with their size, churn, complexity, code age, fix commits and a value for
 * each metric in HOTSPOT_METRICS, ranked by `metric` (highest first; ties by
 * path; files with no value last).
 *
 * Scope (SCORE-006, epic 50 FR-248): files of fileRole 'source' by default;
 * `includeTests: true` also takes 'test' files (inHotspotScope). Churn x
 * complexity never lists a file whose score is 0 (an unknown score, without
 * history, is kept so the screen still lists the files); the other
 * metrics list every in-scope file. `includeTests` is echoed back.
 *
 * Churn x complexity (the default) is read from report_hotspot, written by
 * the Load reporting stage (Epic 5): its files come first in the stored rank
 * order with the stored score and `reason`; in-scope files the stage did not
 * rank (test files, or no bus factor) follow in the computed order. The other metrics
 * are not stored in report_hotspot and are computed here. `rankingSource`
 * says which: 'report_hotspot' or 'computed' (another metric, or the load
 * stage has not run for the commit, when churn x complexity falls back to
 * `churnComplexityScore`). Every file carries `reason` (null when unranked).
 *
 * Metric values: churn_x_complexity = churnComplexityScore; churn =
 * churn_commits; complexity = complexity_sum; code_age = days since the last
 * change, at HEAD's commit time; ownership = ownershipScore (top owner share /
 * bus factor, from blame); bug_fixes = fix commits. Without history all but
 * complexity are null; ownership is also null for files that were not blamed.
 * Each file also carries authorCount (human identities), busFactor,
 * topOwnerName (the top owner identity's display name), topOwnerShare, and
 * machineLines, assistedLines, blamedLines and machineShare (machine lines
 * over blamed lines; null without blame or history; AUTHID-008).
 *
 * Period (epic 14 FR-092, the Hotspots period select): with `since` (unix
 * seconds) churn, churn lines and fix commits count only commits committed at
 * or after it, and the ranking is always computed. `since` is echoed back
 * (null = the whole analysed window).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{metric?: string, limit?: number, since?: number, includeTests?: boolean}} [options]
 *        unknown metric → churn_x_complexity; no limit = every file in scope; includeTests defaults to false
 */
export function getHotspots(db, commitSha, options = {}) {
  const metric = HOTSPOT_METRICS.includes(options.metric) ? options.metric : DEFAULT_HOTSPOT_METRIC;
  const limit = clampLimit(options.limit);
  const since = Number.isFinite(options.since) ? options.since : null;
  const includeTests = options.includeTests === true;
  const status = getHistoryStatus(db, commitSha);
  const headAt = headCommittedAt(db, commitSha);
  const rows = db
    .prepare(FILE_ROWS)
    .all(commitSha)
    .filter((r) => inHotspotScope({ path: r.path, language: r.language, isGenerated: r.is_generated === 1 }, { includeTests }));
  // A period (the Hotspots period select) re-counts churn from `since`, so the
  // stored churn × complexity ranking and its reasons no longer apply.
  const reported = since === null && db.prepare('SELECT 1 FROM report_snapshot WHERE commit_sha = ?').get(commitSha) !== undefined;
  const stored = reported ? getReportHotspotRanks(db, commitSha) : new Map();
  const rankingSource = reported && metric === 'churn_x_complexity' ? 'report_hotspot' : 'computed';

  let traces = null;
  let info = null;
  if (status.available && rows.length > 0) {
    ({ traces, info } = traceHistory(
      db,
      commitSha,
      rows.map((r) => r.path),
    ));
  }

  const inPeriod = (list) => (since === null ? list : list.filter((c) => (info.get(c.sha)?.committedAt ?? -Infinity) >= since));

  const files = rows.map((r) => {
    const history = status.available;
    const trace = traces ? inPeriod(traces.get(r.path) ?? []) : null;
    const periodTrace = since !== null ? trace : null;
    const churnCommits = !history ? null : periodTrace ? periodTrace.length : r.churn_commits;
    const churnLines = !history ? null
      : periodTrace ? periodTrace.reduce((n, c) => n + (c.linesAdded ?? 0) + (c.linesDeleted ?? 0), 0) : r.churn_lines;
    const fixCommits = trace ? countFixes(trace, info) : null;
    const age = history ? codeAgeDays(headAt, r.last_commit_at) : null;
    // Transform leaves these NULL without history; gate anyway so a stale row never shows.
    const busFactor = history ? r.bus_factor : null;
    const topOwnerShare = history ? r.top_owner_share : null;
    const storedRow = stored.get(r.path);
    const file = {
      path: r.path,
      modulePath: r.module_path,
      language: r.language,
      lines: r.line_count,
      loc: r.loc,
      functionCount: r.function_count,
      complexitySum: r.complexity_sum,
      complexityMax: r.complexity_max,
      churnCommits,
      churnLines,
      firstCommitAt: history ? r.first_commit_at : null,
      lastCommitAt: history ? r.last_commit_at : null,
      codeAgeDays: age,
      fixCommits,
      authorCount: history ? r.author_count : null,
      busFactor,
      topOwnerName: history && r.top_owner_share !== null ? r.top_owner_name : null,
      topOwnerShare,
      ...machineFields(r, history),
      isTest: r.is_test === 1,
      isGenerated: r.is_generated === 1,
      // metric_file.has_test (null = not analysed): the Hotspots untested mark (epic 27 FR-170).
      hasTest: r.has_test === null || r.has_test === undefined ? null : r.has_test === 1,
      reason: storedRow?.reason ?? null,
    };
    file.metrics = {
      churn_x_complexity: storedRow ? storedRow.score : churnComplexityScore({ churnCommits, complexitySum: r.complexity_sum }),
      churn: churnCommits,
      complexity: r.complexity_sum,
      code_age: age,
      ownership: ownershipScore({ busFactor, topOwnerShare }),
      bug_fixes: fixCommits,
    };
    return file;
  });

  // Churn x complexity never lists a score-0 file (SCORE-006). Without history
  // every score is unknown (null) and the files stay, ranked by path.
  const listed = metric === 'churn_x_complexity' ? files.filter((f) => f.metrics.churn_x_complexity !== 0) : files;
  const storedRank = (f) => stored.get(f.path)?.rank ?? null;
  listed.sort((a, b) => {
    if (rankingSource === 'report_hotspot') {
      const ra = storedRank(a);
      const rb = storedRank(b);
      if (ra !== null && rb !== null) return ra - rb;
      if (ra !== null) return -1;
      if (rb !== null) return 1;
    }
    return compareRankValues(a.metrics[metric], b.metrics[metric], a.path, b.path);
  });
  const ranked = (limit === null ? listed : listed.slice(0, limit)).map((f, i) => ({ rank: i + 1, ...f }));

  return {
    commitSha,
    metric,
    rankingSource,
    historyAvailable: status.available,
    headCommittedAt: headAt,
    since,
    includeTests,
    fixKeywords: [...FIX_COMMIT_KEYWORDS],
    files: ranked,
  };
}

// --- Inspector: one file's cells and 26-week timeline ------------------------------------

/**
 * Commits per week for the TIMELINE_WEEKS weeks ending at `endAt` (HEAD's
 * commit time), oldest first. Week i covers (weekStart, weekEnd]. Commits
 * dated after HEAD (clock skew) count in the last week; older ones are left out.
 */
function weeklyTimeline(times, endAt) {
  const weeks = [];
  for (let i = 0; i < TIMELINE_WEEKS; i++) {
    const back = TIMELINE_WEEKS - 1 - i;
    weeks.push({ weekStart: endAt - (back + 1) * WEEK, weekEnd: endAt - back * WEEK, commits: 0 });
  }
  for (const t of times) {
    const back = Math.max(0, Math.floor((endAt - t) / WEEK));
    if (back < TIMELINE_WEEKS) weeks[TIMELINE_WEEKS - 1 - back].commits++;
  }
  return weeks;
}

/**
 * The Hotspots inspector for one file at the analysed commit: churn,
 * complexity, lines, code age, fix commits, fix ratio and the 26-week change
 * timeline, following renames. Null when the path is not an analysed file of
 * the commit. Without history, the history cells are null and `timeline` is null.
 * `lastCommit` is the newest commit touching the file: sha, committedAt, the
 * author name and email as git recorded them, authorKind and identityName
 * (AUTHID-008); null without history.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 */
export function getFileTimeline(db, commitSha, filePath) {
  if (typeof filePath !== 'string') throw new TypeError('historyQueries: path must be a string');
  const r = db.prepare(`${FILE_ROWS} AND m.path = ?`).get(commitSha, filePath);
  if (!r) return null;
  const status = getHistoryStatus(db, commitSha);
  const headAt = headCommittedAt(db, commitSha);

  const base = {
    commitSha,
    path: r.path,
    modulePath: r.module_path,
    language: r.language,
    lines: r.line_count,
    loc: r.loc,
    functionCount: r.function_count,
    complexitySum: r.complexity_sum,
    complexityMax: r.complexity_max,
    historyAvailable: status.available,
    headCommittedAt: headAt,
  };
  if (!status.available) {
    return {
      ...base,
      churnCommits: null,
      churnLines: null,
      firstCommitAt: null,
      lastCommitAt: null,
      codeAgeDays: null,
      fixCommits: null,
      fixRatio: null,
      timeline: null,
      lastCommit: null,
    };
  }

  const { traces, info } = traceHistory(db, commitSha, [filePath]);
  const list = traces.get(filePath) ?? [];
  const fixCommits = countFixes(list, info);
  const churnCommits = r.churn_commits;
  const last = list.length > 0 ? info.get(list[0].sha) : null;
  return {
    ...base,
    lastCommit: last ? { sha: last.sha, committedAt: last.committedAt, ...commitAuthor(last) } : null,
    churnCommits,
    churnLines: r.churn_lines,
    firstCommitAt: r.first_commit_at,
    lastCommitAt: r.last_commit_at,
    codeAgeDays: codeAgeDays(headAt, r.last_commit_at),
    fixCommits,
    fixRatio: churnCommits ? fixCommits / churnCommits : null,
    timeline: headAt === null ? null : weeklyTimeline(list.map((c) => info.get(c.sha).committedAt), headAt),
  };
}

// --- Files History tab -------------------------------------------------------------

const monthKey = (t) => new Date(t * 1000).toISOString().slice(0, 7);

/** Contiguous 'YYYY-MM' (UTC) months from the oldest to the newest time, with counts. */
function monthlyCounts(times) {
  if (times.length === 0) return [];
  const counts = new Map();
  for (const t of times) counts.set(monthKey(t), (counts.get(monthKey(t)) ?? 0) + 1);
  const first = new Date(Math.min(...times) * 1000);
  const last = monthKey(Math.max(...times));
  const months = [];
  let y = first.getUTCFullYear();
  let m = first.getUTCMonth();
  for (;;) {
    const key = `${y}-${String(m + 1).padStart(2, '0')}`;
    months.push({ month: key, commits: counts.get(key) ?? 0 });
    if (key >= last) break;
    m++;
    if (m === 12) {
      m = 0;
      y++;
    }
  }
  return months;
}

/**
 * The Files History tab for one path at the analysed commit: monthly change
 * counts (contiguous UTC months, oldest first) and the commits that touched
 * the file, newest first, following renames. Each commit carries the path the
 * file had in it. Empty lists when history is unavailable, not analysed, or
 * the path is not at the commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{commitSha: string, path: string, historyAvailable: boolean,
 *            months: Array<{month: string, commits: number}>,
 *            commits: Array<{sha: string, subject: string, authorName: string, authorEmail: string,
 *                            authorKind: string, identityName: string, authoredAt: number, committedAt: number,
 *                            path: string, oldPath: string|null, changeType: string,
 *                            linesAdded: number|null, linesDeleted: number|null, isFix: boolean}>}}
 */
export function getFileHistory(db, commitSha, filePath) {
  if (typeof filePath !== 'string') throw new TypeError('historyQueries: path must be a string');
  const status = getHistoryStatus(db, commitSha);
  const empty = { commitSha, path: filePath, historyAvailable: status.available, months: [], commits: [] };
  if (!status.available) return empty;
  const tracked = db.prepare('SELECT 1 FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(commitSha, filePath);
  if (!tracked) return empty;

  const { traces, info } = traceHistory(db, commitSha, [filePath]);
  const commits = (traces.get(filePath) ?? []).map((c) => {
    const ci = info.get(c.sha);
    return {
      sha: c.sha,
      subject: ci.subject,
      ...commitAuthor(ci),
      authoredAt: ci.authoredAt,
      committedAt: ci.committedAt,
      path: c.path,
      oldPath: c.oldPath,
      changeType: c.changeType,
      linesAdded: c.linesAdded,
      linesDeleted: c.linesDeleted,
      isFix: isFixCommitSubject(ci.subject),
    };
  });
  return { ...empty, months: monthlyCounts(commits.map((c) => c.committedAt)), commits };
}
