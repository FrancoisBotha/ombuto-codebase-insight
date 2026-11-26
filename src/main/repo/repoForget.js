// Delete data and Forget repository (epic 37 FR-205, NFR-071, DBTAB-002): the
// one main-side implementation of every repo-data delete. Welcome's "Remove
// from recents" (RECENTS_REMOVE) and the Settings → Databases actions
// (databases:delete-data, databases:forget) all come through here.
//
//   deleteRepoData(repoId)  removes <userData>/repos/<repoId> only; the
//                           recents entry and every per-repo setting stay,
//                           so the next open analyses from scratch.
//   forgetRepo(repoId)      removes the data folder, the recents entry and
//                           every per-repo setting (each store's
//                           remove(repoId)). Works for an orphan id that is
//                           not in recents.
//
// Safety: only `path.join(userData, 'repos', id)` for a 32-hex id is ever
// deleted, and only when it is a real folder (not a symlink or junction)
// whose realpath sits directly inside the realpath of <userData>/repos.
// Anything else is refused. The analysed repository's own folder is never
// touched: nothing here ever sees its path.
//
// Before deleting, both refuse while the worker is analysing the repo, then
// close every handle main holds on its database (the session connection and
// the opener's current repo; Windows won't delete an open database file).
// Deletion retries briefly on EBUSY / EPERM, then reports a clear error.
//
// Pure of Electron so it can be unit tested: main.js wires the stores with
// configureRepoForget() and calls the module-level functions; tests use
// createRepoForget() with in-memory stores.
import fsp from 'node:fs/promises';
import path from 'node:path';

const REPO_DATA_ID_RE = /^[0-9a-f]{32}$/;
const LOCK_CODES = new Set(['EBUSY', 'EPERM']);
const DEFAULT_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAY_MS = 200;

export const RUNNING_MESSAGE = 'This repository is being analysed. Wait for the analysis to finish, then try again.';

/** True for a repo data folder name: exactly 32 lower-case hex characters. */
export function isValidRepoDataId(id) {
  return typeof id === 'string' && REPO_DATA_ID_RE.test(id);
}

const refuse = (reason, message) => ({ ok: false, reason, message });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} deps
 * @param {string} deps.userDataPath
 * @param {{remove: (repoId: string) => Promise<unknown>}} deps.recents
 * @param {Record<string, {remove: (repoId: string) => unknown}>} deps.stores  every per-repo store, by name
 * @param {(repoId: string) => boolean} deps.isRunning                       the worker's run-in-flight check
 * @param {{repoId: () => string|null, close: () => void}} [deps.session]  main's readonly session connection
 * @param {{current: () => ({repoId: string}|null), close: () => void}} [deps.opener]
 * @param {Function} [deps.rm]       fs.promises.rm (tests inject lock errors)
 * @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {number} [deps.attempts]   tries before giving up on a locked folder
 * @param {number} [deps.retryDelayMs]
 */
export function createRepoForget({
  userDataPath,
  recents,
  stores = {},
  isRunning,
  session,
  opener,
  rm = fsp.rm,
  sleep = delay,
  attempts = DEFAULT_ATTEMPTS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  if (typeof userDataPath !== 'string' || userDataPath === '') throw new TypeError('createRepoForget needs a userDataPath');
  if (!recents || typeof recents.remove !== 'function') throw new TypeError('createRepoForget needs a recents store');
  if (typeof isRunning !== 'function') throw new TypeError('createRepoForget needs isRunning(repoId)');
  for (const [name, store] of Object.entries(stores)) {
    if (!store || typeof store.remove !== 'function') throw new TypeError(`createRepoForget: store ${name} has no remove(repoId)`);
  }

  const reposRoot = path.join(userDataPath, 'repos');
  const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

  /** Refuses a running repo, then closes main's handles on its database. */
  function prepare(repoId) {
    if (!isValidRepoDataId(repoId)) {
      return refuse('invalid-id', `Refused: ${JSON.stringify(repoId)} is not a valid repository id.`);
    }
    if (isRunning(repoId)) return refuse('running', RUNNING_MESSAGE);
    if (session && session.repoId() === repoId) session.close();
    if (opener && opener.current()?.repoId === repoId) opener.close();
    return null;
  }

  /**
   * The folder to delete, null when there is none, or a refusal. The target
   * must be a real directory (lstat: not a link or junction) whose realpath
   * sits directly inside the realpath of <userData>/repos.
   */
  async function resolveTarget(repoId) {
    const target = path.join(reposRoot, repoId);
    const unsafe = refuse('unsafe-path', `Refused: the data folder for ${repoId} is not a plain folder inside ${reposRoot}.`);
    let stat;
    try {
      const rootStat = await fsp.lstat(reposRoot);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return unsafe;
      const [realUserData, realRoot] = await Promise.all([fsp.realpath(userDataPath), fsp.realpath(reposRoot)]);
      if (!samePath(realRoot, path.join(realUserData, 'repos'))) return unsafe;
      stat = await fsp.lstat(target);
    } catch (err) {
      if (err?.code === 'ENOENT') return { target: null };
      throw err;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return unsafe;
    const [realRoot, realTarget] = await Promise.all([fsp.realpath(reposRoot), fsp.realpath(target)]);
    if (!samePath(path.dirname(realTarget), realRoot) || !samePath(path.basename(realTarget), repoId)) return unsafe;
    return { target };
  }

  async function deleteFolder(repoId) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        // A lock retry yields to other processes: never reuse a previously
        // checked path after that wait, since a parent can become a junction.
        const resolved = await resolveTarget(repoId);
        if (resolved.ok === false) return resolved;
        // Path resolution and lock backoff yield to IPC: analysis may have
        // started since prepare(). Refuse before touching data or settings.
        if (isRunning(repoId)) return refuse('running', RUNNING_MESSAGE);
        if (resolved.target === null) return { ok: true };
        await rm(resolved.target, { recursive: true, force: true });
        return { ok: true };
      } catch (err) {
        const locked = LOCK_CODES.has(err?.code);
        if (locked && attempt < attempts) {
          await sleep(retryDelayMs * attempt);
          continue;
        }
        if (locked) {
          return refuse(
            'locked',
            `Could not delete the repository data: its database files are in use by another program (${err.code}). Close it and try again.`,
          );
        }
        return refuse('error', `Could not delete the repository data: ${err?.message ?? err}`);
      }
    }
  }

  return {
    /** Removes the repo's data folder only. Resolves { ok: true } or { ok: false, reason, message }. */
    async deleteRepoData(repoId) {
      const refused = prepare(repoId);
      if (refused) return refused;
      return deleteFolder(repoId);
    },

    /**
     * Removes the data folder, then the recents entry and every per-repo
     * setting. When the folder can't be deleted, nothing else is removed so
     * the user can retry. Resolves { ok: true } or { ok: false, reason, message }.
     */
    async forgetRepo(repoId) {
      const refused = prepare(repoId);
      if (refused) return refused;
      const deleted = await deleteFolder(repoId);
      if (!deleted.ok) return deleted;

      const failures = [];
      try {
        await recents.remove(repoId);
      } catch (err) {
        failures.push(`recents (${err?.message ?? err})`);
      }
      for (const [name, store] of Object.entries(stores)) {
        try {
          store.remove(repoId);
        } catch (err) {
          failures.push(`${name} (${err?.message ?? err})`);
        }
      }
      if (failures.length) {
        return refuse('error', `The repository data was deleted, but some settings could not be removed: ${failures.join(', ')}.`);
      }
      return { ok: true };
    },
  };
}

let configured = null;

/** Wires the module-level deleteRepoData / forgetRepo (main.js, at start-up). */
export function configureRepoForget(deps) {
  configured = createRepoForget(deps);
  return configured;
}

function requireConfigured() {
  if (!configured) throw new Error('repoForget: call configureRepoForget() first');
  return configured;
}

/** See createRepoForget().deleteRepoData. */
export function deleteRepoData(repoId) {
  return requireConfigured().deleteRepoData(repoId);
}

/** See createRepoForget().forgetRepo. */
export function forgetRepo(repoId) {
  return requireConfigured().forgetRepo(repoId);
}
