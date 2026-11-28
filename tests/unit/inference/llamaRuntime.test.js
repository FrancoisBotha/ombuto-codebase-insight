// NPX-005 (epic 44 §3.3): the local AI runtime resolver. node-llama-cpp comes
// from the app's own node_modules (a source build: 'bundled'), from
// <userData>/runtime/node_modules at the pinned version (an npx install after
// "Install local AI runtime": 'installed'), or not at all ('missing'). The
// inference host's module loader imports from the resolved path and throws a
// typed 'runtime_missing' error when there is nothing to import.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  LLAMA_RUNTIME_PACKAGE,
  LLAMA_RUNTIME_VERSION,
  RUNTIME_DIR_ARG,
  RUNTIME_STATUS,
  createLlamaModuleLoader,
  resolveLlamaRuntime,
  runtimeDirFor,
  runtimeDirFromArgv,
} from '../../../src/inference/llamaRuntime.js';
import { INFERENCE_ERROR } from '../../../src/shared/inferenceProtocol.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-runtime-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Writes a fake node-llama-cpp package (package.json and its ESM entry) under `<base>/node_modules`. */
function fakePackage(base, version, { entry = true } = {}) {
  const dir = path.join(base, 'node_modules', LLAMA_RUNTIME_PACKAGE);
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: LLAMA_RUNTIME_PACKAGE,
      version,
      type: 'module',
      exports: { '.': { import: './dist/index.js', types: './dist/index.d.ts', default: './dist/index.js' } },
    }),
  );
  if (entry) fs.writeFileSync(path.join(dir, 'dist', 'index.js'), `export const fakeVersion = ${JSON.stringify(version)};\n`);
  return dir;
}

describe('the pinned runtime version', () => {
  it('is node-llama-cpp 3.22.3, the devDependency version', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(LLAMA_RUNTIME_PACKAGE).toBe('node-llama-cpp');
    expect(LLAMA_RUNTIME_VERSION).toBe('3.22.3');
    expect(pkg.devDependencies[LLAMA_RUNTIME_PACKAGE]).toBe(LLAMA_RUNTIME_VERSION);
  });

  it('lives in <userData>/runtime', () => {
    expect(runtimeDirFor(path.join('C:', 'u', 'insight'))).toBe(path.join('C:', 'u', 'insight', 'runtime'));
  });
});

describe('resolveLlamaRuntime', () => {
  it("is 'bundled' when the app's own node_modules has node-llama-cpp", () => {
    const appRoot = path.join(tmp, 'app');
    const dir = fakePackage(appRoot, '3.22.3');
    const r = resolveLlamaRuntime({ appRoot, runtimeDir: path.join(tmp, 'runtime') });
    expect(r).toMatchObject({ status: RUNTIME_STATUS.BUNDLED, version: '3.22.3', path: dir });
    expect(r.entry).toBe(path.join(dir, 'dist', 'index.js'));
  });

  it("prefers the bundled copy over an installed one", () => {
    const appRoot = path.join(tmp, 'app');
    fakePackage(appRoot, '3.22.3');
    fakePackage(path.join(tmp, 'runtime'), '3.22.3');
    expect(resolveLlamaRuntime({ appRoot, runtimeDir: path.join(tmp, 'runtime') }).status).toBe('bundled');
  });

  it("is 'installed' when <userData>/runtime/node_modules has the pinned version", () => {
    const runtimeDir = path.join(tmp, 'runtime');
    const dir = fakePackage(runtimeDir, LLAMA_RUNTIME_VERSION);
    const r = resolveLlamaRuntime({ appRoot: path.join(tmp, 'app'), runtimeDir });
    expect(r).toMatchObject({ status: RUNTIME_STATUS.INSTALLED, version: LLAMA_RUNTIME_VERSION, path: dir });
    expect(r.entry).toBe(path.join(dir, 'dist', 'index.js'));
  });

  it("is 'missing' when the runtime folder has another version", () => {
    const runtimeDir = path.join(tmp, 'runtime');
    fakePackage(runtimeDir, '3.21.0');
    expect(resolveLlamaRuntime({ appRoot: path.join(tmp, 'app'), runtimeDir })).toMatchObject({
      status: RUNTIME_STATUS.MISSING,
      version: null,
      path: null,
    });
  });

  it("is 'missing' when the installed package has no entry file (an interrupted install)", () => {
    const runtimeDir = path.join(tmp, 'runtime');
    fakePackage(runtimeDir, LLAMA_RUNTIME_VERSION, { entry: false });
    expect(resolveLlamaRuntime({ appRoot: path.join(tmp, 'app'), runtimeDir }).status).toBe('missing');
  });

  it("is 'missing' when neither place has it, or there is no runtime folder", () => {
    expect(resolveLlamaRuntime({ appRoot: path.join(tmp, 'app'), runtimeDir: path.join(tmp, 'runtime') })).toEqual({
      status: 'missing',
      version: null,
      path: null,
      entry: null,
    });
    expect(resolveLlamaRuntime({ appRoot: path.join(tmp, 'app'), runtimeDir: null }).status).toBe('missing');
  });

  it("is 'bundled' for this source checkout (node-llama-cpp is a devDependency)", () => {
    expect(resolveLlamaRuntime({ appRoot: ROOT, runtimeDir: null })).toMatchObject({ status: 'bundled', version: '3.22.3' });
  });
});

describe('createLlamaModuleLoader', () => {
  it('imports the module from the resolved path', async () => {
    const runtimeDir = path.join(tmp, 'runtime');
    const dir = fakePackage(runtimeDir, LLAMA_RUNTIME_VERSION);
    const mod = await createLlamaModuleLoader({ appRoot: path.join(tmp, 'app'), runtimeDir })();
    expect(mod.fakeVersion).toBe(LLAMA_RUNTIME_VERSION);
    const urls = [];
    await createLlamaModuleLoader({
      appRoot: path.join(tmp, 'app'),
      runtimeDir,
      importModule: async (url) => {
        urls.push(url);
        return { ok: true };
      },
    })();
    expect(urls).toEqual([pathToFileURL(path.join(dir, 'dist', 'index.js')).href]);
  });

  it("throws a typed 'runtime_missing' error when the runtime is missing, re-resolving on every call", async () => {
    const runtimeDir = path.join(tmp, 'runtime');
    const load = createLlamaModuleLoader({ appRoot: path.join(tmp, 'app'), runtimeDir });
    const err = await load().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe(INFERENCE_ERROR.RUNTIME_MISSING);
    expect(err.code).toBe('runtime_missing');
    fakePackage(runtimeDir, LLAMA_RUNTIME_VERSION); // the user installed it meanwhile
    expect((await load()).fakeVersion).toBe(LLAMA_RUNTIME_VERSION);
  });
});

describe('runtimeDirFromArgv', () => {
  it('reads the runtime folder main passes to the host', () => {
    expect(runtimeDirFromArgv(['electron', 'host.js', RUNTIME_DIR_ARG, 'C:\\u\\runtime'])).toBe('C:\\u\\runtime');
    expect(runtimeDirFromArgv(['node', 'host.js'])).toBeNull();
    expect(runtimeDirFromArgv(['node', 'host.js', RUNTIME_DIR_ARG])).toBeNull();
  });
});
