// The local AI runtime resolver (epic 44 §3.3, NPX-005). node-llama-cpp is a
// devDependency: source builds have it in the app's own node_modules, while
// the published npm package does not install it (its GPU prebuilts are about
// 650 MB on Windows x64). An npx user installs it on demand into
// <userData>/runtime (src/main/ai/llamaRuntimeInstaller.js).
//
// resolveLlamaRuntime() reports where the module is:
//   'bundled'    the app's own node_modules has it (any version: it is the one
//                the app was built and tested with)
//   'installed'  <userData>/runtime/node_modules has the pinned version
//   'missing'    neither (a wrong version or an interrupted install counts as
//                missing, so the install action is offered again)
//
// createLlamaModuleLoader() is the inference host's loadLlamaModule: it
// resolves on every call (so an install takes effect without a host restart)
// and imports the module's ESM entry by file URL, or throws a typed
// 'runtime_missing' error.
//
// Pure Node: no Electron imports, so the host utilityProcess, main and tests
// share it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { INFERENCE_ERROR } from '../shared/inferenceProtocol.js';

export const LLAMA_RUNTIME_PACKAGE = 'node-llama-cpp';
/** The pinned version: package.json's devDependency and what the installer installs. */
export const LLAMA_RUNTIME_VERSION = '3.22.3';

export const RUNTIME_STATUS = Object.freeze({
  BUNDLED: 'bundled',
  INSTALLED: 'installed',
  MISSING: 'missing',
});

/** The argument main passes to the inference host, followed by the runtime folder. */
export const RUNTIME_DIR_ARG = '--insight-runtime-dir';

/** The message of a runtime_missing error. */
export const RUNTIME_MISSING_MESSAGE = 'The local AI runtime (node-llama-cpp) is not installed. Install it in Settings to use the built-in model.';

/** The app root: the folder holding package.json and node_modules (two levels above src/inference). */
export const DEFAULT_APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const MISSING = Object.freeze({ status: RUNTIME_STATUS.MISSING, version: null, path: null, entry: null });

/** <userData>/runtime: the npm prefix the runtime is installed into. */
export function runtimeDirFor(userDataPath) {
  return path.join(userDataPath, 'runtime');
}

/** The runtime folder main passed on the host's command line, or null. */
export function runtimeDirFromArgv(argv = process.argv) {
  if (!Array.isArray(argv)) return null;
  const i = argv.indexOf(RUNTIME_DIR_ARG);
  const value = i >= 0 ? argv[i + 1] : undefined;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The "." ESM entry named by a package.json's exports (or module / main), relative to the package. */
function entryOf(pkg) {
  let target = pkg.exports;
  if (target && typeof target === 'object' && !Array.isArray(target) && '.' in target) target = target['.'];
  if (target && typeof target === 'object' && !Array.isArray(target)) target = target.import ?? target.node ?? target.default;
  if (typeof target === 'string') return target;
  return pkg.module ?? pkg.main ?? 'index.js';
}

/** The package at `<base>/node_modules/node-llama-cpp`, or null when it isn't there or has no entry file. */
function readPackage(base) {
  if (typeof base !== 'string' || base === '') return null;
  const dir = path.join(base, 'node_modules', LLAMA_RUNTIME_PACKAGE);
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!pkg || typeof pkg !== 'object' || pkg.name !== LLAMA_RUNTIME_PACKAGE || typeof pkg.version !== 'string') return null;
  const entry = path.resolve(dir, entryOf(pkg));
  if (!fs.existsSync(entry)) return null;
  return { version: pkg.version, path: dir, entry };
}

/**
 * Where node-llama-cpp is.
 * @param {{appRoot?: string, runtimeDir?: string|null, version?: string}} [opts]
 * @returns {{status: 'bundled'|'installed'|'missing', version: string|null, path: string|null, entry: string|null}}
 */
export function resolveLlamaRuntime({ appRoot = DEFAULT_APP_ROOT, runtimeDir = null, version = LLAMA_RUNTIME_VERSION } = {}) {
  const bundled = readPackage(appRoot);
  if (bundled) return { status: RUNTIME_STATUS.BUNDLED, ...bundled };
  const installed = readPackage(runtimeDir);
  if (installed && installed.version === version) return { status: RUNTIME_STATUS.INSTALLED, ...installed };
  return { ...MISSING };
}

/** A typed runtime_missing error (code INFERENCE_ERROR.RUNTIME_MISSING). */
export function runtimeMissingError() {
  return Object.assign(new Error(RUNTIME_MISSING_MESSAGE), { code: INFERENCE_ERROR.RUNTIME_MISSING });
}

/**
 * The inference host's loadLlamaModule: resolves the runtime on every call and
 * imports it from the resolved path, or rejects with a runtime_missing error.
 * @param {object} [opts]
 * @param {string} [opts.appRoot]
 * @param {string|null} [opts.runtimeDir]  <userData>/runtime
 * @param {() => ReturnType<typeof resolveLlamaRuntime>} [opts.resolve]
 * @param {(url: string) => Promise<object>} [opts.importModule]
 */
export function createLlamaModuleLoader({
  appRoot = DEFAULT_APP_ROOT,
  runtimeDir = null,
  resolve = () => resolveLlamaRuntime({ appRoot, runtimeDir }),
  importModule = (url) => import(url),
} = {}) {
  return async function loadLlamaModule() {
    const runtime = resolve();
    if (!runtime || runtime.status === RUNTIME_STATUS.MISSING || typeof runtime.entry !== 'string') throw runtimeMissingError();
    return importModule(pathToFileURL(runtime.entry).href);
  };
}
