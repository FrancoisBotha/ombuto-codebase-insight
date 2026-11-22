// The local CLI provider runner (epic 13 LCLI-002, FR-083, NFR-022): runs
// Claude Code, Codex or Gemini CLI from its command template and implements
// the provider interface (../provider.js).
//
// Rules this module keeps:
// - The CLI is started with child_process.spawn(file, args, { shell: false }).
//   The args are the template's argument array (./cliTemplates.js), so
//   nothing is interpreted by a shell. On Windows an npm `.cmd` shim is
//   resolved to its target (cliDetect.resolveInvocation) rather than run
//   through cmd.exe.
// - The only input is the guarded prompt: the messages as one text, on stdin
//   or as the template's single {prompt} argument. No repository path is
//   passed, and the working directory is a fresh temp directory outside the
//   repo, removed after the run.
// - The env is the app's env minus every variable that holds a value from
//   Codebase Insight's key store, so the CLI never inherits our API keys.
// - Every run has a timeout. On timeout or cancel the process is killed — the
//   whole process tree on Windows (taskkill /T /F), the process group on
//   POSIX — and the run fails with a ProviderError (cli_timeout,
//   cli_cancelled).
// - Output is parsed defensively: JSON when the template asks for it, else
//   plain text. Anything unexpected is a ProviderError, never a crash.
//
// Bypass mode (epic 13 LCLI-003, FR-084): while the cliBypassGuard setting is
// on (getConfig().bypass), the run uses the CLI's separate bypass template,
// which may enable read-only tools only (validateBypassTemplate refuses any
// write, edit or shell/exec tool), and its working directory is the repo root
// so the CLI can read the files. The temp directory is still made, outside the
// repo, for Gemini CLI's settings file. describe().bypass reports the state
// for the "Guard bypassed" badge. With bypass off, nothing above changes.
//
// describe().remote is true: the CLI sends the prompt to its own provider.
// So a CLI provider may only be used through the guarded send path
// (../../guard/guardedSend.js), the one module that constructs it; the Ask
// graph refuses an unguarded remote provider.
import { spawn as nodeSpawn } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGenerationStream, ProviderError, PROVIDER_BADGES } from '../provider.js';
import { CLI_TOOLS_REASON, toolSupport } from '../tools.js';
import { KEY_PROVIDERS } from '../../../settings/apiKeyStore.js';
import { CLI_DEFINITIONS, detectCli, resolveInvocation as defaultResolveInvocation } from './cliDetect.js';
import {
  DEFAULT_CLI_TEMPLATES,
  DEFAULT_CLI_BYPASS_TEMPLATES,
  DEFAULT_CLI_TIMEOUT_MS,
  GEMINI_NO_TOOLS_SETTINGS,
  GEMINI_READ_ONLY_SETTINGS,
  cliIdOf,
  isCliProviderId,
  renderTemplate,
  templateWantsJson,
  validateCliTemplate,
  validateBypassTemplate,
} from './cliTemplates.js';

/** ProviderError codes raised by the CLI runner. */
export const CLI_ERROR_CODES = Object.freeze({
  NOT_INSTALLED: 'cli_not_installed',
  NOT_RUNNABLE: 'cli_not_runnable',
  BAD_TEMPLATE: 'cli_bad_template',
  CWD_IN_REPO: 'cli_cwd_in_repo',
  SPAWN_FAILED: 'cli_spawn_failed',
  TIMEOUT: 'cli_timeout',
  CANCELLED: 'cli_cancelled',
  EXIT_CODE: 'cli_exit_code',
  OUTPUT_TOO_LARGE: 'cli_output_too_large',
  EMPTY_OUTPUT: 'cli_empty_output',
  BAD_OUTPUT: 'cli_bad_output',
  CLI_ERROR: 'cli_reported_error',
  BYPASS_NO_REPO: 'cli_bypass_no_repo',
  BYPASS_CHANGED: 'cli_bypass_changed',
});

/** Stdout beyond this is refused and the process killed. */
export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

const TEMP_PREFIX = 'codebase-insight-cli-';
const GEMINI_SETTINGS_FILE = 'codebase-insight-gemini-settings.json';
const STDERR_TAIL = 500;

const C = CLI_ERROR_CODES;

/** Case-insensitive env read (Windows env names are case-insensitive). */
function getEnv(env, name) {
  if (!env) return undefined;
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) if (key.toUpperCase() === upper) return env[key];
  return undefined;
}

/** Plaintext key-store values; a locked or broken store has none to exclude. */
function keyStoreValues(keyStore) {
  if (!keyStore || typeof keyStore.getKey !== 'function') return [];
  const values = [];
  for (const provider of KEY_PROVIDERS) {
    try {
      const value = keyStore.getKey(provider);
      if (typeof value === 'string' && value.trim() !== '') values.push(value);
    } catch {
      // nothing to exclude
    }
  }
  return values;
}

/**
 * The env a CLI run gets: a copy of `env` without any variable whose value
 * contains a key-store value, and without ELECTRON_RUN_AS_NODE.
 *
 * @param {{env?: Record<string, string|undefined>, keyStore?: {getKey: Function}}} [options]
 * @returns {Record<string, string>}
 */
export function buildCliEnv({ env = process.env, keyStore = null } = {}) {
  const secrets = keyStoreValues(keyStore);
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string') continue;
    if (name.toUpperCase() === 'ELECTRON_RUN_AS_NODE') continue;
    if (secrets.some((s) => value.includes(s))) continue;
    out[name] = value;
  }
  return out;
}

/**
 * The guarded messages as the single prompt text the CLI receives: system
 * instructions first, then the conversation.
 *
 * @param {Array<{role: string, content: string}>} messages
 */
export function messagesToPrompt(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const text = (m) => (typeof m?.content === 'string' ? m.content : String(m?.content ?? ''));
  const system = list.filter((m) => m?.role === 'system').map(text);
  const rest = list.filter((m) => m?.role !== 'system').map((m) => (m?.role === 'assistant' ? `Assistant:\n${text(m)}` : text(m)));
  return [...system, ...rest].filter((t) => t !== '').join('\n\n');
}

const stripAnsi = (s) =>
  s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

const nonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const clip = (s, n = 300) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The error a CLI's JSON object reports, or null. */
function errorOf(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.is_error === true) return nonEmptyString(obj.result) ? obj.result : 'the CLI reported an error';
  if (typeof obj.subtype === 'string' && obj.subtype.startsWith('error')) return obj.subtype;
  if (obj.type === 'error') return nonEmptyString(obj.message) ? obj.message : 'the CLI reported an error';
  if (obj.error) {
    if (nonEmptyString(obj.error)) return obj.error;
    if (nonEmptyString(obj.error?.message)) return obj.error.message;
    return 'the CLI reported an error';
  }
  return null;
}

/** The answer text in a CLI's JSON object, or null. */
function textOf(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const key of ['result', 'response', 'text', 'output', 'content']) {
    if (nonEmptyString(obj[key])) return obj[key];
  }
  if (nonEmptyString(obj.message)) return obj.message;
  if (nonEmptyString(obj.message?.content)) return obj.message.content;
  if (obj.item && typeof obj.item === 'object' && nonEmptyString(obj.item.text)) return obj.item.text;
  return null;
}

/**
 * The answer in a CLI's stdout. With `json`, the output must be a JSON object
 * (or array, or JSON lines) carrying the answer; the last object that has an
 * answer or an error decides. Without, it is the trimmed text without
 * terminal colour codes. Throws a ProviderError for empty, unparseable or
 * error output.
 *
 * @param {string} stdout
 * @param {{json?: boolean, provider?: string}} [options]
 * @returns {string}
 */
export function parseCliOutput(stdout, { json = false, provider } = {}) {
  const fail = (message, code, extra = {}) => new ProviderError(message, { code, provider, ...extra });
  const text = stripAnsi(String(stdout ?? '')).trim();
  if (text === '') throw fail('The CLI returned no answer.', C.EMPTY_OUTPUT);
  if (!json) return text;

  let candidates = null;
  try {
    const parsed = JSON.parse(text);
    candidates = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    candidates = [];
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (!l.startsWith('{') && !l.startsWith('[')) continue;
      try {
        const parsed = JSON.parse(l);
        candidates.push(...(Array.isArray(parsed) ? parsed : [parsed]));
      } catch {
        // not a JSON line
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const obj = candidates[i];
    const error = errorOf(obj);
    if (error) throw fail(`The CLI reported an error: ${clip(String(error))}`, C.CLI_ERROR);
    const answer = textOf(obj);
    if (answer !== null) return answer.trim();
  }
  throw fail('The CLI output could not be read (expected JSON with an answer).', C.BAD_OUTPUT);
}

/** True when `child` lies inside (or is) `parent`. */
function isInside(parent, child, platform) {
  const p = platform === 'win32' ? path.win32 : path;
  let rel = p.relative(p.resolve(parent), p.resolve(child));
  if (platform === 'win32') rel = p.relative(p.resolve(parent).toLowerCase(), p.resolve(child).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

/**
 * @param {object} options
 * @param {'cli:claude'|'cli:codex'|'cli:gemini'} options.id
 * @param {() => {args?: string[], timeoutMs?: number, bypass?: boolean, bypassArgs?: string[]}} options.getConfig
 *        read on every run (settings.getCliConfig)
 * @param {{getKey: Function}} [options.keyStore]  its values are kept out of the CLI's env
 * @param {typeof nodeSpawn} [options.spawn]
 * @param {(cliId: string) => Promise<{installed: boolean, path: string|null}>} [options.findCli]  defaults to cliDetect.detectCli
 * @param {typeof defaultResolveInvocation} [options.resolveInvocation]
 * @param {string} [options.platform]
 * @param {Record<string, string|undefined>} [options.env]  base env, defaults to process.env
 * @param {string} [options.tmpRoot]  where the run's temp directory is made, defaults to os.tmpdir()
 * @param {string} [options.repoPath]  when given, a run whose temp directory would be inside it is refused;
 *        in bypass mode it is the run's working directory (required)
 * @param {(pid: number, signal: string) => void} [options.processKill]  POSIX group kill, defaults to process.kill
 * @param {number} [options.maxOutputBytes]
 * @param {typeof nodeFs} [options.fs]
 */
export function createCliProvider({
  id,
  getConfig,
  keyStore = null,
  spawn = nodeSpawn,
  findCli,
  resolveInvocation = defaultResolveInvocation,
  platform = process.platform,
  env = process.env,
  tmpRoot = os.tmpdir(),
  repoPath,
  processKill = (pid, signal) => process.kill(pid, signal),
  maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES,
  fs = nodeFs,
} = {}) {
  if (!isCliProviderId(id)) throw new TypeError(`Unknown CLI provider: ${id}`);
  if (typeof getConfig !== 'function') throw new TypeError('createCliProvider needs getConfig()');
  const cliId = cliIdOf(id);
  const def = CLI_DEFINITIONS.find((d) => d.id === cliId);
  const model = def?.displayName ?? cliId;
  const locate = findCli ?? ((which) => detectCli(which, { platform, env, keyStore }));
  const fail = (message, code, extra = {}) => new ProviderError(message, { code, provider: id, ...extra });

  /** The cliBypassGuard state; false when the config can't be read. */
  function bypassOn() {
    try {
      return getConfig()?.bypass === true;
    } catch {
      return false;
    }
  }

  /** Kills the CLI: the whole tree on Windows, the process group on POSIX. */
  function killTree(child) {
    if (!child) return;
    const pid = child.pid;
    const killChild = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
    };
    if (platform === 'win32') {
      if (!Number.isInteger(pid)) return killChild();
      const systemRoot = getEnv(env, 'SystemRoot') || getEnv(env, 'windir');
      const taskkill = systemRoot ? path.win32.join(systemRoot, 'System32', 'taskkill.exe') : 'taskkill.exe';
      try {
        const k = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
        k?.on?.('error', killChild);
        k?.on?.('exit', (code) => {
          if (code !== 0) killChild();
        });
      } catch {
        killChild();
      }
      return;
    }
    if (Number.isInteger(pid)) {
      try {
        processKill(-pid, 'SIGKILL');
      } catch {
        // no such group
      }
    }
    killChild();
  }

  /** Runs one process; resolves { code, signal, stdout, stderrTail } or rejects with a ProviderError. */
  function runProcess({ file, args, cwd, runEnv, stdin, timeoutMs, signal }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let child = null;
      let timer = null;
      const chunks = [];
      let bytes = 0;
      let stderrTail = '';
      const onAbort = () => stop(fail('The CLI run was stopped.', C.CANCELLED));
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        if (err) reject(err);
        else resolve(value);
      };
      const stop = (err) => {
        if (settled) return;
        killTree(child);
        finish(err);
      };

      try {
        child = spawn(file, args, {
          cwd,
          env: runEnv,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          // POSIX: its own process group, so a kill reaches its children too.
          ...(platform === 'win32' ? {} : { detached: true }),
        });
      } catch (err) {
        finish(fail('The CLI could not be started.', C.SPAWN_FAILED, { cause: err }));
        return;
      }
      if (!child) {
        finish(fail('The CLI could not be started.', C.SPAWN_FAILED));
        return;
      }

      child.on('error', (err) => {
        if (settled) return;
        finish(fail('The CLI could not be started.', C.SPAWN_FAILED, { cause: err }));
      });
      child.stdout?.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        bytes += buf.length;
        if (bytes > maxOutputBytes) {
          stop(fail('The CLI output was too large.', C.OUTPUT_TOO_LARGE, { maxOutputBytes }));
          return;
        }
        chunks.push(buf);
      });
      child.stderr?.on('data', (chunk) => {
        stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL);
      });
      child.on('close', (code, sig) => {
        finish(null, { code, signal: sig, stdout: Buffer.concat(chunks).toString('utf8'), stderrTail });
      });

      timer = setTimeout(
        () => stop(fail(`The CLI did not answer within ${Math.round(timeoutMs / 1000)} s, so it was stopped.`, C.TIMEOUT, { timeoutMs })),
        timeoutMs,
      );
      signal?.addEventListener?.('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }

      try {
        child.stdin?.on?.('error', () => {}); // the CLI may exit before reading stdin
        if (stdin !== null && stdin !== undefined) child.stdin?.write(stdin);
        child.stdin?.end();
      } catch {
        // reported through 'close' / 'error'
      }
    });
  }

  return {
    describe: () => ({ provider: id, model, badge: PROVIDER_BADGES[id], remote: true, bypass: bypassOn() }),

    /** The CLIs don't take tool definitions (TOOLS-006); their users connect the Insight MCP server instead. */
    async supportsTools() {
      return toolSupport(false, CLI_TOOLS_REASON);
    },

    /**
     * @param {object} [opts]
     * @param {boolean} [opts.expectBypass]  the bypass state the caller logged; a run whose setting differs is refused
     */
    generate({ messages, signal, expectBypass } = {}) {
      return createGenerationStream(async (push) => {
        const cancelled = () => fail('The CLI run was stopped.', C.CANCELLED);
        if (signal?.aborted) throw cancelled();

        const config = getConfig() ?? {};
        const bypass = config.bypass === true;
        if (typeof expectBypass === 'boolean' && expectBypass !== bypass) {
          throw fail('The "Let the CLI read the repo directly" setting changed while starting. Ask again.', C.BYPASS_CHANGED);
        }
        let template;
        try {
          template = bypass
            ? validateBypassTemplate(id, config.bypassArgs ?? DEFAULT_CLI_BYPASS_TEMPLATES[id])
            : validateCliTemplate(config.args ?? DEFAULT_CLI_TEMPLATES[id]);
        } catch (err) {
          throw fail(`The ${model} ${bypass ? 'bypass ' : ''}command template is invalid: ${err.message}`, C.BAD_TEMPLATE);
        }
        let repoCwd = null;
        if (bypass) {
          repoCwd = typeof repoPath === 'string' && repoPath !== '' ? path.resolve(repoPath) : null;
          let isDir = false;
          try {
            isDir = repoCwd !== null && fs.statSync(repoCwd).isDirectory();
          } catch {
            isDir = false;
          }
          if (!isDir) throw fail('"Let the CLI read the repo directly" is on, but no open repository folder was found.', C.BYPASS_NO_REPO);
        }
        const timeoutMs = Number.isFinite(config.timeoutMs) && config.timeoutMs > 0 ? config.timeoutMs : DEFAULT_CLI_TIMEOUT_MS;
        const { args, stdin } = renderTemplate(template, messagesToPrompt(messages));

        let found = null;
        try {
          found = await locate(cliId);
        } catch {
          found = null;
        }
        if (!found?.installed || typeof found.path !== 'string' || found.path === '') {
          throw fail(`${model} is not installed or not on PATH.`, C.NOT_INSTALLED);
        }
        const cliEnv = buildCliEnv({ env, keyStore });
        let invocation = null;
        try {
          invocation = await resolveInvocation(found.path, { platform, env: cliEnv });
        } catch {
          invocation = null;
        }
        if (!invocation?.file) throw fail(`${model} was found but cannot be run without a shell.`, C.NOT_RUNNABLE);
        if (signal?.aborted) throw cancelled();

        if (repoPath && isInside(repoPath, tmpRoot, platform)) {
          throw fail('The CLI must run outside the repository, but the temp directory is inside it.', C.CWD_IN_REPO);
        }
        let cwd; // the temp directory, always outside the repo
        try {
          cwd = fs.mkdtempSync(path.join(tmpRoot, TEMP_PREFIX));
        } catch (err) {
          throw fail('Could not create a temporary directory for the CLI run.', C.SPAWN_FAILED, { cause: err });
        }
        try {
          if (repoPath && isInside(repoPath, cwd, platform)) {
            throw fail('The CLI must run outside the repository, but the temp directory is inside it.', C.CWD_IN_REPO);
          }
          const runEnv = { ...cliEnv };
          if (invocation.env?.ELECTRON_RUN_AS_NODE === '1') runEnv.ELECTRON_RUN_AS_NODE = '1';
          if (id === 'cli:gemini') {
            const settingsPath = path.join(cwd, GEMINI_SETTINGS_FILE);
            fs.writeFileSync(settingsPath, JSON.stringify(bypass ? GEMINI_READ_ONLY_SETTINGS : GEMINI_NO_TOOLS_SETTINGS, null, 2));
            runEnv.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsPath;
          }

          const run = await runProcess({
            file: invocation.file,
            args: [...(invocation.prefixArgs ?? []), ...args],
            cwd: repoCwd ?? cwd,
            runEnv,
            stdin,
            timeoutMs,
            signal,
          });
          const json = templateWantsJson(template);
          if (run.code !== 0) {
            // A CLI that explains its failure in JSON gets that explanation surfaced.
            try {
              parseCliOutput(run.stdout, { json, provider: id });
            } catch (err) {
              if (err?.code === C.CLI_ERROR) {
                err.exitCode = run.code;
                throw err;
              }
            }
            throw fail(`${model} exited with code ${run.code ?? run.signal ?? 'unknown'}.`, C.EXIT_CODE, {
              exitCode: run.code,
              exitSignal: run.signal ?? null,
              stderrTail: run.stderrTail,
            });
          }
          const text = parseCliOutput(run.stdout, { json, provider: id });
          push(text);
          return { provider: id, model, text, cancelled: false, tokenCount: 1 };
        } finally {
          try {
            fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
          } catch {
            // a killed process on Windows may hold it briefly; the OS temp cleaner gets it
          }
        }
      });
    },
  };
}
