// Opening a repository from the command line (NPX-002, epic 44 §3.2):
// `ombuto-codebase-insight [path]`, `npm start -- <path>` or a packaged app
// started with a path. Pure of Electron so it can be unit tested; main.js
// wires it to process.argv, app.requestSingleInstanceLock() and the
// 'second-instance' event.
//
// Electron's argv differs by how the app was started:
//   packaged app          [exe, ...userArgs]
//   `electron .`          [electron, '.', ...userArgs]            (process.defaultApp)
//   npx launcher          [electron, <packageRoot>, ...userArgs]  (process.defaultApp)
// and Electron or Chromium add switches (--inspect=…, --allow-file-access-from-files,
// --original-process-start-time=… on a second instance, macOS -psn_…), in any order.
import path from 'node:path';

/**
 * The repository path on an app argv, resolved against `cwd`, or null.
 * Skips argv[0] (the executable), switches (anything starting with `-`) and,
 * when `defaultApp` (Electron running an app folder), the first positional,
 * which is the app path. A `--` ends the switches: what follows is taken as
 * given.
 *
 * @param {string[]|undefined} argv
 * @param {{ cwd: string, defaultApp?: boolean }} options
 * @returns {string|null}
 */
export function parseLaunchPath(argv, { cwd, defaultApp = false } = {}) {
  if (!Array.isArray(argv) || argv.length < 2) return null;
  let appPathPending = defaultApp;
  let switchesOver = false;
  for (const arg of argv.slice(1)) {
    if (typeof arg !== 'string' || arg === '') continue;
    if (!switchesOver) {
      if (arg === '--') {
        switchesOver = true;
        continue;
      }
      if (arg.startsWith('-')) continue;
    }
    if (appPathPending) {
      appPathPending = false;
      continue;
    }
    return path.resolve(cwd ?? process.cwd(), arg);
  }
  return null;
}

/**
 * The path a second launch hands over. The second instance resolves its own
 * path against its own working directory and sends it as the lock's
 * additional data ({ repoPath }), which is exact; argv in 'second-instance'
 * can be reordered or have switches appended, so it is only the fallback
 * when no additional data arrived.
 *
 * @param {{ argv: string[], workingDirectory: string, additionalData?: unknown, defaultApp?: boolean }} event
 * @returns {string|null}
 */
export function secondInstancePath({ argv, workingDirectory, additionalData, defaultApp = false }) {
  if (additionalData && typeof additionalData === 'object' && 'repoPath' in additionalData) {
    const p = additionalData.repoPath;
    return typeof p === 'string' && p !== '' ? path.resolve(workingDirectory ?? process.cwd(), p) : null;
  }
  return parseLaunchPath(argv, { cwd: workingDirectory, defaultApp });
}

/**
 * Holds the command-line path waiting to be opened until a window asks for
 * it (the renderer may still be loading). The latest request wins; `notify`
 * tells the windows a path is waiting.
 *
 * @param {{ notify?: () => void }} [deps]
 */
export function createLaunchOpenQueue({ notify = () => {} } = {}) {
  let pending = null;
  return {
    request(folderPath) {
      if (typeof folderPath !== 'string' || folderPath === '') return;
      pending = folderPath;
      notify();
    },
    /** The waiting path, once; null when there is none. */
    take() {
      const p = pending;
      pending = null;
      return p;
    },
  };
}

/** Restores (if minimised), shows and focuses `win`; false without a usable window. */
export function revealWindow(win) {
  if (!win || win.isDestroyed?.()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
}
