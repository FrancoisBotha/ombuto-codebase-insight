// One code map CLI run (epic 26 §3, FR-163, NFR-052).
//
// - The CLI runs from the repo root with the code map template
//   (./codemapTemplate.js), through spawn(file, args, { shell: false }); an
//   npm .cmd shim on Windows is resolved to its target, as for the CLI
//   provider. The prompt goes on stdin (or as the template's {prompt}
//   argument). The env is the app's env without our key-store values.
// - Gemini CLI gets the read-only system settings file, written to a temp
//   directory outside the repo and removed after the run.
// - Output is streamed and parsed line by line as it arrives, never buffered
//   whole for Claude Code: stream-json tool_use events give the files read
//   and the last tool actions, the init event gives the model, and the final
//   result event carries the reply. Tool results (the file contents the CLI
//   read) are skipped without parsing. Gemini CLI answers one JSON object at
//   the end; its progress is elapsed time only.
// - Progress is reported every tickMs and on every tool action.
// - The run has a timeout; cancel and timeout kill the process tree (taskkill
//   /T /F on Windows, the process group on POSIX) and settle the run at once.
import { spawn as nodeSpawn } from 'node:child_process';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { ProviderError } from '../providers/provider.js';
import { buildCliEnv, parseCliOutput, CLI_ERROR_CODES } from '../providers/cli/cliProvider.js';
import { detectCli, resolveInvocation as defaultResolveInvocation } from '../providers/cli/cliDetect.js';
import { cliIdOf, renderTemplate, templateWantsJson } from '../providers/cli/cliTemplates.js';

const C = CLI_ERROR_CODES;

/** Stdout (Gemini) or a single stream line (Claude Code) beyond this fails the run. */
export const MAX_CODEMAP_OUTPUT_BYTES = 32 * 1024 * 1024;

/** How many recent tool actions progress keeps. */
export const RECENT_ACTIONS = 5;

const TEMP_PREFIX = 'codebase-insight-codemap-';
const GEMINI_SETTINGS_FILE = 'codebase-insight-gemini-settings.json';
const STDERR_TAIL = 500;
const ACTION_MAX = 200;

const clip = (s, n = ACTION_MAX) => (s.length > n ? `${s.slice(0, n)}…` : s);

function getEnv(env, name) {
  if (!env) return undefined;
  if (env[name] !== undefined) return env[name];
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) if (key.toUpperCase() === upper) return env[key];
  return undefined;
}

/**
 * The stream-json progress parser.
 *
 * @param {{repoRoot?: string, maxActions?: number}} [options]
 */
export function createStreamProgress({ repoRoot = '', maxActions = RECENT_ACTIONS } = {}) {
  const filesRead = new Set();
  const actions = [];
  let toolCalls = 0;
  let model = null;
  let result = null;

  const rel = (p) => {
    const text = String(p ?? '');
    if (text === '') return '';
    if (repoRoot && path.isAbsolute(text)) {
      const r = path.relative(repoRoot, text);
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) return r.replace(/\\/g, '/');
    }
    return text.replace(/\\/g, '/');
  };

  function describe(name, input = {}) {
    const where = input.path ? ` in ${rel(input.path)}` : '';
    if (name === 'Read') return `Read ${rel(input.file_path ?? input.path)}`;
    if (name === 'Grep') return `Grep ${input.pattern ?? ''}${where}`;
    if (name === 'Glob') return `Glob ${input.pattern ?? ''}${where}`;
    const first = Object.values(input).find((v) => typeof v === 'string');
    return first ? `${name} ${first}` : String(name);
  }

  function onTool(block) {
    toolCalls += 1;
    const name = String(block.name ?? 'tool');
    const input = block.input && typeof block.input === 'object' ? block.input : {};
    if (name === 'Read') {
      const file = rel(input.file_path ?? input.path);
      if (file) filesRead.add(file);
    }
    actions.push(clip(describe(name, input)));
    if (actions.length > maxActions) actions.splice(0, actions.length - maxActions);
  }

  return {
    /** Parses one output line; returns the JSON object (or null) and records what it says. */
    onLine(line) {
      const text = String(line ?? '').trim();
      // Tool results carry the file contents read: never parsed.
      if (!text.startsWith('{') || text.startsWith('{"type":"user"')) return null;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch {
        return null;
      }
      if (!obj || typeof obj !== 'object') return null;
      if (obj.type === 'system' && typeof obj.model === 'string' && obj.model !== '') model = obj.model;
      if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
        for (const block of obj.message.content) if (block?.type === 'tool_use') onTool(block);
      }
      if (obj.type === 'result') result = obj;
      return obj;
    },
    snapshot: () => ({ filesRead: filesRead.size, toolCalls, recentActions: [...actions], model }),
    /** The final result event, or null. */
    resultEvent: () => result,
    /** The reply text of a successful result event, or null. */
    resultText: () => (result && result.is_error !== true && typeof result.result === 'string' ? result.result : null),
  };
}

/**
 * Starts one code map run. Never throws: `done` resolves with
 * { status: 'ok', text } or { status: 'failed' | 'cancelled' | 'timeout', code, error },
 * each with durationMs and the last progress snapshot.
 *
 * @param {object} o
 * @param {{provider: string, args: string[], streamJson: boolean, geminiSettings: object|null}} o.template
 * @param {string} o.prompt
 * @param {string} o.repoRoot  the working directory
 * @param {number} o.timeoutMs
 * @param {(snapshot: object) => void} [o.onProgress]
 * @param {(obj: object) => void} [o.onLine]  every parsed stream-json object (tests)
 * @param {number} [o.tickMs]  elapsed-time progress interval
 * @returns {{done: Promise<object>, cancel: () => boolean, progress: () => object}}
 */
export function startCodemapRun({
  template,
  prompt,
  repoRoot,
  timeoutMs,
  spawn = nodeSpawn,
  findCli,
  resolveInvocation = defaultResolveInvocation,
  platform = process.platform,
  env = process.env,
  keyStore = null,
  tmpRoot = os.tmpdir(),
  processKill = (pid, signal) => process.kill(pid, signal),
  fs = nodeFs,
  maxOutputBytes = MAX_CODEMAP_OUTPUT_BYTES,
  onProgress = () => {},
  onLine = null,
  tickMs = 1000,
  clock = () => Date.now(),
} = {}) {
  const provider = template?.provider;
  const cliId = cliIdOf(provider);
  const locate = findCli ?? ((which) => detectCli(which, { platform, env, keyStore }));
  const started = clock();
  const parser = createStreamProgress({ repoRoot });
  const fail = (message, code, extra = {}) => new ProviderError(message, { code, provider, ...extra });

  let settled = false;
  let child = null;
  let timer = null;
  let ticker = null;
  let tempDir = null;
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));

  const snapshot = () => ({ elapsedMs: Math.max(0, clock() - started), ...parser.snapshot() });
  const report = () => {
    try {
      onProgress(snapshot());
    } catch {
      // a closed window must not break the run
    }
  };

  function cleanup() {
    clearTimeout(timer);
    clearInterval(ticker);
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        // a killed process on Windows may hold it briefly; the OS temp cleaner gets it
      }
      tempDir = null;
    }
  }

  function finish(outcome) {
    if (settled) return;
    settled = true;
    cleanup();
    resolveDone({ ...outcome, durationMs: Math.max(0, clock() - started), progress: snapshot() });
  }

  const failed = (err) =>
    finish({
      status: 'failed',
      code: err?.code ?? C.BAD_OUTPUT,
      error: err?.message ?? String(err),
      ...(err?.exitCode !== undefined ? { exitCode: err.exitCode } : {}),
      ...(err?.stderrTail ? { stderrTail: err.stderrTail } : {}),
    });

  function killTree() {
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

  function stop(status, err) {
    if (settled) return false;
    killTree();
    finish({ status, code: err.code, error: err.message });
    return true;
  }

  async function run() {
    let found = null;
    try {
      found = await locate(cliId);
    } catch {
      found = null;
    }
    if (settled) return;
    if (!found?.installed || typeof found.path !== 'string' || found.path === '') {
      failed(fail(`The ${cliId} CLI is not installed or not on PATH.`, C.NOT_INSTALLED));
      return;
    }
    const cliEnv = buildCliEnv({ env, keyStore });
    let invocation = null;
    try {
      invocation = await resolveInvocation(found.path, { platform, env: cliEnv });
    } catch {
      invocation = null;
    }
    if (settled) return;
    if (!invocation?.file) {
      failed(fail(`The ${cliId} CLI was found but cannot be run without a shell.`, C.NOT_RUNNABLE));
      return;
    }

    const runEnv = { ...cliEnv };
    if (invocation.env?.ELECTRON_RUN_AS_NODE === '1') runEnv.ELECTRON_RUN_AS_NODE = '1';
    if (template.geminiSettings) {
      try {
        tempDir = fs.mkdtempSync(path.join(tmpRoot, TEMP_PREFIX));
        const settingsPath = path.join(tempDir, GEMINI_SETTINGS_FILE);
        fs.writeFileSync(settingsPath, JSON.stringify(template.geminiSettings, null, 2));
        runEnv.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settingsPath;
      } catch (err) {
        failed(fail('Could not write the CLI settings file for the run.', C.SPAWN_FAILED, { cause: err }));
        return;
      }
    }

    const { args, stdin } = renderTemplate(template.args, prompt);
    try {
      child = spawn(invocation.file, [...(invocation.prefixArgs ?? []), ...args], {
        cwd: repoRoot,
        env: runEnv,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(platform === 'win32' ? {} : { detached: true }),
      });
    } catch (err) {
      failed(fail('The CLI could not be started.', C.SPAWN_FAILED, { cause: err }));
      return;
    }
    if (!child) {
      failed(fail('The CLI could not be started.', C.SPAWN_FAILED));
      return;
    }

    const decoder = new StringDecoder('utf8');
    let pending = '';
    const whole = [];
    let bytes = 0;
    let stderrTail = '';

    const handleLine = (l) => {
      const obj = parser.onLine(l);
      if (obj && onLine) {
        try {
          onLine(obj);
        } catch {
          // test hook
        }
      }
      if (obj?.type === 'assistant') report();
    };

    child.on('error', (err) => {
      if (!settled) failed(fail('The CLI could not be started.', C.SPAWN_FAILED, { cause: err }));
    });
    child.stdout?.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      if (!template.streamJson) {
        bytes += buf.length;
        if (bytes > maxOutputBytes) return stop('failed', fail('The CLI output was too large.', C.OUTPUT_TOO_LARGE));
        whole.push(buf);
        return;
      }
      pending += decoder.write(buf);
      let at = pending.indexOf('\n');
      while (at >= 0) {
        handleLine(pending.slice(0, at));
        pending = pending.slice(at + 1);
        at = pending.indexOf('\n');
      }
      if (pending.length > maxOutputBytes) stop('failed', fail('A line of CLI output was too large.', C.OUTPUT_TOO_LARGE));
    });
    child.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL);
    });
    child.on('close', (code, sig) => {
      if (settled) return;
      if (template.streamJson) {
        pending += decoder.end();
        if (pending.trim() !== '') handleLine(pending);
        pending = '';
      }
      const result = template.streamJson ? parser.resultEvent() : null;
      const read = () =>
        template.streamJson
          ? result
            ? parseCliOutput(JSON.stringify(result), { json: true, provider })
            : (() => {
                throw fail('The CLI output had no result (expected stream-json with a result event).', C.BAD_OUTPUT);
              })()
          : parseCliOutput(Buffer.concat(whole).toString('utf8'), { json: templateWantsJson(template.args), provider });
      if (code !== 0) {
        try {
          read();
        } catch (err) {
          if (err?.code === C.CLI_ERROR) {
            err.exitCode = code;
            failed(err);
            return;
          }
        }
        failed(fail(`The CLI exited with code ${code ?? sig ?? 'unknown'}.`, C.EXIT_CODE, { exitCode: code, stderrTail }));
        return;
      }
      try {
        finish({ status: 'ok', text: read() });
      } catch (err) {
        failed(err);
      }
    });

    timer = setTimeout(
      () => stop('timeout', fail(`The code map run did not finish within ${Math.round(timeoutMs / 60_000)} min, so it was stopped.`, C.TIMEOUT)),
      timeoutMs,
    );
    ticker = setInterval(report, tickMs);
    ticker.unref?.();

    try {
      child.stdin?.on?.('error', () => {});
      if (stdin !== null && stdin !== undefined) child.stdin?.write(stdin);
      child.stdin?.end();
    } catch {
      // reported through 'close' / 'error'
    }
    report();
  }

  run().catch((err) => failed(err));

  return {
    done,
    /** Stops the run (kills the process tree); false when it already ended. */
    cancel: () => stop('cancelled', fail('The code map run was cancelled.', C.CANCELLED)),
    progress: snapshot,
  };
}
