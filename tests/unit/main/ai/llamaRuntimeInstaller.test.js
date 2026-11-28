// NPX-005 (epic 44 §3.3): "Install local AI runtime". Runs the user's npm
// (npm.cmd on Windows) to install node-llama-cpp@<pinned> into
// <userData>/runtime with --no-save and --no-audit, streams npm's output
// lines, supports cancel and reports typed errors. Driven with an injected
// spawn: nothing here runs npm.
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import {
  RUNTIME_INSTALL_ERROR,
  createLlamaRuntimeInstaller,
  npmCommand,
} from '../../../../src/main/ai/llamaRuntimeInstaller.js';
import { LLAMA_RUNTIME_VERSION } from '../../../../src/inference/llamaRuntime.js';

const RUNTIME_DIR = path.join('C:', 'Users', 'Some One', 'AppData', 'Roaming', 'ombuto-codebase-insight', 'runtime');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 4242;
  child.kill = vi.fn();
  return child;
}

function setup({ platform = 'linux', ...rest } = {}) {
  const children = [];
  const spawn = vi.fn(() => {
    const child = fakeChild();
    children.push(child);
    return child;
  });
  const killTree = vi.fn();
  const mkdir = vi.fn();
  const installer = createLlamaRuntimeInstaller({ runtimeDir: RUNTIME_DIR, spawn, platform, killTree, mkdir, env: { PATH: '/usr/bin' }, ...rest });
  return { installer, spawn, children, killTree, mkdir };
}

const tick = () => new Promise((r) => setImmediate(r));

describe('npmCommand', () => {
  it('is npm.cmd on Windows and npm elsewhere', () => {
    expect(npmCommand('win32')).toBe('npm.cmd');
    expect(npmCommand('darwin')).toBe('npm');
    expect(npmCommand('linux')).toBe('npm');
  });
});

describe('install: the npm command', () => {
  it('installs the pinned node-llama-cpp into <userData>/runtime with --no-save and --no-audit', async () => {
    const { installer, spawn, children, mkdir } = setup();
    const done = installer.install();
    await tick();
    expect(mkdir).toHaveBeenCalledWith(RUNTIME_DIR);
    expect(spawn).toHaveBeenCalledTimes(1);
    const [cmd, args, opts] = spawn.mock.calls[0];
    expect(cmd).toBe('npm');
    expect(args[0]).toBe('install');
    expect(args).toContain(`node-llama-cpp@${LLAMA_RUNTIME_VERSION}`);
    expect(args).toContain('node-llama-cpp@3.22.3');
    expect(args).toContain('--no-save');
    expect(args).toContain('--no-audit');
    expect(args[args.indexOf('--prefix') + 1]).toBe(RUNTIME_DIR);
    expect(opts.cwd).toBe(RUNTIME_DIR);
    expect(opts.shell).toBeFalsy();
    children[0].emit('close', 0, null);
    expect(await done).toMatchObject({ ok: true });
  });

  it('runs npm.cmd through the shell on Windows, quoting the runtime folder', async () => {
    const { installer, spawn, children } = setup({ platform: 'win32' });
    const done = installer.install();
    await tick();
    const [cmd, args, opts] = spawn.mock.calls[0];
    expect(cmd).toBe('npm.cmd');
    expect(opts.shell).toBe(true);
    expect(args[args.indexOf('--prefix') + 1]).toBe(`"${RUNTIME_DIR}"`);
    expect(args).toContain('--no-save');
    expect(args).toContain('--no-audit');
    children[0].emit('close', 0, null);
    expect((await done).ok).toBe(true);
  });

  it('never spawns anything until install() is called', () => {
    const { spawn } = setup();
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('install: success and progress', () => {
  it("streams npm's output lines to onLine and resolves ok", async () => {
    const { installer, children } = setup();
    const lines = [];
    const done = installer.install({ onLine: (line) => lines.push(line) });
    await tick();
    expect(installer.isRunning()).toBe(true);
    children[0].stderr.emit('data', Buffer.from('npm http fetch GET 200 https://registry.npmjs.org/node-llama-cpp 120ms\nnpm http fet'));
    children[0].stderr.emit('data', Buffer.from('ch GET 200 https://registry.npmjs.org/lifecycle-utils 30ms\r\n'));
    children[0].stdout.emit('data', Buffer.from('\nadded 61 packages in 41s\n'));
    children[0].emit('close', 0, null);
    expect(await done).toEqual({ ok: true });
    expect(lines).toEqual([
      'npm http fetch GET 200 https://registry.npmjs.org/node-llama-cpp 120ms',
      'npm http fetch GET 200 https://registry.npmjs.org/lifecycle-utils 30ms',
      'added 61 packages in 41s',
    ]);
    expect(installer.isRunning()).toBe(false);
  });

  it('refuses a second install while one is running', async () => {
    const { installer, children } = setup();
    const first = installer.install();
    await tick();
    expect(await installer.install()).toMatchObject({ ok: false, code: RUNTIME_INSTALL_ERROR.BUSY });
    children[0].emit('close', 0, null);
    expect((await first).ok).toBe(true);
  });
});

describe('install: typed errors', () => {
  it("reports 'npm_not_found' when npm can't be spawned (ENOENT)", async () => {
    const { installer, children } = setup();
    const done = installer.install();
    await tick();
    children[0].emit('error', Object.assign(new Error('spawn npm ENOENT'), { code: 'ENOENT' }));
    children[0].emit('close', -2, null);
    const res = await done;
    expect(res).toMatchObject({ ok: false, code: RUNTIME_INSTALL_ERROR.NPM_NOT_FOUND });
    expect(res.code).toBe('npm_not_found');
    expect(res.message).toMatch(/npm/);
  });

  it("reports 'npm_not_found' when the Windows shell can't find npm.cmd", async () => {
    const { installer, children } = setup({ platform: 'win32' });
    const done = installer.install();
    await tick();
    children[0].stderr.emit('data', Buffer.from("'npm.cmd' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"));
    children[0].emit('close', 1, null);
    expect((await done).code).toBe('npm_not_found');
  });

  it("reports 'network_failure' when npm can't reach the registry", async () => {
    const { installer, children } = setup();
    const done = installer.install();
    await tick();
    children[0].stderr.emit('data', Buffer.from('npm error code ENOTFOUND\nnpm error network request to https://registry.npmjs.org/node-llama-cpp failed\n'));
    children[0].emit('close', 1, null);
    const res = await done;
    expect(res).toMatchObject({ ok: false, code: RUNTIME_INSTALL_ERROR.NETWORK });
    expect(res.code).toBe('network_failure');
    expect(res.tail).toMatch(/ENOTFOUND/);
  });

  it("reports 'install_failed' with the tail of npm's output", async () => {
    const { installer, children } = setup();
    const done = installer.install();
    await tick();
    const many = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
    children[0].stdout.emit('data', Buffer.from(`${many}\nnpm error code EACCES\nnpm error permission denied\n`));
    children[0].emit('close', 1, null);
    const res = await done;
    expect(res).toMatchObject({ ok: false, code: RUNTIME_INSTALL_ERROR.INSTALL_FAILED });
    expect(res.code).toBe('install_failed');
    expect(res.tail).toMatch(/npm error permission denied$/);
    expect(res.tail).not.toMatch(/^line 1$/m); // only the tail is kept
    expect(res.message).toMatch(/npm/);
  });
});

describe('cancel', () => {
  it('kills the npm process tree and resolves cancelled', async () => {
    const { installer, children, killTree } = setup();
    const done = installer.install();
    await tick();
    expect(installer.cancel()).toBe(true);
    expect(killTree).toHaveBeenCalledWith(children[0]);
    children[0].emit('close', null, 'SIGTERM');
    expect(await done).toMatchObject({ ok: false, code: RUNTIME_INSTALL_ERROR.CANCELLED });
    expect(installer.isRunning()).toBe(false);
  });

  it('is false when nothing is running', () => {
    const { installer, killTree } = setup();
    expect(installer.cancel()).toBe(false);
    expect(killTree).not.toHaveBeenCalled();
  });
});
