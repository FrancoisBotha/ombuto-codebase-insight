// Hotspot metrics shared by main (the read-only Hotspots queries) and the
// renderer (metric picker, legend and the "heuristic" tooltip), epic 3.
//
// Two pieces of interpretation live here and nowhere else:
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
export const HOTSPOT_METRICS = Object.freeze(['churn_x_complexity', 'churn', 'complexity', 'code_age', 'bug_fixes']);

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
