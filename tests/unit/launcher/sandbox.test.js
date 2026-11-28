// bin/launcher.js (NPX-004, epic 44 §3.2): the Linux sandbox fallback.
// Electron installed from npm on Linux often aborts at startup because its
// chrome-sandbox helper is not owned by root with mode 4755. On Linux only,
// the launcher retries once with --no-sandbox when the first launch fails with
// that error on stderr, and says why on one stderr line. Driven with injected
// spawn and platform values, so no Electron starts.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { launch, runLauncher } from '../../../bin/launcher.js';

const ELECTRON = path.join('/opt', 'pkg', 'node_modules', 'electron', 'dist', 'electron');
const CHROME_SANDBOX = path.join(path.dirname(ELECTRON), 'chrome-sandbox');

const SUID_ERROR =
  '[1234:FATAL:setuid_sandbox_host.cc(158)] The SUID sandbox helper binary was found, but is not ' +
  "configured correctly. Rather than run without sandboxing I'm aborting now. You need to make sure " +
  `that ${CHROME_SANDBOX} is owned by root and has mode 4755.\n`;

function fakeSpawn() {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.kill = () => true;
    const piped = Array.isArray(options.stdio) && options.stdio[2] === 'pipe';
    if (piped) child.stderr = new EventEmitter();
    calls.push({ command, args, options, child });
    return child;
  };
  return { spawn, calls };
}

function fakeProcess(platform) {
  const proc = new EventEmitter();
  proc.env = { PATH: 'x' };
  proc.platform = platform;
  proc.stderrWrites = [];
  proc.stderr = { write: (chunk) => proc.stderrWrites.push(String(chunk)) };
  return proc;
}

/** Ends a fake child: writes `stderr` (when piped), then closes it. */
function finishChild(child, { stderr = '', code = 0, signal = null } = {}) {
  if (stderr && child.stderr) child.stderr.emit('data', Buffer.from(stderr));
  child.emit('close', code, signal);
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function start({ platform, argv = ['/code/repo'] }) {
  const { spawn, calls } = fakeSpawn();
  const proc = fakeProcess(platform);
  const errors = [];
  const done = launch({
    argv, electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc, platform,
    logError: (msg) => errors.push(msg),
  });
  return { done, calls, proc, errors };
}

describe('Linux sandbox fallback (NPX-004)', () => {
  it('on Linux, retries once with --no-sandbox after the SUID sandbox error and explains on one stderr line', async () => {
    const { done, calls, errors } = start({ platform: 'linux' });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).not.toContain('--no-sandbox');
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: null, signal: 'SIGTRAP' });
    await tick();

    expect(calls).toHaveLength(2);
    expect(calls[1].command).toBe(ELECTRON);
    expect(calls[1].args).toContain('--no-sandbox');
    expect(calls[1].args.filter((a) => a !== '--no-sandbox')).toEqual(['/pkg', '/code/repo']);

    expect(errors).toHaveLength(1);
    expect(errors[0]).not.toContain('\n');
    expect(errors[0]).toContain('--no-sandbox');
    expect(errors[0]).toContain('chown root');
    expect(errors[0]).toContain('chmod 4755');
    expect(errors[0]).toContain(CHROME_SANDBOX);

    finishChild(calls[1].child, { code: 0 });
    await expect(done).resolves.toBe(0);
  });

  it('also retries when the sandbox failure ends with a non-zero exit code', async () => {
    const { done, calls } = start({ platform: 'linux' });
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toContain('--no-sandbox');
    finishChild(calls[1].child, { code: 4 });
    await expect(done).resolves.toBe(4);
  });

  it('passes the first launch stderr through to the user', async () => {
    const { done, calls, proc } = start({ platform: 'linux' });
    finishChild(calls[0].child, { stderr: 'some warning\n', code: 0 });
    await expect(done).resolves.toBe(0);
    expect(proc.stderrWrites.join('')).toBe('some warning\n');
  });

  it('retries only once', async () => {
    const { done, calls } = start({ platform: 'linux' });
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
    await tick();
    finishChild(calls[1].child, { stderr: SUID_ERROR, code: 1 });
    await expect(done).resolves.toBe(1);
    expect(calls).toHaveLength(2);
  });

  it('does not retry on Linux for any other failure', async () => {
    const { done, calls, errors } = start({ platform: 'linux' });
    finishChild(calls[0].child, { stderr: 'Error: Cannot find module x\n', code: 1 });
    await expect(done).resolves.toBe(1);
    expect(calls).toHaveLength(1);
    expect(errors.join('\n')).not.toContain('--no-sandbox');
  });

  it('does not retry on Linux when Electron exits cleanly', async () => {
    const { done, calls } = start({ platform: 'linux' });
    finishChild(calls[0].child, { code: 0 });
    await expect(done).resolves.toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('does not retry on Linux when Electron cannot be spawned', async () => {
    const { done, calls } = start({ platform: 'linux' });
    calls[0].child.emit('error', new Error('ENOENT'));
    await expect(done).resolves.toBe(1);
    expect(calls).toHaveLength(1);
  });

  for (const platform of ['win32', 'darwin']) {
    it(`never adds --no-sandbox or retries on ${platform}`, async () => {
      const { done, calls, errors } = start({ platform });
      expect(calls[0].options.stdio).toBe('inherit');
      expect(calls[0].args).not.toContain('--no-sandbox');
      finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
      await expect(done).resolves.toBe(1);
      expect(calls).toHaveLength(1);
      expect(errors.join('\n')).not.toContain('--no-sandbox');
    });
  }

  it('takes the platform from the process when none is injected', async () => {
    const { spawn, calls } = fakeSpawn();
    const proc = fakeProcess('linux');
    const done = launch({ argv: [], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc, logError: () => {} });
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
    await tick();
    expect(calls).toHaveLength(2);
    finishChild(calls[1].child, { code: 0 });
    await done;
  });

  it('does not apply to mcp, even on Linux', async () => {
    const { spawn, calls } = fakeSpawn();
    const proc = fakeProcess('linux');
    const errors = [];
    const done = runLauncher({
      argv: ['mcp', '--repo', '/code/repo'], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc,
      platform: 'linux', writeOut: () => {}, logError: (msg) => errors.push(msg),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(calls[0].options.stdio).toBe('inherit');
    expect(calls[0].args).not.toContain('--no-sandbox');
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
    await expect(done).resolves.toBe(1);
    expect(calls).toHaveLength(1);
    expect(errors.join('\n')).not.toContain('--no-sandbox');
  });

  it('runLauncher passes the injected platform to the app launch', async () => {
    const { spawn, calls } = fakeSpawn();
    const done = runLauncher({
      argv: ['/code/repo'], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc: fakeProcess('win32'),
      platform: 'linux', writeOut: () => {}, logError: () => {},
    });
    finishChild(calls[0].child, { stderr: SUID_ERROR, code: 1 });
    await tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toContain('--no-sandbox');
    finishChild(calls[1].child, { code: 0 });
    await expect(done).resolves.toBe(0);
  });
});
