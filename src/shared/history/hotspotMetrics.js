// Hotspot metrics shared by main (the read-only Hotspots queries) and the
// renderer (metric picker, legend and the "heuristic" tooltip), epic 3.
//
// Three pieces of interpretation live here and nowhere else (the third, the
// Ownership metric of epic 4, is `ownershipScore` below):
//
//   1. The churn × complexity score. It is interim: Epic 5 moves hotspot
//      ranking into report_hotspot (stage 5). Keep the formula in
//      `churnComplexityScore` only, so moving it is a one-function change.
//
//   2. Fix-commit detection. A commit counts as a fix when its subject
//      (raw_commit.subject, first line of the message) contains one of
//      FIX_COMMIT_KEYWORDS as a whole word, case-insensitively. Words are runs
//      of letters and digits, so "fix:", "fix(api):", "Hotfix for x",
//      'Revert "y"' and "Fixes #12" match, while "prefix" and "debugger" do
//      not. It is a heuristic (the UI says so): it is evaluated at query time
//      and nothing is stored.

/**
 * Keywords that mark a commit subject as a bug fix, matched as whole words,
 * case-insensitively. Shown verbatim in the UI's "heuristic" tooltip.
 */
export const FIX_COMMIT_KEYWORDS = Object.freeze([
  'fix',
  'fixes',
  'fixed',
  'fixing',
  'bug',
  'bugs',
  'bugfix',
  'hotfix',
  'revert',
  'reverts',
  'reverted',
  'regression',
  'defect',
]);

const FIX_SET = new Set(FIX_COMMIT_KEYWORDS);

/**
 * True when a commit subject looks like a bug fix (see FIX_COMMIT_KEYWORDS).
 * @param {string|null|undefined} subject
 * @returns {boolean}
 */
export function isFixCommitSubject(subject) {
  if (typeof subject !== 'string' || subject === '') return false;
  for (const word of subject.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (FIX_SET.has(word)) return true;
  }
  return false;
}

/** Hotspots metrics, in picker order. Every file in the ranking carries a value for each. */
export const HOTSPOT_METRICS = Object.freeze(['churn_x_complexity', 'churn', 'complexity', 'code_age', 'ownership', 'bug_fixes']);

export const DEFAULT_HOTSPOT_METRIC = 'churn_x_complexity';

/**
 * The interim hotspot score: commits touching the file (following renames)
 * times the file's summed cyclomatic complexity. Null when the file's churn
 * is not known (history unavailable or not analysed yet).
 *
 * Epic 5 moves this function into the Load reporting stage (report_hotspot.score).
 *
 * @param {{churnCommits: number|null, complexitySum: number}} file
 * @returns {number|null}
 */
export function churnComplexityScore({ churnCommits, complexitySum }) {
  if (churnCommits === null || churnCommits === undefined) return null;
  return churnCommits * complexitySum;
}

/**
 * The Ownership metric (epic 4, FR-026): how siloed a file's knowledge is,
 * from git blame at HEAD (metric_file.top_owner_share and bus_factor):
 *
 *     ownership = top_owner_share / bus_factor
 *
 * 0..1, higher = more siloed, so it ranks highest first like the other
 * metrics. 1 means one author wrote every line; any file with bus factor 1
 * (one author owns at least half the lines) scores 0.5..1, and spreading
 * ownership over more authors lowers it. Null when the file was not blamed
 * (binary, generated, empty, blame failed) or history is unavailable.
 *
 * @param {{busFactor: number|null, topOwnerShare: number|null}} file
 * @returns {number|null}
 */
export function ownershipScore({ busFactor, topOwnerShare }) {
  if (busFactor === null || busFactor === undefined || topOwnerShare === null || topOwnerShare === undefined) return null;
  if (!(busFactor > 0)) return null;
  return topOwnerShare / busFactor;
}
