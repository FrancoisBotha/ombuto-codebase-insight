// The npx launcher (NPX-001, epic 44 §3.1). Starts the Electron app that
// ships in this package: it resolves the Electron binary through the
// `electron` package, spawns it with the package root as the app path and the
// user's arguments after it, inherits stdio, forwards Ctrl+C (SIGINT) and
// SIGTERM to the child, and resolves with Electron's exit code. It makes no
// network calls of its own (epic 44 §4).
import { spawn as childSpawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The installed package root: Electron's app path (package.json "main"). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM'];

/** The Electron executable, as the `electron` package reports it. */
export function resolveElectronPath() {
  const require = createRequire(import.meta.url);
  return require('electron');
}

/**
 * Runs Electron on the app and resolves with the exit code to leave with.
 * Every dependency is injectable so tests start no real process.
 */
export function launch({
  argv = process.argv.slice(2),
  electronPath = resolveElectronPath(),
  packageRoot = PACKAGE_ROOT,
  spawn = childSpawn,
  proc = process,
  logError = (msg) => console.error(msg),
} = {}) {
  return new Promise((resolve) => {
    const child = spawn(electronPath, [packageRoot, ...argv], {
      stdio: 'inherit',
      windowsHide: false,
      env: proc.env,
    });

    let closed = false;
    const handlers = FORWARDED_SIGNALS.map((signal) => {
      const handler = () => {
        if (!closed) child.kill(signal);
      };
      proc.on(signal, handler);
      return [signal, handler];
    });

    const finish = (code) => {
      if (closed) return;
      closed = true;
      for (const [signal, handler] of handlers) proc.removeListener(signal, handler);
      resolve(code);
    };

    child.on('error', (err) => {
      logError(`ombuto-codebase-insight: could not start Electron (${electronPath}): ${err.message}`);
      finish(1);
    });

    child.on('close', (code, signal) => {
      if (code === null) {
        logError(`ombuto-codebase-insight: Electron exited with signal ${signal}`);
        finish(1);
        return;
      }
      finish(code);
    });
  });
}
