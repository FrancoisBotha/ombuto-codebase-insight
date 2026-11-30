// Which lockfile paths the dependency check counts (DEPHL-001, DEPFX-001).
// Shared by lockfile extraction (./extractLockfiles.js) and the dependency
// transform (./dependencyMetrics.js), so both apply the same rules:
//
//   vendored  inside a vendored or build folder (GENERATED_DIRS: node_modules/,
//             vendor/ …): someone else's package. Ignored and not counted.
//   test      test code by the rule fileRoles uses for the `test` role
//             (isTestCodePath: isTestPath, or a TEST_SUPPORT_DIRS folder
//             anywhere in the path; epic 52 FR-257). Sample lockfiles for
//             parser tests are test data, not the product's dependencies:
//             not parsed, no dependency rows, no registry or advisory lookup,
//             but counted (metric_dependency_skipped_lockfile).
//   counted   everything else.
//
// A vendored folder wins over a test folder (node_modules/x/test/… is
// vendored). Callers check the run's exclusions and the lockfile name first.
import { GENERATED_DIRS } from '../../shared/files/fileHeuristics.js';
import { isTestCodePath } from '../../shared/files/fileRoles.js';

export const LOCKFILE_SCOPE = Object.freeze({ COUNTED: 'counted', VENDORED: 'vendored', TEST: 'test' });

/** True when a folder of the path is a vendored or build folder. */
export function inVendoredFolder(path) {
  return path
    .split('/')
    .slice(0, -1)
    .some((d) => GENERATED_DIRS.includes(d));
}

/**
 * The scope of one lockfile path (see the file comment).
 *
 * @param {string} path  repo-relative, forward slashes
 * @returns {'counted'|'vendored'|'test'}
 */
export function lockfileScope(path) {
  if (inVendoredFolder(path)) return LOCKFILE_SCOPE.VENDORED;
  if (isTestCodePath(path)) return LOCKFILE_SCOPE.TEST;
  return LOCKFILE_SCOPE.COUNTED;
}
