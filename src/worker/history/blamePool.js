// Bounded-concurrency `git blame` runner for the Extract blame stage
// (NFR-009). Pipeline stages are synchronous (better-sqlite3 transactions
// can't span awaits; see src/worker/stageRunner.js), but running one blame at
// a time would make blame, the slowest git operation, dominate indexing.
//
// So `runBlamesSync` starts a worker thread (blameWorker.js) that runs up to
// `concurrency` `git blame --porcelain` processes at once through the safe git
// runner (`runGit`: argument array, no shell, timeout). The calling thread
// blocks on a shared counter with Atomics.wait and pulls each finished result
// off a MessagePort with receiveMessageOnPort, hands it to `onResult` (which
// writes it to the database) and waits for the next one. No await anywhere on
// the calling side, so the stage stays synchronous.
import os from 'node:os';
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

/** Upper bound on concurrent git blame processes, however many CPUs there are. */
export const MAX_BLAME_CONCURRENCY = 8;

/** Per-file blame timeout: one huge file must not stall the stage forever. */
export const BLAME_TIMEOUT_MS = 2 * 60 * 1000;

/**
 * Default concurrency for `cpus` logical CPUs: one fewer than the CPU count
 * (leave a core for the app), at least 1, at most MAX_BLAME_CONCURRENCY.
 *
 * @param {number} cpus
 * @returns {number}
 */
export function defaultBlameConcurrency(cpus) {
  const n = Number.isFinite(cpus) ? Math.floor(cpus) : 1;
  return Math.max(1, Math.min(MAX_BLAME_CONCURRENCY, n - 1));
}

const cpuCount = () => (typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length);

/** At most this many git blame processes run at once (N). */
export const BLAME_CONCURRENCY = defaultBlameConcurrency(cpuCount());

/** Builds the `git blame` arguments for one path at the analysed commit. */
export function blameArgs(commitSha, filePath) {
  return ['blame', '--porcelain', commitSha, '--', filePath];
}

/**
 * Runs `fn(item, index)` over `items` with at most `limit` calls in flight.
 * A rejecting call does not stop the others; the first rejection is rethrown
 * once every item has been visited. Returns the peak number in flight.
 *
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<unknown>} fn
 * @returns {Promise<{maxInFlight: number}>}
 */
export async function mapWithConcurrency(items, limit, fn) {
  const width = Math.max(1, Math.min(Math.floor(limit) || 1, items.length || 1));
  let next = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let firstError = null;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await fn(items[i], i);
      } catch (err) {
        firstError ??= err;
      } finally {
        inFlight--;
      }
    }
  };
  await Promise.all(Array.from({ length: width }, lane));
  if (firstError) throw firstError;
  return { maxInFlight };
}

/** Extra time, beyond one blame's timeout, to wait for any result before giving up on the worker. */
const IDLE_GRACE_MS = 30_000;

/**
 * Blames every job's path at `commitSha`, `concurrency` processes at a time,
 * calling `onResult` synchronously on this thread as each one finishes (in
 * completion order) with `{ job, stdout }` or `{ job, error }`. A failing
 * blame is reported to `onResult`, never thrown. Throws only if the worker
 * thread itself breaks or `onResult` throws.
 *
 * @param {Array<{path: string}>} jobs
 * @param {{repoPath: string, commitSha: string, concurrency?: number, timeoutMs?: number,
 *          onResult: (r: {job: {path: string}, stdout?: string, error?: Error}) => void}} opts
 * @returns {{maxInFlight: number}}
 */
export function runBlamesSync(jobs, opts) {
  const { repoPath, commitSha, onResult } = opts;
  const concurrency = Math.max(1, Math.floor(opts.concurrency ?? BLAME_CONCURRENCY));
  const timeoutMs = opts.timeoutMs ?? BLAME_TIMEOUT_MS;
  if (jobs.length === 0) return { maxInFlight: 0 };

  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('./blameWorker.js', import.meta.url), {
    workerData: { port: port2, signal, paths: jobs.map((j) => j.path), repoPath, commitSha, concurrency, timeoutMs },
    transferList: [port2],
  });

  let maxInFlight = 0;
  let finished = false;
  let received = 0;
  try {
    while (!finished) {
      // Read the counter before draining: a message posted after this point
      // bumps it, so the wait below returns at once instead of missing it.
      const seen = Atomics.load(signal, 0);
      let entry;
      while (!finished && (entry = receiveMessageOnPort(port1)) !== undefined) {
        const msg = entry.message;
        if (msg.type === 'result') {
          received++;
          const job = jobs[msg.index];
          if (msg.error !== undefined) {
            const error = new Error(msg.error);
            error.code = msg.code;
            onResult({ job, error });
          } else {
            onResult({ job, stdout: msg.stdout });
          }
        } else if (msg.type === 'done') {
          maxInFlight = msg.maxInFlight;
          finished = true;
        } else if (msg.type === 'fatal') {
          throw new Error(`blame worker failed: ${msg.error}`);
        }
      }
      if (finished) break;
      const r = Atomics.wait(signal, 0, seen, timeoutMs + IDLE_GRACE_MS);
      if (r === 'timed-out' && Atomics.load(signal, 0) === seen) {
        throw new Error(`blame worker stopped responding after ${received} of ${jobs.length} files`);
      }
    }
  } finally {
    port1.close();
    worker.terminate().catch(() => {});
  }
  return { maxInFlight };
}
