// CMAP-002 (epic 26 §3, FR-163, NFR-052): the code map CLI run. Output is
// streamed and parsed line by line in main; Claude Code's stream-json gives
// the files read and the last tool actions; the run has a timeout and can be
// cancelled, and both kill the process tree within 5 s (checked with a real
// stub CLI process that starts a child of its own).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as realSpawn } from 'node:child_process';
import { createStreamProgress, startCodemapRun } from '../../../../../src/main/ai/codemap/codemapRun.js';
import { buildCodemapTemplate } from '../../../../../src/main/ai/codemap/codemapTemplate.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';

const ROOT = path.resolve(os.tmpdir(), 'codemap-run-repo');
const line = (obj) => `${JSON.stringify(obj)}\n`;
const toolUse = (name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t-${name}`, name, input }] } });
const RESULT_TEXT = '<<<CODEMAP_JSON\n{}\nCODEMAP_JSON>>>\n<<<CODEMAP_HTML\n<html></html>\nCODEMAP_HTML>>>';

const STREAM = [
  line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: ['Read', 'Grep', 'Glob'] }),
  toolUse('Glob', { pattern: '**/*.js' }),
  toolUse('Read', { file_path: path.join(ROOT, 'src', 'main', 'ai', 'askGraph.js') }),
  line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't-Read', content: 'x'.repeat(5000) }] } }),
  toolUse('Grep', { pattern: 'createServer', path: 'src' }),
  toolUse('Read', { file_path: 'src/main/main.js' }),
  toolUse('Read', { file_path: path.join(ROOT, 'src', 'main', 'ai', 'askGraph.js') }),
  line({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done reading.' }] } }),
  line({ type: 'result', subtype: 'success', is_error: false, result: RESULT_TEXT }),
].join('');

describe('stream-json progress (AC5)', () => {
  it('counts distinct files read, keeps the last tool actions and the model, and returns the result text', () => {
    const p = createStreamProgress({ repoRoot: ROOT });
    for (const l of STREAM.split('\n')) p.onLine(l);
    const s = p.snapshot();
    expect(s.filesRead).toBe(2);
    expect(s.toolCalls).toBe(5);
    expect(s.model).toBe('claude-opus-5-5');
    expect(s.recentActions).toEqual(['Glob **/*.js', 'Read src/main/ai/askGraph.js', 'Grep createServer in src', 'Read src/main/main.js', 'Read src/main/ai/askGraph.js']);
    expect(p.resultText()).toBe(RESULT_TEXT);
  });

  it('keeps only the last five actions and ignores lines that are not JSON', () => {
    const p = createStreamProgress({ repoRoot: ROOT });
    p.onLine('not json');
    p.onLine('');
    for (let i = 0; i < 8; i += 1) p.onLine(toolUse('Read', { file_path: `f${i}.js` }).trim());
    expect(p.snapshot().recentActions).toEqual(['Read f3.js', 'Read f4.js', 'Read f5.js', 'Read f6.js', 'Read f7.js']);
    expect(p.snapshot().filesRead).toBe(8);
    expect(p.resultText()).toBeNull();
  });
});

function fakeRun({ template = buildCodemapTemplate('cli:claude'), behave, timeoutMs = 60_000, onProgress, tickMs } = {}) {
  const stub = stubSpawn(behave);
  const run = startCodemapRun({
    template,
    prompt: 'the prompt',
    repoRoot: ROOT,
    timeoutMs,
    spawn: stub.spawn,
    findCli: installedAt('/usr/local/bin/claude'),
    platform: 'linux',
    processKill: () => {},
    env: { PATH: '/usr/bin' },
    onProgress,
    tickMs,
  });
  return { run, ...stub };
}

describe('the run (AC3, AC4, AC5)', () => {
  it('runs the template from the repo root with the prompt on stdin and streams progress', async () => {
    const progress = [];
    const { run, cliCalls, children } = fakeRun({
      onProgress: (s) => progress.push(s),
      behave: (child) => {
        // split mid-line: parsing must not depend on chunk boundaries
        const mid = Math.floor(STREAM.length / 2);
        child.stdout.emit('data', Buffer.from(STREAM.slice(0, mid)));
        child.stdout.emit('data', Buffer.from(STREAM.slice(mid)));
        child.finish('', 0);
      },
    });
    const done = await run.done;
    expect(done.status).toBe('ok');
    expect(done.text).toBe(RESULT_TEXT);
    expect(done.progress.filesRead).toBe(2);
    expect(done.progress.model).toBe('claude-opus-5-5');
    expect(typeof done.durationMs).toBe('number');
    const call = cliCalls()[0];
    expect(call.options.cwd).toBe(ROOT);
    expect(call.options.shell).toBe(false);
    expect(call.args).toContain('stream-json');
    expect(children[0].stdinText).toBe('the prompt');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.at(-1).filesRead).toBe(2);
    expect(progress.every((p) => typeof p.elapsedMs === 'number')).toBe(true);
  });

  it('fails on a non-zero exit, a CLI error result or no result', async () => {
    const exit = await fakeRun({ behave: (c) => c.finish('', 2, 'boom') }).run.done;
    expect(exit).toMatchObject({ status: 'failed', code: 'cli_exit_code' });
    expect(exit.error).toMatch(/code 2/);
    const err = await fakeRun({ behave: (c) => c.finish(line({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'Too many turns' }), 0) }).run
      .done;
    expect(err).toMatchObject({ status: 'failed', code: 'cli_reported_error' });
    const none = await fakeRun({ behave: (c) => c.finish(toolUse('Read', { file_path: 'a.js' }), 0) }).run.done;
    expect(none).toMatchObject({ status: 'failed', code: 'cli_bad_output' });
  });

  it('runs Gemini CLI with the read-only settings file and reads its JSON answer', async () => {
    let settings = null;
    const { run, cliCalls } = fakeRun({
      template: buildCodemapTemplate('cli:gemini'),
      behave: (child, call) => {
        settings = JSON.parse(fs.readFileSync(call.options.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, 'utf8'));
        child.finish(JSON.stringify({ response: RESULT_TEXT }), 0);
      },
    });
    const done = await run.done;
    expect(done).toMatchObject({ status: 'ok', text: RESULT_TEXT });
    expect(done.progress.filesRead).toBe(0);
    expect(settings.tools.core).toContain('read_file');
    expect(settings.tools.core).not.toContain('write_file');
    expect(cliCalls()[0].options.cwd).toBe(ROOT);
    expect(path.dirname(cliCalls()[0].options.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH).startsWith(ROOT)).toBe(false);
  });

  it('fails when the CLI is not installed, and never spawns', async () => {
    const stub = stubSpawn();
    const run = startCodemapRun({
      template: buildCodemapTemplate('cli:claude'),
      prompt: 'p',
      repoRoot: ROOT,
      timeoutMs: 1000,
      spawn: stub.spawn,
      findCli: async () => ({ installed: false, path: null }),
      platform: 'linux',
    });
    expect(await run.done).toMatchObject({ status: 'failed', code: 'cli_not_installed' });
    expect(stub.calls).toEqual([]);
  });
});

// --- NFR-052: a real stub CLI and its child are killed within 5 s ---------------

const STUB_CLI = `
const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', model: 'stub', grandchild: child.pid }) + '\\n');
process.stdin.resume();
setInterval(() => {}, 1000);
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(cond, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return cond();
}

describe('NFR-052: cancel and timeout kill the process tree within 5 s', () => {
  const dirs = [];
  const pids = [];
  afterEach(async () => {
    for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid);
    // The killed CLI's cwd is the temp dir; Windows releases it a moment after the kill.
    for (const d of dirs.splice(0)) {
      for (let i = 0; i < 50; i += 1) {
        try {
          fs.rmSync(d, { recursive: true, force: true });
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    }
  });

  function realRun({ timeoutMs = 60_000 } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codemap-stub-cli-'));
    dirs.push(dir);
    const script = path.join(dir, 'stub-cli.cjs');
    fs.writeFileSync(script, STUB_CLI);
    let grandchild = null;
    let started;
    const ready = new Promise((r) => (started = r));
    const run = startCodemapRun({
      template: buildCodemapTemplate('cli:claude'),
      prompt: 'p',
      repoRoot: dir,
      timeoutMs,
      spawn: realSpawn,
      findCli: async () => ({ installed: true, path: process.execPath }),
      resolveInvocation: async () => ({ file: process.execPath, prefixArgs: [script], env: {} }),
      env: process.env,
      onLine: (obj) => {
        if (obj?.grandchild) {
          grandchild = obj.grandchild;
          pids.push(grandchild);
          started();
        }
      },
    });
    return { run, ready, grandchild: () => grandchild };
  }

  it('cancel stops the CLI and its child within 5 s', async () => {
    const { run, ready, grandchild } = realRun();
    await ready;
    expect(alive(grandchild())).toBe(true);
    const t0 = Date.now();
    run.cancel();
    const done = await run.done;
    expect(done.status).toBe('cancelled');
    expect(await waitFor(() => !alive(grandchild()), 5000 - (Date.now() - t0))).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 15_000);

  it('the timeout stops the CLI and its child within 5 s of firing', async () => {
    const { run, ready, grandchild } = realRun({ timeoutMs: 1500 });
    await ready;
    const done = await run.done;
    const t0 = Date.now();
    expect(done.status).toBe('timeout');
    expect(done.code).toBe('cli_timeout');
    expect(await waitFor(() => !alive(grandchild()), 5000)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 20_000);
});
