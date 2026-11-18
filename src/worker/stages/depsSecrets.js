// Stage 4, Dependencies & secrets (Architecture §3; epic 8 and epic 9).
//
// Dependencies half, lockfile extraction (DEPHL-001, FR-049): finds the
// supported lockfiles at the analysed commit, respecting the run's
// exclusions, and parses them into raw_lockfile and raw_lockfile_entry with
// direct and dev flags. Parsers come from the format registry in
// src/worker/deps/lockfiles/index.js; see src/worker/deps/extractLockfiles.js
// for the re-use and malformed-lockfile rules. Registry/OSV lookups (FR-050,
// FR-051) and secret scanning (epic 9) arrive in later tickets.
//
// Runs synchronously inside the runner's transaction. Returns
// `{ rowsWritten }`, or `{ rowsWritten, warning }` when some lockfile could
// not be parsed; a malformed lockfile never fails the run.
import { extractLockfiles } from '../deps/extractLockfiles.js';

/**
 * @param {{db: import('better-sqlite3').Database, commitSha: string,
 *          isExcluded?: (path: string) => boolean, progress?: Function}} ctx
 * @param {{registry?: object, warn?: (message: string) => void}} [deps]
 * @returns {{rowsWritten: number, warning?: string}}
 */
export function runDepsSecrets(ctx, deps = {}) {
  const lockfiles = extractLockfiles(ctx, deps);
  return lockfiles.warning ? { rowsWritten: lockfiles.rowsWritten, warning: lockfiles.warning } : { rowsWritten: lockfiles.rowsWritten };
}

/** Registry entry for src/worker/stages/index.js. */
export const depsSecretsStage = Object.freeze({
  id: 'deps_secrets',
  label: 'Dependencies & secrets',
  run: (ctx) => runDepsSecrets(ctx),
});
