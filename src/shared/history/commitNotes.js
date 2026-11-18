// Commit History rules shared by main (the read-only Commit History queries)
// and the renderer (badges, tooltips, the inspector's auto-notes), epic 4
// (FR-027). Every piece of interpretation the screen shows lives here, as a
// named export, and nothing is stored: it is all evaluated at query time.
//
//   - Reverts: the subject starts with the word "revert" (git's own
//     'Revert "..."' and conventional "revert: ..."). The reverted commit comes
//     from git's "This reverts commit <sha>." body line, when present.
//   - Merged PRs (an estimate, the UI says so): merge commits plus commits
//     whose subject follows a hosting service's PR convention
//     (PULL_REQUEST_SUBJECT_PATTERNS), which catches squash merges.
//   - Off-hours: authored at or after OFF_HOURS_START_HOUR, before
//     OFF_HOURS_END_HOUR, or on a Saturday or Sunday. raw_commit stores no
//     time zone, so the caller passes one (Date#getTimezoneOffset minutes).
//   - Large change: LARGE_CHANGE_LINES lines added + deleted or more.
//   - Hotspot touched: the commit changed a file that is one of the top
//     HOTSPOT_TOP_N files at HEAD by the interim churn × complexity score
//     (churnComplexityScore). Matched by path, so a file's commits from before
//     a later rename don't match.
//   - Hotspot touched without tests (CQUAL-007, epic 7): a touched hotspot
//     whose metric_file.has_test is 0 at HEAD (no test maps to it; see
//     src/worker/transform/testMapping.js). NULL has_test (not analysed) never
//     counts as untested.
import { churnComplexityScore } from './hotspotMetrics.js';

/** A commit with at least this many lines added + deleted gets the "large change" note. */
export const LARGE_CHANGE_LINES = 500;

/** How many of HEAD's files, ranked by churn × complexity, count as hotspots for the "hotspot touched" note. */
export const HOTSPOT_TOP_N = 10;

/** Local hour (0-23) from which a commit counts as off-hours. */
export const OFF_HOURS_START_HOUR = 22;

/** Local hour (0-23) until which (exclusive) a commit counts as off-hours. */
export const OFF_HOURS_END_HOUR = 6;

/** Subjects that mark a commit as a merged pull request on a hosting service. */
export const PULL_REQUEST_SUBJECT_PATTERNS = Object.freeze([
  /^Merge pull request #\d+/i, // GitHub merge commit
  /\(#\d+\)\s*$/, // GitHub squash / rebase merge: "Subject (#123)"
  /^Merged PR \d+/i, // Azure DevOps
  /^Merge branch '.+' into '.+'$/, // GitLab merge request
  /See merge request [\w./-]+!\d+/, // GitLab squash
]);

/**
 * True when a commit subject marks a revert.
 * @param {string|null|undefined} subject
 */
export function isRevertSubject(subject) {
  return typeof subject === 'string' && /^\s*revert\b(?![-'])/i.test(subject);
}

/**
 * The sha from git's "This reverts commit <sha>." body line, or null.
 * @param {string|null|undefined} body
 * @returns {string|null}
 */
export function revertedShaFromBody(body) {
  if (typeof body !== 'string') return null;
  return /This reverts commit ([0-9a-f]{7,40})/i.exec(body)?.[1].toLowerCase() ?? null;
}

/** @param {{parentShas: string[]}} commit */
export function isMergeCommit(commit) {
  return Array.isArray(commit?.parentShas) && commit.parentShas.length > 1;
}

/**
 * True when a subject follows a pull-request convention (PULL_REQUEST_SUBJECT_PATTERNS).
 * @param {string|null|undefined} subject
 */
export function isPullRequestSubject(subject) {
  return typeof subject === 'string' && PULL_REQUEST_SUBJECT_PATTERNS.some((re) => re.test(subject));
}

/**
 * Whether a commit counts towards the "Merged PRs" estimate: a merge commit or a PR subject.
 * @param {{parentShas: string[], subject: string}} commit
 */
export function isMergedPrCommit(commit) {
  return isMergeCommit(commit) || isPullRequestSubject(commit?.subject);
}

/**
 * Whether a time is off-hours in the given time zone.
 *
 * @param {number} epochSeconds
 * @param {number} [tzOffsetMinutes=0]  minutes to subtract from UTC to get local time, as Date#getTimezoneOffset returns (UTC+2 → -120)
 */
export function isOffHours(epochSeconds, tzOffsetMinutes = 0) {
  const local = new Date((epochSeconds - tzOffsetMinutes * 60) * 1000);
  const day = local.getUTCDay();
  if (day === 0 || day === 6) return true;
  const hour = local.getUTCHours();
  return hour >= OFF_HOURS_START_HOUR || hour < OFF_HOURS_END_HOUR;
}

/**
 * Whether lines added + deleted reach LARGE_CHANGE_LINES. Null counts as 0 (binary files).
 * @param {number|null} linesAdded
 * @param {number|null} linesDeleted
 */
export function isLargeChange(linesAdded, linesDeleted) {
  return (linesAdded ?? 0) + (linesDeleted ?? 0) >= LARGE_CHANGE_LINES;
}

/**
 * The hotspot rule: the top HOTSPOT_TOP_N files by churnComplexityScore, among
 * those with a positive score (ties broken by path).
 *
 * @param {Iterable<{path: string, churnCommits: number|null, complexitySum: number}>} files
 * @returns {Set<string>}
 */
export function hotspotPaths(files) {
  const scored = [];
  for (const f of files) {
    const score = churnComplexityScore(f);
    if (score !== null && score > 0) scored.push({ path: f.path, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return new Set(scored.slice(0, HOTSPOT_TOP_N).map((f) => f.path));
}

/**
 * The changed paths that are hotspots, sorted.
 * @param {Iterable<string>} changedPaths
 * @param {Set<string>} hotspots  from hotspotPaths
 * @returns {string[]}
 */
export function hotspotPathsTouched(changedPaths, hotspots) {
  return [...new Set(changedPaths)].filter((p) => hotspots.has(p)).sort();
}

/**
 * The changed paths that are hotspots without tests (has_test exactly 0), sorted.
 * @param {Iterable<string>} changedPaths
 * @param {Set<string>} hotspots  from hotspotPaths
 * @param {Map<string, number|null>} hasTest  metric_file.has_test by path
 * @returns {string[]}
 */
export function untestedHotspotPathsTouched(changedPaths, hotspots, hasTest) {
  return hotspotPathsTouched(changedPaths, hotspots).filter((p) => hasTest.get(p) === 0);
}

/**
 * The inspector's auto-notes for one commit, in display order: revert, large
 * change, hotspot touched, hotspot touched without tests.
 *
 * @param {{subject: string, body?: string|null, linesAdded: number|null, linesDeleted: number|null, hotspotPaths: string[],
 *          untestedHotspotPaths?: string[]}} commit
 *        `hotspotPaths`: the changed files that are hotspots (hotspotPathsTouched);
 *        `untestedHotspotPaths`: those of them without tests (untestedHotspotPathsTouched)
 * @returns {Array<{kind: 'revert', revertedSha: string|null}
 *               | {kind: 'large_change', lines: number, threshold: number}
 *               | {kind: 'hotspot_touched', paths: string[]}
 *               | {kind: 'hotspot_untested', paths: string[]}>}
 */
export function commitAutoNotes(commit) {
  const out = [];
  if (isRevertSubject(commit.subject)) out.push({ kind: 'revert', revertedSha: revertedShaFromBody(commit.body) });
  if (isLargeChange(commit.linesAdded, commit.linesDeleted)) {
    out.push({ kind: 'large_change', lines: (commit.linesAdded ?? 0) + (commit.linesDeleted ?? 0), threshold: LARGE_CHANGE_LINES });
  }
  if (commit.hotspotPaths.length > 0) out.push({ kind: 'hotspot_touched', paths: [...commit.hotspotPaths] });
  const untested = commit.untestedHotspotPaths ?? [];
  if (untested.length > 0) out.push({ kind: 'hotspot_untested', paths: [...untested] });
  return out;
}
