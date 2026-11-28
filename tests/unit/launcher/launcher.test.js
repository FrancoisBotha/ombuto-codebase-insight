// bin/ombuto-codebase-insight.js (NPX-001, epic 44 §3.1): the npx launcher.
// Driven with an injected spawn, Electron path and process, so no Electron
// window starts: it must pass the user's arguments through after the package
// root (the app path), inherit stdio, forward SIGINT/SIGTERM to the child and
// resolve with Electron's exit code.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, PACKAGE_ROOT, resolveElectronPath } from '../../../bin/launcher.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const BIN = path.join(ROOT, 'bin/ombuto-codebase-insight.js');
const ELECTRON = path.join('fake', 'electron.exe');

function fakeSpawn() {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.killed = false;
    child.signals = [];
    child.kill = (signal) => {
      child.signals.push(signal);
      return true;
    };
    calls.push({ command, args, options, child });
    return child;
  };
  return { spawn, calls };
}

function fakeProcess() {
  const proc = new EventEmitter();
  proc.env = { PATH: 'x' };
  return proc;
}

describe('launcher (NPX-001)', () => {
  it('ships an ESM bin with a node shebang that calls the launcher', () => {
    const text = fs.readFileSync(BIN, 'utf8');
    expect(text.startsWith('#!/usr/bin/env node\n') || text.startsWith('#!/usr/bin/env node\r\n')).toBe(true);
    expect(text).toMatch(/import .* from '\.\/launcher\.js'/);
  });

  it('uses the package root as the app path', () => {
    expect(PACKAGE_ROOT).toBe(ROOT);
  });

  it('resolves the Electron binary through the electron package', () => {
    const resolved = resolveElectronPath();
    expect(typeof resolved).toBe('string');
    expect(resolved).toContain(path.join('node_modules', 'electron', 'dist'));
  });

  it('spawns Electron with the package root first, then the user arguments, inheriting stdio', async () => {
    const { spawn, calls } = fakeSpawn();
    const proc = fakeProcess();
    const done = launch({ argv: ['C:\\code\\repo', '--flag'], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc });
    expect(calls).toHaveLength(1);
    const [{ command, args, options, child }] = calls;
    expect(command).toBe(ELECTRON);
    expect(args).toEqual(['/pkg', 'C:\\code\\repo', '--flag']);
    expect(options.stdio).toBe('inherit');
    child.emit('close', 0, null);
    await expect(done).resolves.toBe(0);
  });

  it('defaults the app path to the package root', async () => {
    const { spawn, calls } = fakeSpawn();
    const done = launch({ argv: [], electronPath: ELECTRON, spawn, proc: fakeProcess() });
    expect(calls[0].args).toEqual([ROOT]);
    calls[0].child.emit('close', 0, null);
    await done;
  });

  it("propagates Electron's exit code", async () => {
    const { spawn, calls } = fakeSpawn();
    const done = launch({ argv: [], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc: fakeProcess() });
    calls[0].child.emit('close', 3, null);
    await expect(done).resolves.toBe(3);
  });

  it('exits 1 when Electron is killed by a signal', async () => {
    const { spawn, calls } = fakeSpawn();
    const errors = [];
    const done = launch({
      argv: [], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc: fakeProcess(),
      logError: (msg) => errors.push(msg),
    });
    calls[0].child.emit('close', null, 'SIGKILL');
    await expect(done).resolves.toBe(1);
    expect(errors.join('\n')).toContain('SIGKILL');
  });

  it('forwards SIGINT and SIGTERM to the child and stops forwarding once it has closed', async () => {
    const { spawn, calls } = fakeSpawn();
    const proc = fakeProcess();
    const done = launch({ argv: [], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc });
    const { child } = calls[0];
    proc.emit('SIGINT');
    proc.emit('SIGTERM');
    expect(child.signals).toEqual(['SIGINT', 'SIGTERM']);
    child.emit('close', 130, null);
    await done;
    expect(proc.listenerCount('SIGINT')).toBe(0);
    expect(proc.listenerCount('SIGTERM')).toBe(0);
  });

  it('resolves 1 and reports when Electron cannot be spawned', async () => {
    const { spawn, calls } = fakeSpawn();
    const errors = [];
    const done = launch({
      argv: [], electronPath: ELECTRON, packageRoot: '/pkg', spawn, proc: fakeProcess(),
      logError: (msg) => errors.push(msg),
    });
    calls[0].child.emit('error', new Error('ENOENT'));
    await expect(done).resolves.toBe(1);
    expect(errors.join('\n')).toContain('ENOENT');
  });
});
