// Local CLI detection (epic 13 LCLI-001, FR-082). Finds Claude Code, Codex
// and Gemini CLI on PATH, reads each one's version and reports whether it is
// signed in — all without a shell.
//
// Rules this module keeps:
// - Every child process is started with `execFile`, an argument array and
//   `shell: false`. On Windows, npm's `.cmd` shims cannot be run without
//   cmd.exe, so they are resolved by reading the shim and running the target
//   script with node (or the target .exe) directly.
// - Every probe has a short timeout and never throws: a hung or failing path
//   lookup reports installed=false; a hung or failing version probe reports
//   version=null.
// - Signed-in status is read from each CLI's own credential file. When that
//   file is absent or unreadable the answer is 'unknown' — never a guess, and
//   no login/auth command is ever run.
// - Probes get an explicit env: a copy of the given environment without
//   API-key variables and without any value held in Codebase Insight's key
//   store.
import { execFile } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEY_PROVIDERS } from '../../../settings/apiKeyStore.js';

/** Default per-probe timeout in milliseconds. */
export const DEFAULT_PROBE_TIMEOUT_MS = 5000;

/** The supported CLIs. */
export const CLI_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'claude',
    displayName: 'Claude Code',
    command: 'claude',
    installCommand: 'npm i -g @anthropic-ai/claude-code',
  }),
  Object.freeze({
    id: 'codex',
    displayName: 'Codex',
    command: 'codex',
    installCommand: 'npm i -g @openai/codex',
  }),
  Object.freeze({
    id: 'gemini',
    displayName: 'Gemini CLI',
    command: 'gemini',
    installCommand: 'npm i -g @google/gemini-cli',
  }),
]);

/** Environment variables that carry API keys; never passed to a probe. */
const API_KEY_ENV_NAMES = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'CODEX_API_KEY',
  'OPENROUTER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
]);

/** Windows executables runnable without a shell, and shims we can resolve. */
const WIN_DIRECT_EXTS = new Set(['.exe', '.com']);
const WIN_SHIM_EXTS = new Set(['.cmd', '.bat']);

/** Case-insensitive env read (Windows env names are case-insensitive). */
function getEnv(env, name) {
  if (!env) return undefined;
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper) return env[key];
  }
  return undefined;
}

/**
 * The env handed to every probe: a copy of `env` without API-key variables
 * and without any variable whose value is one of `excludeValues`.
 *
 * @param {object} [options]
 * @param {Record<string, string|undefined>} [options.env]  defaults to process.env
 * @param {string[]} [options.excludeValues]  secrets that must not leak
 * @returns {Record<string, string>}
 */
export function buildProbeEnv({ env = process.env, excludeValues = [] } = {}) {
  const banned = new Set(excludeValues.filter((v) => typeof v === 'string' && v !== ''));
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string') continue;
    if (API_KEY_ENV_NAMES.has(name.toUpperCase())) continue;
    if (banned.has(value)) continue;
    out[name] = value;
  }
  return out;
}

/** Plaintext key-store values, so they can be kept out of probe envs. */
function keyStoreValues(keyStore) {
  if (!keyStore || typeof keyStore.getKey !== 'function') return [];
  const values = [];
  for (const provider of KEY_PROVIDERS) {
    try {
      const value = keyStore.getKey(provider);
      if (typeof value === 'string' && value !== '') values.push(value);
    } catch {
      // A locked or broken key store only means there is nothing to exclude.
    }
  }
  return values;
}

/** First version-looking token in a CLI's --version output, or null. */
export function parseVersion(output) {
  if (typeof output !== 'string') return null;
  const match = output.match(/\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?/);
  return match ? match[0] : null;
}

/**
 * Runs one probe. Resolves { ok, stdout } and never rejects; a probe that
 * outlives `timeoutMs` is killed and resolves { ok: false }.
 */
function runProbe(file, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill?.();
      } catch {
        // Already gone.
      }
      finish({ ok: false, stdout: '', timedOut: true });
    }, timeoutMs);
    try {
      child = execFile(
        file,
        args,
        {
          shell: false,
          windowsHide: true,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 1024 * 1024,
          encoding: 'utf8',
          env,
        },
        (error, stdout) => {
          if (error) finish({ ok: false, stdout: String(stdout ?? '') });
          else finish({ ok: true, stdout: String(stdout ?? '') });
        },
      );
    } catch {
      finish({ ok: false, stdout: '' });
    }
  });
}

/** Absolute path of `command` on PATH, or null. Uses where.exe / which. */
async function lookupOnPath(command, ctx) {
  const { platform, env } = ctx;
  if (platform === 'win32') {
    const systemRoot = getEnv(env, 'SystemRoot');
    const whereExe = systemRoot ? path.win32.join(systemRoot, 'System32', 'where.exe') : 'where.exe';
    const result = await runProbe(whereExe, [command], ctx);
    if (!result.ok) return null;
    const candidates = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && path.win32.isAbsolute(line));
    return (
      candidates.find((p) => {
        const ext = path.win32.extname(p).toLowerCase();
        return WIN_DIRECT_EXTS.has(ext) || WIN_SHIM_EXTS.has(ext);
      }) ?? null
    );
  }
  const result = await runProbe('which', [command], ctx);
  if (!result.ok) return null;
  const first = result.stdout.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '');
  return first && path.posix.isAbsolute(first) ? first : null;
}

/**
 * Reads an npm-style Windows `.cmd`/`.bat` shim and returns what it runs:
 * `{ script }` for a node script, `{ exe }` for an executable, or null when
 * the shim is not recognised or its target is missing.
 *
 * @param {string} shimPath
 * @param {{ fs?: { readFileSync: Function, existsSync: Function } }} [options]
 */
export function resolveWindowsShim(shimPath, { fs = nodeFs } = {}) {
  let text;
  try {
    text = String(fs.readFileSync(shimPath, 'utf8'));
  } catch {
    return null;
  }
  const dir = path.win32.dirname(shimPath);
  const targets = [...text.matchAll(/"%~?dp0%?\\([^"%]+)"/gi)]
    .map((m) => m[1])
    .filter((rel) => path.win32.basename(rel).toLowerCase() !== 'node.exe');
  const rel = targets.at(-1);
  if (!rel) return null;
  const target = path.win32.join(dir, rel);
  if (!fs.existsSync(target)) return null;
  const ext = path.win32.extname(target).toLowerCase();
  if (WIN_DIRECT_EXTS.has(ext)) return { exe: target };
  if (WIN_SHIM_EXTS.has(ext)) return null;
  return { script: target };
}

/** The node executable to run a resolved shim's script with, or null. */
async function findNode(shimPath, ctx) {
  const local = path.win32.join(path.win32.dirname(shimPath), 'node.exe');
  if (ctx.fs.existsSync(local)) return { file: local, env: ctx.env };
  const onPath = await lookupOnPath('node', ctx);
  if (onPath && WIN_DIRECT_EXTS.has(path.win32.extname(onPath).toLowerCase())) {
    return { file: onPath, env: ctx.env };
  }
  if (process.versions?.electron) {
    return { file: process.execPath, env: { ...ctx.env, ELECTRON_RUN_AS_NODE: '1' } };
  }
  return null;
}

/**
 * How to run a CLI found at `cliPath` without a shell:
 * `{ file, prefixArgs, env }`, or null when it cannot be run that way.
 * Exported for the CLI provider (LCLI-002), which runs the same binaries.
 */
export async function resolveInvocation(cliPath, options = {}) {
  return invocationFor(cliPath, makeContext(options));
}

async function invocationFor(cliPath, ctx) {
  if (ctx.platform !== 'win32') return { file: cliPath, prefixArgs: [], env: ctx.env };
  const ext = path.win32.extname(cliPath).toLowerCase();
  if (WIN_DIRECT_EXTS.has(ext)) return { file: cliPath, prefixArgs: [], env: ctx.env };
  if (!WIN_SHIM_EXTS.has(ext)) return null;
  const target = resolveWindowsShim(cliPath, { fs: ctx.fs });
  if (!target) return null;
  if (target.exe) return { file: target.exe, prefixArgs: [], env: ctx.env };
  const node = await findNode(cliPath, ctx);
  if (!node) return null;
  return { file: node.file, prefixArgs: [target.script], env: node.env };
}

/** Parses a JSON file; null when absent, unreadable or malformed. */
function readJson(fs, filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(String(fs.readFileSync(filePath, 'utf8')));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Signed-in status from the CLI's own credential file: true when a credential
 * is present, otherwise 'unknown'. Absence is not proof of signed-out (Claude
 * Code on macOS keeps its token in the keychain; every CLI can also use an
 * API key from its own config), so this never reports false.
 */
function detectSignedIn(id, ctx) {
  const { fs, homedir, env, platform } = ctx;
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  if (!homedir) return 'unknown';
  if (id === 'claude') {
    const dir = getEnv(env, 'CLAUDE_CONFIG_DIR') || join(homedir, '.claude');
    const creds = readJson(fs, join(dir, '.credentials.json'));
    return nonEmpty(creds?.claudeAiOauth?.accessToken) ? true : 'unknown';
  }
  if (id === 'codex') {
    const dir = getEnv(env, 'CODEX_HOME') || join(homedir, '.codex');
    const auth = readJson(fs, join(dir, 'auth.json'));
    return nonEmpty(auth?.tokens?.access_token) || nonEmpty(auth?.OPENAI_API_KEY) ? true : 'unknown';
  }
  if (id === 'gemini') {
    const creds = readJson(fs, join(homedir, '.gemini', 'oauth_creds.json'));
    return nonEmpty(creds?.access_token) || nonEmpty(creds?.refresh_token) ? true : 'unknown';
  }
  return 'unknown';
}

function makeContext({
  platform = process.platform,
  env = process.env,
  keyStore = null,
  homedir,
  fs = nodeFs,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
} = {}) {
  const probeEnv = buildProbeEnv({ env, excludeValues: keyStoreValues(keyStore) });
  let home = homedir;
  if (home === undefined) {
    try {
      home = os.homedir();
    } catch {
      home = null;
    }
  }
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
  return { platform, env: probeEnv, homedir: home, fs, timeoutMs: timeout };
}

async function detectWithContext(def, ctx) {
  const result = {
    id: def.id,
    displayName: def.displayName,
    installed: false,
    path: null,
    version: null,
    signedIn: 'unknown',
    installCommand: def.installCommand,
  };
  let cliPath = null;
  try {
    cliPath = await lookupOnPath(def.command, ctx);
  } catch {
    cliPath = null;
  }
  if (!cliPath) return result;
  result.installed = true;
  result.path = cliPath;
  try {
    const invocation = await invocationFor(cliPath, ctx);
    if (invocation) {
      const probe = await runProbe(invocation.file, [...invocation.prefixArgs, '--version'], {
        env: invocation.env,
        timeoutMs: ctx.timeoutMs,
      });
      if (probe.ok) result.version = parseVersion(probe.stdout);
    }
  } catch {
    result.version = null;
  }
  try {
    result.signedIn = detectSignedIn(def.id, ctx);
  } catch {
    result.signedIn = 'unknown';
  }
  return result;
}

/**
 * Detects one CLI by id ('claude' | 'codex' | 'gemini').
 *
 * @param {string} id
 * @param {object} [options]  see detectClis
 */
export async function detectCli(id, options = {}) {
  const def = CLI_DEFINITIONS.find((d) => d.id === id);
  if (!def) throw new TypeError(`Unknown CLI id: ${id}`);
  return detectWithContext(def, makeContext(options));
}

/**
 * Detects every supported CLI. Never throws.
 *
 * @param {object} [options]
 * @param {string} [options.platform]  defaults to process.platform
 * @param {Record<string, string>} [options.env]  base env, defaults to process.env
 * @param {{ getKey: Function }} [options.keyStore]  its values are kept out of probe envs
 * @param {string} [options.homedir]  where credential files are looked for
 * @param {object} [options.fs]  { existsSync, readFileSync }
 * @param {number} [options.timeoutMs]  per-probe timeout
 * @returns {Promise<Array<{id: string, displayName: string, installed: boolean,
 *   path: string|null, version: string|null, signedIn: true|false|'unknown',
 *   installCommand: string}>>}
 */
export async function detectClis(options = {}) {
  const ctx = makeContext(options);
  return Promise.all(CLI_DEFINITIONS.map((def) => detectWithContext(def, ctx)));
}
