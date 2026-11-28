// bin/launcher.js runLauncher (NPX-003, epic 44 §3.2): the launcher's
// subcommands, driven with an injected spawn, Electron path and process so no
// real process starts.
//   - `mcp --repo <path> [--user-data <dir>]` runs src/mcp/server.js under
//     Electron with ELECTRON_RUN_AS_NODE=1, passes the flags through, writes
//     nothing to stdout itself and resolves with the server's exit code.
//   - `--help` prints usage and `--version` the package version; both resolve
//     0 without spawning anything.
//   - anything else opens the app, as NPX-001's launch() does.
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLauncher, PACKAGE_ROOT } from '../../../bin/launcher.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ELECTRON = path.join('fake', 'electron.exe');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

function fakeSpawn() {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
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

/** Runs the launcher with everything injected; collects what it prints. */
function run(argv, extra = {}) {
  const { spawn, calls } = fakeSpawn();
  const proc = fakeProcess();
  const out = [];
  const errors = [];
  const done = runLauncher({
    argv,
    electronPath: ELECTRON,
    packageRoot: ROOT,
    spawn,
    proc,
    writeOut: (text) => out.push(text),
    logError: (msg) => errors.push(msg),
    ...extra,
  });
  return { done, calls, proc, out, errors };
}

describe('runLauncher mcp (NPX-003)', () => {
  it('spawns Electron as Node on src/mcp/server.js with the flags passed through', async () => {
    const { done, calls } = run(['mcp', '--repo', 'C:\\code\\repo', '--user-data', 'C:\\ud']);
    expect(calls).toHaveLength(1);
    const [{ command, args, options, child }] = calls;
    expect(command).toBe(ELECTRON);
    expect(args).toEqual([path.join(ROOT, 'src', 'mcp', 'server.js'), '--repo', 'C:\\code\\repo', '--user-data', 'C:\\ud']);
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(options.env.PATH).toBe('x');
    expect(options.stdio).toBe('inherit');
    child.emit('close', 0, null);
    await expect(done).resolves.toBe(0);
  });

  it('passes --repo without --user-data, and inline --flag=value forms, unchanged', async () => {
    const { done, calls } = run(['mcp', '--repo=/r']);
    expect(calls[0].args.slice(1)).toEqual(['--repo=/r']);
    calls[0].child.emit('close', 0, null);
    await done;
  });

  it('runs the server from the installed package, not the app path', async () => {
    const { done, calls } = run(['mcp', '--repo', '/r'], { packageRoot: '/pkg' });
    expect(calls[0].args[0]).toBe(path.join('/pkg', 'src', 'mcp', 'server.js'));
    expect(calls[0].args).not.toContain('/pkg');
    calls[0].child.emit('close', 0, null);
    await done;
  });

  it("exits with the server's code and writes nothing to stdout", async () => {
    const { done, calls, out } = run(['mcp', '--repo', '/r']);
    calls[0].child.emit('close', 2, null);
    await expect(done).resolves.toBe(2);
    expect(out).toEqual([]);
  });

  it('reports a spawn failure on stderr only, and resolves 1', async () => {
    const { done, calls, out, errors } = run(['mcp', '--repo', '/r']);
    calls[0].child.emit('error', new Error('ENOENT'));
    await expect(done).resolves.toBe(1);
    expect(out).toEqual([]);
    expect(errors.join('\n')).toContain('ENOENT');
  });

  it('forwards SIGINT to the server', async () => {
    const { done, calls, proc } = run(['mcp', '--repo', '/r']);
    proc.emit('SIGINT');
    expect(calls[0].child.signals).toEqual(['SIGINT']);
    calls[0].child.emit('close', 130, null);
    await done;
    expect(proc.listenerCount('SIGINT')).toBe(0);
  });

  it('does not set ELECTRON_RUN_AS_NODE in the launcher process itself', async () => {
    const { done, calls, proc } = run(['mcp', '--repo', '/r']);
    expect(proc.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    calls[0].child.emit('close', 0, null);
    await done;
  });
});

describe('runLauncher --help and --version (NPX-003)', () => {
  for (const flag of ['--help', '-h']) {
    it(`${flag} prints usage covering open a path, mcp and --version, exits 0 and starts nothing`, async () => {
      const { done, calls, out } = run([flag]);
      await expect(done).resolves.toBe(0);
      expect(calls).toHaveLength(0);
      const text = out.join('');
      expect(text).toMatch(/Usage/i);
      expect(text).toContain('ombuto-codebase-insight [path]');
      expect(text).toContain('mcp --repo <path> [--user-data <dir>]');
      expect(text).toContain('--version');
    });
  }

  for (const flag of ['--version', '-v']) {
    it(`${flag} prints the package version, exits 0 and starts nothing`, async () => {
      const { done, calls, out } = run([flag]);
      await expect(done).resolves.toBe(0);
      expect(calls).toHaveLength(0);
      expect(out.join('').trim()).toBe(VERSION);
    });
  }

  it('does not resolve the Electron binary for --help or --version', async () => {
    for (const flag of ['--help', '--version']) {
      const { spawn, calls } = fakeSpawn();
      const code = await runLauncher({
        argv: [flag],
        spawn,
        proc: fakeProcess(),
        resolveElectron: () => {
          throw new Error('Electron must not be resolved');
        },
        writeOut: () => {},
      });
      expect(code).toBe(0);
      expect(calls).toHaveLength(0);
    }
  });

  it('defaults to the package root for the version', async () => {
    const out = [];
    const code = await runLauncher({ argv: ['--version'], spawn: () => { throw new Error('no spawn'); }, writeOut: (t) => out.push(t) });
    expect(code).toBe(0);
    expect(PACKAGE_ROOT).toBe(ROOT);
    expect(out.join('').trim()).toBe(VERSION);
  });
});

describe('runLauncher opening the app (NPX-003)', () => {
  it('passes anything else to Electron with the package root as the app path, without ELECTRON_RUN_AS_NODE', async () => {
    const { done, calls } = run(['C:\\code\\repo']);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual([ROOT, 'C:\\code\\repo']);
    expect(calls[0].options.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    calls[0].child.emit('close', 0, null);
    await expect(done).resolves.toBe(0);
  });

  it('opens the app with no arguments', async () => {
    const { done, calls } = run([]);
    expect(calls[0].args).toEqual([ROOT]);
    calls[0].child.emit('close', 0, null);
    await done;
  });
});

describe('README MCP section (NPX-003)', () => {
  it('uses the launcher command, not a raw Electron invocation', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    expect(readme).toContain('npx ombuto-codebase-insight mcp --repo /path/to/repo');
    expect(readme).not.toContain('npx electron src/mcp/server.js');
  });
});

describe('bin entry (NPX-003)', () => {
  it('calls runLauncher', () => {
    const text = fs.readFileSync(path.join(ROOT, 'bin', 'ombuto-codebase-insight.js'), 'utf8');
    expect(text).toContain('runLauncher');
  });
});
