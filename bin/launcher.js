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
// and resolve 0 without starting Electron. On Linux, an app launch that fails
// on Chromium's SUID sandbox helper is retried once with --no-sandbox (NPX-004);
// `mcp` never is, as ELECTRON_RUN_AS_NODE does not use the sandbox. The
// launcher makes no network calls of its own (epic 44 §4).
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

/**
 * Chromium's fatal startup error when chrome-sandbox lacks the SUID bit
 * (setuid_sandbox_host.cc): "The SUID sandbox helper binary was found, but is
 * not configured correctly...".
 */
const SUID_SANDBOX_ERROR = /SUID sandbox helper binary/;

/** Cap on the stderr kept for matching; the error comes within the first lines. */
const STDERR_SCAN_LIMIT = 64 * 1024;

/**
 * Spawns Electron and forwards signals. Resolves with how it ended:
 * `{ code, signal }` or `{ error }`. With `onStderr`, stderr is piped and every
 * chunk handed to it; otherwise stdio is inherited.
 */
function spawnElectron({ electronPath, args, env, spawn, proc, onStderr }) {
  return new Promise((resolve) => {
    const child = spawn(electronPath, args, {
      stdio: onStderr ? ['inherit', 'inherit', 'pipe'] : 'inherit',
      windowsHide: false,
      env,
    });
    if (onStderr && child.stderr) child.stderr.on('data', onStderr);

    let closed = false;
    const handlers = FORWARDED_SIGNALS.map((signal) => {
      const handler = () => {
        if (!closed) child.kill(signal);
      };
      proc.on(signal, handler);
      return [signal, handler];
    });

    const finish = (outcome) => {
      if (closed) return;
      closed = true;
      for (const [signal, handler] of handlers) proc.removeListener(signal, handler);
      resolve(outcome);
    };

    child.on('error', (error) => finish({ error }));
    child.on('close', (code, signal) => finish({ code, signal }));
  });
}

/** The exit code to leave with for a spawnElectron outcome; reports failures. */
function exitCodeOf(outcome, { electronPath, logError, what }) {
  if (outcome.error) {
    logError(`${COMMAND}: could not start ${what} (${electronPath}): ${outcome.error.message}`);
    return 1;
  }
  if (outcome.code === null) {
    logError(`${COMMAND}: ${what} exited with signal ${outcome.signal}`);
    return 1;
  }
  return outcome.code;
}

/** Spawns Electron, forwards signals, and resolves with the exit code to leave with. */
async function runElectron({ electronPath, args, env, spawn, proc, logError, what }) {
  const outcome = await spawnElectron({ electronPath, args, env, spawn, proc });
  return exitCodeOf(outcome, { electronPath, logError, what });
}

const defaultLogError = (msg) => process.stderr.write(`${msg}\n`);

/** The one stderr line printed before the --no-sandbox retry (NPX-004). */
export function sandboxFallbackMessage(electronPath) {
  const helper = path.join(path.dirname(electronPath), 'chrome-sandbox');
  return `${COMMAND}: Electron's sandbox helper (${helper}) is not owned by root with mode 4755, ` +
    'so retrying with --no-sandbox. To fix it permanently, run: ' +
    `sudo chown root "${helper}" && sudo chmod 4755 "${helper}"`;
}

/**
 * Runs Electron on the app and resolves with the exit code to leave with.
 * Every dependency is injectable so tests start no real process.
 *
 * On Linux only (NPX-004), stderr is piped through to the user and scanned:
 * if the first launch fails with Chromium's SUID sandbox helper error, it is
 * retried once with --no-sandbox, with one stderr line saying why. Windows
 * and macOS never get --no-sandbox, and no other failure is retried.
 */
export async function launch({
  argv = process.argv.slice(2),
  electronPath = resolveElectronPath(),
  packageRoot = PACKAGE_ROOT,
  spawn = childSpawn,
  proc = process,
  platform = proc.platform,
  logError = defaultLogError,
} = {}) {
  const base = { electronPath, env: proc.env, spawn, proc };
  const report = { electronPath, logError, what: 'Electron' };
  const args = [packageRoot, ...argv];
  if (platform !== 'linux') return exitCodeOf(await spawnElectron({ ...base, args }), report);

  const stderrOut = proc.stderr ?? process.stderr;
  let seen = '';
  const first = await spawnElectron({
    ...base,
    args,
    onStderr: (chunk) => {
      stderrOut.write(chunk);
      if (seen.length < STDERR_SCAN_LIMIT) seen += String(chunk);
    },
  });
  const sandboxFailure = !first.error && first.code !== 0 && SUID_SANDBOX_ERROR.test(seen);
  if (!sandboxFailure) return exitCodeOf(first, report);

  logError(sandboxFallbackMessage(electronPath));
  return exitCodeOf(await spawnElectron({ ...base, args: ['--no-sandbox', ...args] }), report);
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
  platform = proc.platform,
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
  return launch({ argv, platform, ...deps });
}
