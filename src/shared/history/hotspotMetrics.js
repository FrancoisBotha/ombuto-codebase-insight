// Hotspot metrics shared by main (the read-only Hotspots queries) and the
// renderer (metric picker, legend and the "heuristic" tooltip), epic 3.
//
// Three pieces of interpretation live here and nowhere else (the third, the
// Ownership metric of epic 4, is `ownershipScore` below):
//
//   1. The churn × complexity score and the ranking order. Both the interim
//      Hotspots query and the Load reporting stage (report_hotspot, Epic 5)
//      use `churnComplexityScore` and `compareRankValues`, so the two
//      rankings cannot drift apart.
//
//   2. Fix-commit detection. A commit counts as a fix when its subject
//      (raw_commit.subject, first line of the message) contains one of
//      FIX_COMMIT_KEYWORDS as a whole word, case-insensitively. Words are runs
//      of letters and digits, so "fix:", "fix(api):", "Hotfix for x",
//      'Revert "y"' and "Fixes #12" match, while "prefix" and "debugger" do
//      not. It is a heuristic (the UI says so): it is evaluated at query time
//      and nothing is stored.
//
// Hotspot scope (SCORE-006, epic 50 FR-248): hotspots are files of fileRole
// 'source' (epic 48); `inHotspotScope` with includeTests also admits 'test'
// files (the Hotspots screen's "Include test files"). The stored ranking
// (report_hotspot) holds only in-scope source files with a score above zero.
import { fileRole } from '../files/fileRoles.js';

/** fileRoles a hotspot list holds: source by default, plus test with includeTests. */
export const HOTSPOT_ROLES = Object.freeze(['source']);
export const HOTSPOT_ROLES_WITH_TESTS = Object.freeze(['source', 'test']);

/**
 * True when `file` belongs in a hotspot list: its fileRole is 'source', or
 * 'test' with `includeTests`. Generated files are never in scope.
 *
 * @param {{path: string, language?: string|null, isGenerated?: boolean}} file
 * @param {{includeTests?: boolean}} [options]
 * @returns {boolean}
 */
export function inHotspotScope(file, { includeTests = false } = {}) {
  const role = fileRole({ path: file.path, language: file.language ?? undefined, isGenerated: file.isGenerated === true });
  return (includeTests ? HOTSPOT_ROLES_WITH_TESTS : HOTSPOT_ROLES).includes(role);
}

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
 * Also report_hotspot.score, written by the Load reporting stage.
 *
 * @param {{churnCommits: number|null, complexitySum: number}} file
 * @returns {number|null}
 */
export function churnComplexityScore({ churnCommits, complexitySum }) {
  if (churnCommits === null || churnCommits === undefined) return null;
  return churnCommits * complexitySum;
}

/**
 * Hotspot ranking order, shared by the interim Hotspots query and the Load
 * reporting stage (report_hotspot): highest value first, files with no value
 * (null) last, ties by path (code-unit order). Use as a sort comparator body.
 *
 * @param {number|null} va
 * @param {number|null} vb
 * @param {string} pathA
 * @param {string} pathB
 * @returns {number}
 */
export function compareRankValues(va, vb, pathA, pathB) {
  const na = va === null || va === undefined;
  const nb = vb === null || vb === undefined;
  if (na && !nb) return 1;
  if (nb && !na) return -1;
  if (!na && va !== vb) return vb - va;
  return pathA < pathB ? -1 : pathA > pathB ? 1 : 0;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The computed (never AI) reason stored in report_hotspot.reason, e.g.
 * "Changed in 42 commits, complexity 310, 1 owner". "Owners" is the bus
 * factor over human identities (epic 46 FR-225, AUTHID-011): the fewest
 * people who own at least half the human-owned lines; bots and AI agents are
 * never owners. Bus factor 0 (no human-owned line) reads "no human owner".
 *
 * @param {{churnCommits: number, complexitySum: number, busFactor: number}} file
 * @returns {string}
 */
export function hotspotReason({ churnCommits, complexitySum, busFactor }) {
  const owners = busFactor === 0 ? 'no human owner' : plural(busFactor, 'owner');
  return `Changed in ${plural(churnCommits, 'commit')}, complexity ${complexitySum}, ${owners}`;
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
