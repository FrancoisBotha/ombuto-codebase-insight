// Busy guard for opening a repository (OPINV-009). While the pipeline worker
// is analysing one repository, REPO_OPEN_PATH and REPO_OPEN_DIALOG must not
// switch the app to a different one: the run would keep writing to the old
// repo's insight.db while the UI shows the new repo. Same refusal pattern as
// RECENTS_REMOVE in main.js. Pure of Electron so it can be unit tested.
import { validateRepoFolder } from './validateRepoFolder.js';
import { repoId as computeRepoId } from '../../shared/db/insightDb.js';

export const BUSY_MESSAGE =
  'Another repository is being analysed. Wait for the analysis to finish, then switch repositories.';

/**
 * repoId of the git work tree that contains `folderPath`, or null when the
 * folder is not a usable repository.
 * @param {string} folderPath
 */
export async function resolveRepoIdFor(folderPath) {
  const valid = await validateRepoFolder(folderPath);
  return valid.ok ? computeRepoId(valid.root) : null;
}

/**
 * Wraps `open(folderPath)` so it returns `{ ok: false, reason: 'busy', message }`
 * when a run is in flight for a repository other than the one being opened.
 * Re-opening the repository under analysis is allowed.
 *
 * @param {object} deps
 * @param {{isRunning: (repoId?: string) => boolean}} deps.workerManager
 * @param {(folderPath: string) => Promise<object>} deps.open
 * @param {(folderPath: string) => Promise<string|null>} [deps.resolveRepoId]
 * @returns {(folderPath: string) => Promise<object>}
 */
export function createGuardedOpen({ workerManager, open, resolveRepoId = resolveRepoIdFor } = {}) {
  if (!workerManager || typeof workerManager.isRunning !== 'function') {
    throw new TypeError('createGuardedOpen needs a workerManager');
  }
  if (typeof open !== 'function') throw new TypeError('createGuardedOpen needs open(folderPath)');

  return async function guardedOpen(folderPath) {
    if (workerManager.isRunning()) {
      const id = await resolveRepoId(folderPath);
      if (!id || !workerManager.isRunning(id)) {
        return { ok: false, reason: 'busy', message: BUSY_MESSAGE };
      }
    }
    return open(folderPath);
  };
}
