// Synchronous bridge to async lookups (DEPHL-004).
//
// Pipeline stages run synchronously inside a better-sqlite3 transaction (see
// src/worker/stageRunner.js), but fetch is async. The bridge runs an async
// export in a worker thread (./syncWorker.js) and blocks the pipeline thread
// with Atomics.wait until the result arrives on a MessagePort, read with
// receiveMessageOnPort. The pipeline worker does nothing else while a run is
// in progress, so blocking it is safe.
//
// It never throws: a failed or timed-out task comes back as
// `{ ok: false, error }`, and createSyncAdvisoryLookup turns that into
// "every package not checked" with the reason (NFR-014).
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

const WORKER_URL = new URL('./syncWorker.js', import.meta.url);
const OSV_CLIENT_URL = new URL('./osvClient.js', import.meta.url).href;
const REGISTRY_CLIENTS_URL = new URL('./registries/index.js', import.meta.url).href;

/**
 * Upper bound on a whole advisory lookup (all batches and advisory details).
 * Each request also has its own timeout (httpClient.js), and an offline
 * machine fails on the first request, so this only caps pathological cases.
 */
export const DEFAULT_LOOKUP_DEADLINE_MS = 5 * 60_000;

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

/**
 * Runs `(await import(moduleUrl))[exportName](args)` in a worker thread and
 * waits for it synchronously. `args` and the result must be structured-cloneable.
 *
 * @param {string} moduleUrl  file: URL of an ES module
 * @param {string} exportName
 * @param {unknown} args
 * @param {{timeoutMs?: number}} [options]
 * @returns {{ok: true, value: any} | {ok: false, error: string}}
 */
export function runInWorkerSync(moduleUrl, exportName, args, { timeoutMs = DEFAULT_LOOKUP_DEADLINE_MS } = {}) {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  let worker;
  try {
    worker = new Worker(WORKER_URL, {
      workerData: { moduleUrl, exportName, args, signal, port: port2 },
      transferList: [port2],
    });
    worker.unref();
    // Errors are reported through the port; this only stops an unhandled
    // 'error' event from reaching the process after the caller has moved on.
    worker.on('error', () => {});
  } catch (err) {
    port1.close();
    return { ok: false, error: `could not start the lookup worker: ${errorMessage(err)}` };
  }

  const deadline = Date.now() + timeoutMs;
  let received;
  for (;;) {
    received = receiveMessageOnPort(port1);
    if (received) break;
    const left = deadline - Date.now();
    if (left <= 0) break;
    Atomics.wait(signal, 0, 0, left);
    if (Atomics.load(signal, 0) === 1) {
      received = receiveMessageOnPort(port1);
      break;
    }
  }

  port1.close();
  worker.terminate().catch(() => {});
  if (!received) return { ok: false, error: `timed out after ${Math.round(timeoutMs / 100) / 10} s` };
  const out = received.message;
  return out && typeof out === 'object' && typeof out.ok === 'boolean' ? out : { ok: false, error: 'malformed worker result' };
}

/**
 * The synchronous advisory lookup the deps_secrets stage uses in the real
 * worker: runs osvClient.lookupAdvisoriesOnline in a worker thread.
 *
 * @param {{moduleUrl?: string, exportName?: string, timeoutMs?: number}} [options]  overrides for tests
 * @returns {(packages: Array<{ecosystem: string, package: string, version: string}>,
 *            opts?: {knownAdvisoryIds?: string[]}) => Awaited<ReturnType<typeof import('./osvClient.js').lookupAdvisories>>}
 */
export function createSyncAdvisoryLookup({
  moduleUrl = OSV_CLIENT_URL,
  exportName = 'lookupAdvisoriesOnline',
  timeoutMs = DEFAULT_LOOKUP_DEADLINE_MS,
} = {}) {
  return (packages, { knownAdvisoryIds = [] } = {}) => {
    const plain = packages.map((p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version }));
    const out = runInWorkerSync(moduleUrl, exportName, { packages: plain, knownAdvisoryIds: [...knownAdvisoryIds] }, { timeoutMs });
    if (out.ok) return out.value;
    return { results: [], advisories: [], failed: plain, errors: [`OSV.dev lookups failed: ${out.error}`] };
  };
}

/**
 * The synchronous registry lookup the deps_secrets stage uses in the real
 * worker (DEPHL-005): runs registries/index.js lookupRegistriesOnline in a
 * worker thread. A failed or timed-out worker leaves every package not
 * checked with the reason.
 *
 * @param {{moduleUrl?: string, exportName?: string, timeoutMs?: number}} [options]  overrides for tests
 * @returns {(packages: Array<{ecosystem: string, package: string, version: string}>) =>
 *            Awaited<ReturnType<typeof import('./registries/index.js').lookupRegistries>>}
 */
export function createSyncRegistryLookup({
  moduleUrl = REGISTRY_CLIENTS_URL,
  exportName = 'lookupRegistriesOnline',
  timeoutMs = DEFAULT_LOOKUP_DEADLINE_MS,
} = {}) {
  return (packages) => {
    const plain = packages.map((p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version }));
    const out = runInWorkerSync(moduleUrl, exportName, { packages: plain }, { timeoutMs });
    if (out.ok) return out.value;
    return { packages: [], versions: [], failed: plain, errors: [`registry lookups failed: ${out.error}`] };
  };
}
