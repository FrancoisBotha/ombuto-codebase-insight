// The published npm package (NPX-001, epic 44 §2 and §3.1): package.json is
// publishable (bin, no "private", electron as a runtime dependency, a Node
// range for users, a prepublishOnly renderer build) and `npm pack` ships the
// runtime files found relative to the source at the same paths, and nothing
// from tests/, .ombutocode/, scripts/ or the rest of docs/.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));

// Epic 44 §2: runtime files the app finds relative to its source files.
const RUNTIME_FILES = [
  'package.json',
  'bin/ombuto-codebase-insight.js',
  'bin/launcher.js',
  'src/main/main.js',
  'src/mcp/server.js',
  'dist/renderer/index.html',
  'resources/c4/known-externals.json',
  'resources/models/registry.json',
  'docs/Data Model/Schema.ddl',
  'LICENSE',
  'NOTICE',
  'README.md',
];
const RUNTIME_DIRS = ['resources/icons/', 'resources/grammars/', 'dist/renderer/assets/'];

describe('package.json is publishable (NPX-001)', () => {
  it('declares the bin', () => {
    expect(pkg.bin).toEqual({ 'ombuto-codebase-insight': 'bin/ombuto-codebase-insight.js' });
  });

  it('is not private', () => {
    expect(pkg).not.toHaveProperty('private');
  });

  it('has electron as a runtime dependency with the same version range', () => {
    expect(pkg.dependencies.electron).toBe('^45.3.2');
    expect(pkg.devDependencies ?? {}).not.toHaveProperty('electron');
    expect(lock.packages[''].dependencies.electron).toBe('^45.3.2');
    expect(lock.packages['node_modules/electron'].dev).toBeUndefined();
  });

  it('does not install node-llama-cpp: it is a devDependency at the pinned version (NPX-005)', () => {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
      expect(pkg[field] ?? {}, field).not.toHaveProperty('node-llama-cpp');
    }
    expect(pkg.devDependencies['node-llama-cpp']).toBe('3.22.3');
    expect(lock.packages[''].dependencies ?? {}).not.toHaveProperty('node-llama-cpp');
    expect(lock.packages[''].devDependencies['node-llama-cpp']).toBe('3.22.3');
    expect(lock.packages['node_modules/node-llama-cpp'].dev).toBe(true);
  });

  it('supports Node >=20 for users', () => {
    expect(pkg.engines.node).toBe('>=20');
  });

  it('builds the renderer with vite before publishing, without the assumptions prebuild', () => {
    expect(pkg.scripts.prepublishOnly).toBe('vite build');
  });

  it('whitelists the shipped files', () => {
    expect([...pkg.files].sort()).toEqual(
      ['bin/', 'src/', 'dist/', 'resources/', 'docs/Data Model/Schema.ddl', 'LICENSE', 'NOTICE', 'README.md'].sort(),
    );
  });
});

describe('npm pack contents (NPX-001)', () => {
  let files = [];

  beforeAll(() => {
    // dist/ is build output (gitignored). Build the renderer the way
    // prepublishOnly does when a clean checkout has none yet.
    if (!fs.existsSync(path.join(ROOT, 'dist/renderer/index.html'))) {
      const build = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'], {
        cwd: ROOT, encoding: 'utf8',
      });
      if (build.status !== 0) throw new Error(`vite build failed:\n${build.stderr}`);
    }
    // One command string: npm is npm.cmd on Windows, so it needs a shell.
    const res = spawnSync('npm pack --dry-run --json --ignore-scripts', {
      cwd: ROOT, encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0) throw new Error(`npm pack failed:\n${res.stderr}`);
    const [report] = JSON.parse(res.stdout);
    files = report.files.map((f) => f.path.replace(/\\/g, '/'));
  }, 180_000);

  it('ships every runtime path from epic 44 §2', () => {
    for (const file of RUNTIME_FILES) expect(files, file).toContain(file);
    for (const dir of RUNTIME_DIRS) expect(files.some((f) => f.startsWith(dir)), dir).toBe(true);
  });

  it('ships the vendored grammars and their manifest', () => {
    expect(files).toContain('resources/grammars/grammars.json');
    expect(files.some((f) => f.startsWith('resources/grammars/') && f.endsWith('.wasm'))).toBe(true);
  });

  it('leaves out tests, Ombuto Code data, scripts and the rest of docs', () => {
    const leaked = files.filter((f) =>
      f.startsWith('tests/') ||
      f.startsWith('.ombutocode/') ||
      f.startsWith('scripts/') ||
      f.startsWith('node_modules/') ||
      (f.startsWith('docs/') && f !== 'docs/Data Model/Schema.ddl'));
    expect(leaked).toEqual([]);
  });

  it('ships no node-llama-cpp: the packed package.json does not depend on it (NPX-005)', () => {
    expect(files.filter((f) => f.includes('node-llama-cpp'))).toEqual([]);
    const packed = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); // npm pack ships package.json as is
    expect(files).toContain('package.json');
    expect(packed.dependencies ?? {}).not.toHaveProperty('node-llama-cpp');
    expect(packed.optionalDependencies ?? {}).not.toHaveProperty('node-llama-cpp');
  });
});
