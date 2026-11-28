// The npx launcher (NPX-001 and NPX-003, epic 44 §3.1 and §3.2).
//
//   ombuto-codebase-insight [path]                                 open the app
//   ombuto-codebase-insight mcp --repo <path> [--user-data <dir>]  MCP server (stdio)
//   ombuto-codebase-insight --help | --version
//
// Opening the app resolves the Electron binary through the `electron`
// package and spawns it with the package root as the app path and the user's
// arguments after it. `mcp` spawns the same binary with ELECTRON_RUN_AS_NODE=1
// on src/mcp/server.js, so the app's better-sqlite3 build loads; stdout
// belongs to the MCP protocol, so the launcher itself never writes to it in
// that mode. Both inherit stdio, forward Ctrl+C (SIGINT) and SIGTERM to the
// child, and resolve with the child's exit code. --help and --version print
// and resolve 0 without starting Electron. The launcher makes no network
// calls of its own (epic 44 §4).
import { spawn as childSpawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The installed package root: Electron's app path (package.json "main"). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM'];

const COMMAND = 'ombuto-codebase-insight';

export const USAGE = `Usage:
  ${COMMAND} [path]
      Open the app. With a path, open that repository and analyse it.
  ${COMMAND} mcp --repo <path> [--user-data <dir>]
      Run the read-only MCP server for that repository over stdio.
      --user-data defaults to the app's own data folder.
  ${COMMAND} --version
      Print the version.
  ${COMMAND} --help
      Print this help.
`;

/** The Electron executable, as the `electron` package reports it. */
export function resolveElectronPath() {
  const require = createRequire(import.meta.url);
  return require('electron');
}

/** The version in the package's own package.json. */
export function packageVersion(packageRoot = PACKAGE_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).version;
}

/** Spawns Electron, forwards signals, and resolves with the exit code to leave with. */
function runElectron({ electronPath, args, env, spawn, proc, logError, what }) {
  return new Promise((resolve) => {
    const child = spawn(electronPath, args, {
      stdio: 'inherit',
      windowsHide: false,
      env,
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
      logError(`${COMMAND}: could not start ${what} (${electronPath}): ${err.message}`);
      finish(1);
    });

    child.on('close', (code, signal) => {
      if (code === null) {
        logError(`${COMMAND}: ${what} exited with signal ${signal}`);
        finish(1);
        return;
      }
      finish(code);
    });
  });
}

const defaultLogError = (msg) => process.stderr.write(`${msg}\n`);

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
  logError = defaultLogError,
} = {}) {
  return runElectron({
    electronPath,
    args: [packageRoot, ...argv],
    env: proc.env,
    spawn,
    proc,
    logError,
    what: 'Electron',
  });
}

/**
 * Runs the MCP server (src/mcp/server.js) under Electron as Node, with the
 * user's flags passed through. Writes nothing to stdout.
 */
export function launchMcp({
  argv = [],
  electronPath = resolveElectronPath(),
  packageRoot = PACKAGE_ROOT,
  spawn = childSpawn,
  proc = process,
  logError = defaultLogError,
} = {}) {
  return runElectron({
    electronPath,
    args: [path.join(packageRoot, 'src', 'mcp', 'server.js'), ...argv],
    env: { ...proc.env, ELECTRON_RUN_AS_NODE: '1' },
    spawn,
    proc,
    logError,
    what: 'the MCP server',
  });
}

/**
 * The bin entry: dispatches on the first argument and resolves with the exit
 * code. Electron is resolved only when a command needs it.
 */
export async function runLauncher({
  argv = process.argv.slice(2),
  electronPath,
  resolveElectron = resolveElectronPath,
  packageRoot = PACKAGE_ROOT,
  spawn = childSpawn,
  proc = process,
  writeOut = (text) => process.stdout.write(text),
  logError = defaultLogError,
} = {}) {
  const [first, ...rest] = argv;
  if (first === '--help' || first === '-h') {
    writeOut(USAGE);
    return 0;
  }
  if (first === '--version' || first === '-v') {
    writeOut(`${packageVersion(packageRoot)}\n`);
    return 0;
  }
  const deps = { electronPath: electronPath ?? resolveElectron(), packageRoot, spawn, proc, logError };
  if (first === 'mcp') return launchMcp({ argv: rest, ...deps });
  return launch({ argv, ...deps });
}
