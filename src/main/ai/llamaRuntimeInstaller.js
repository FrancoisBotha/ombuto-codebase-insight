// "Install local AI runtime" (epic 44 §3.3, NPX-005). Runs the user's npm
// (npm.cmd on Windows) to install the pinned node-llama-cpp into
// <userData>/runtime:
//
//   npm install node-llama-cpp@<pinned> --prefix <runtimeDir> --no-save
//       --no-audit --no-fund --loglevel http
//
// - Nothing runs until install() is called, and main calls it only from the
//   RUNTIME_INSTALL IPC request (the user's click).
// - npm's output is streamed line by line to onLine (progress).
// - One install at a time; cancel() kills the npm process tree.
// - The outcome is { ok: true } or { ok: false, code, message, tail? } with a
//   code from RUNTIME_INSTALL_ERROR: npm not found, a network failure, or a
//   failed install with the tail of npm's output.
// - npm.cmd is a batch file: since Node 20.12 it can only be spawned through
//   the shell, so on Windows the command runs with shell: true and the
//   runtime folder (which may hold spaces) is quoted.
//
// Pure of Electron: main injects nothing but the runtime folder; tests inject
// spawn, killTree and mkdir.
import fs from 'node:fs';
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { LLAMA_RUNTIME_PACKAGE, LLAMA_RUNTIME_VERSION } from '../../inference/llamaRuntime.js';

export const RUNTIME_INSTALL_ERROR = Object.freeze({
  BUSY: 'busy',
  NPM_NOT_FOUND: 'npm_not_found',
  NETWORK: 'network_failure',
  INSTALL_FAILED: 'install_failed',
  CANCELLED: 'cancelled',
});

/** Lines of npm's output kept for an install_failed or network_failure report. */
export const TAIL_LINES = 20;

const NPM_MISSING_PATTERN = /is not recognized as an internal or external command|npm(?:\.cmd)?: (?:command )?not found|command not found: npm/i;
const NETWORK_PATTERN =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|ESOCKETTIMEDOUT|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|SELF_SIGNED_CERT_IN_CHAIN)\b|network request to .* failed|request to .* failed, reason:/i;

/** The npm executable for this platform. */
export function npmCommand(platform = process.platform) {
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

/** Kills npm and what it started: taskkill /T on Windows (npm runs under cmd.exe), SIGTERM elsewhere. */
function defaultKillTree(child, platform = process.platform) {
  if (platform === 'win32' && Number.isInteger(child?.pid)) {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return;
    } catch {
      // fall through to kill()
    }
  }
  try {
    child?.kill?.('SIGTERM');
  } catch {
    // already gone
  }
}

/** Splits a stream into lines (\n, \r\n or a bare \r), skipping empty ones. */
function lineSplitter(onLine) {
  let buffered = '';
  return {
    push(chunk) {
      buffered += String(chunk);
      const parts = buffered.split(/\r\n|\n|\r/);
      buffered = parts.pop();
      for (const line of parts) if (line.trim() !== '') onLine(line);
    },
    flush() {
      if (buffered.trim() !== '') onLine(buffered);
      buffered = '';
    },
  };
}

/**
 * @param {object} deps
 * @param {string} deps.runtimeDir  <userData>/runtime
 * @param {typeof nodeSpawn} [deps.spawn]
 * @param {string} [deps.platform]
 * @param {(child: object) => void} [deps.killTree]
 * @param {(dir: string) => void} [deps.mkdir]
 * @param {NodeJS.ProcessEnv} [deps.env]
 * @param {string} [deps.version]  the pinned node-llama-cpp version
 */
export function createLlamaRuntimeInstaller({
  runtimeDir,
  spawn = nodeSpawn,
  platform = process.platform,
  killTree = (child) => defaultKillTree(child, platform),
  mkdir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  env = process.env,
  version = LLAMA_RUNTIME_VERSION,
} = {}) {
  if (typeof runtimeDir !== 'string' || runtimeDir === '') throw new TypeError('createLlamaRuntimeInstaller needs a runtimeDir');

  /** @type {{child: object, cancelled: boolean} | null} */
  let current = null;

  function commandLine() {
    const win = platform === 'win32';
    const prefix = win ? `"${runtimeDir}"` : runtimeDir;
    return {
      command: npmCommand(platform),
      args: ['install', `${LLAMA_RUNTIME_PACKAGE}@${version}`, '--prefix', prefix, '--no-save', '--no-audit', '--no-fund', '--loglevel', 'http'],
      options: { cwd: runtimeDir, env, shell: win, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    };
  }

  /**
   * Installs the runtime. Resolves when npm exits (never rejects).
   * @param {{onLine?: (line: string) => void}} [opts]
   * @returns {Promise<{ok: true} | {ok: false, code: string, message: string, tail?: string}>}
   */
  function install({ onLine } = {}) {
    if (current) {
      return Promise.resolve({ ok: false, code: RUNTIME_INSTALL_ERROR.BUSY, message: 'The local AI runtime is already being installed.' });
    }
    const lines = [];
    const emit = (line) => {
      lines.push(line);
      if (lines.length > TAIL_LINES * 4) lines.splice(0, lines.length - TAIL_LINES);
      try {
        onLine?.(line);
      } catch {
        // a listener's failure doesn't stop the install
      }
    };
    const tail = () => lines.slice(-TAIL_LINES).join('\n');
    const state = { child: null, cancelled: false };
    current = state;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (current === state) current = null;
        resolve(result);
      };
      const npmMissing = () =>
        finish({
          ok: false,
          code: RUNTIME_INSTALL_ERROR.NPM_NOT_FOUND,
          message: 'npm was not found. Install Node.js (which includes npm) and make sure npm is on your PATH, then try again.',
        });

      let child;
      try {
        mkdir(runtimeDir);
        const { command, args, options } = commandLine();
        child = spawn(command, args, options);
      } catch (err) {
        if (err?.code === 'ENOENT') return npmMissing();
        return finish({ ok: false, code: RUNTIME_INSTALL_ERROR.INSTALL_FAILED, message: `Could not run npm: ${err?.message ?? String(err)}`, tail: '' });
      }
      state.child = child;

      const out = lineSplitter(emit);
      const err = lineSplitter(emit);
      child.stdout?.on?.('data', (chunk) => out.push(chunk));
      child.stderr?.on?.('data', (chunk) => err.push(chunk));

      child.on('error', (e) => {
        if (e?.code === 'ENOENT') npmMissing();
        else finish({ ok: false, code: RUNTIME_INSTALL_ERROR.INSTALL_FAILED, message: `Could not run npm: ${e?.message ?? String(e)}`, tail: tail() });
      });

      child.on('close', (code, signal) => {
        out.flush();
        err.flush();
        if (state.cancelled) {
          finish({ ok: false, code: RUNTIME_INSTALL_ERROR.CANCELLED, message: 'The install was cancelled.' });
          return;
        }
        if (code === 0) {
          finish({ ok: true });
          return;
        }
        const text = lines.join('\n');
        if (NPM_MISSING_PATTERN.test(text)) {
          npmMissing();
        } else if (NETWORK_PATTERN.test(text)) {
          finish({
            ok: false,
            code: RUNTIME_INSTALL_ERROR.NETWORK,
            message: 'npm could not reach the package registry. Check your network connection (and any npm proxy settings), then try again.',
            tail: tail(),
          });
        } else {
          finish({
            ok: false,
            code: RUNTIME_INSTALL_ERROR.INSTALL_FAILED,
            message: `npm install failed (${signal ? `signal ${signal}` : `exit code ${code ?? 'unknown'}`}).`,
            tail: tail(),
          });
        }
      });
    });
  }

  /** Stops the running install. True when one was running. */
  function cancel() {
    if (!current?.child) return false;
    current.cancelled = true;
    killTree(current.child);
    return true;
  }

  return {
    install,
    cancel,
    isRunning: () => current !== null,
    runtimeDir,
  };
}
