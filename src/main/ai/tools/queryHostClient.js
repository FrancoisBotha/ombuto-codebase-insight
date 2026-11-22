// The parent side of the run_sql query host (TOOLS-003, epic 36 §3.3,
// NFR-069). createQueryHost() forks src/main/ai/tools/queryHost.js on the
// first run() (not before: the host is only started when run_sql is used),
// sends it one request at a time, and gives each request RUN_SQL_TIMEOUT_MS.
// When a request runs over, the child is killed and a new one is started, and
// run() resolves { timeout: true }; the next request goes to the new child.
//
// The child is unref'd, so an idle host never keeps the app (or a test run)
// alive, and it is killed when this process exits. Only src/main/ai/tools/
// imports this module.
import { fork as forkChild } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** run_sql's time limit (NFR-069). */
export const RUN_SQL_TIMEOUT_MS = 5000;

export const QUERY_HOST_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'queryHost.js');

/** Forks the host as plain Node (Electron runs it with ELECTRON_RUN_AS_NODE, as the MCP server does). */
function defaultFork() {
  return forkChild(QUERY_HOST_PATH, [], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', INSIGHT_QUERY_HOST: '1' },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    windowsHide: true,
  });
}

const live = new Set();
let exitHookAdded = false;
function killAllOnExit() {
  if (exitHookAdded) return;
  exitHookAdded = true;
  process.once('exit', () => {
    for (const c of live) {
      try {
        c.kill();
      } catch {
        // already gone
      }
    }
  });
}

/**
 * @param {{fork?: () => import('node:child_process').ChildProcess, timeoutMs?: number}} [options]
 * @returns {{readonly pid: number|null, readonly timeoutMs: number,
 *            run: (request: object) => Promise<object>, close: () => Promise<void>}}
 */
export function createQueryHost({ fork = defaultFork, timeoutMs = RUN_SQL_TIMEOUT_MS } = {}) {
  let child = null;
  let nextId = 1;
  let current = null; // { id, resolve, timer }
  const queue = [];
  let closed = false;

  const settle = (reply) => {
    if (!current) return;
    const { resolve, timer } = current;
    clearTimeout(timer);
    current = null;
    resolve(reply);
    pump();
  };

  function start() {
    const c = fork();
    child = c;
    live.add(c);
    killAllOnExit();
    c.on('message', (msg) => {
      if (c === child && current && msg?.id === current.id) settle(msg);
    });
    c.on('exit', (code, signal) => {
      live.delete(c);
      if (c !== child) return;
      child = null;
      settle({ ok: false, code: 'failed', message: `the query host stopped (${signal ?? `exit ${code}`})` });
    });
    c.on('error', () => {});
    c.unref();
    c.channel?.unref?.();
    return c;
  }

  function kill(c) {
    if (!c) return;
    live.delete(c);
    try {
      c.kill();
    } catch {
      // already gone
    }
  }

  function pump() {
    if (current || queue.length === 0) return;
    const job = queue.shift();
    if (closed) {
      job.resolve({ ok: false, code: 'failed', message: 'the query host is closed' });
      pump();
      return;
    }
    const c = child ?? start();
    const id = nextId++;
    const timer = setTimeout(() => {
      if (!current || current.id !== id) return;
      // Kill the stuck child and start a fresh one for the next request.
      const stuck = child;
      child = null;
      kill(stuck);
      if (!closed) start();
      settle({ timeout: true });
    }, timeoutMs);
    current = { id, resolve: job.resolve, timer };
    try {
      c.send({ ...job.request, id });
    } catch (err) {
      settle({ ok: false, code: 'failed', message: `the query host could not be reached: ${err?.message ?? String(err)}` });
    }
  }

  return {
    get pid() {
      return child?.pid ?? null;
    },
    timeoutMs,
    run(request) {
      return new Promise((resolve) => {
        queue.push({ request, resolve });
        pump();
      });
    },
    async close() {
      closed = true;
      const c = child;
      child = null;
      if (current) settle({ ok: false, code: 'failed', message: 'the query host is closed' });
      if (!c || c.exitCode !== null || c.signalCode !== null) return;
      await new Promise((resolve) => {
        c.once('exit', resolve);
        c.ref(); // keep the event loop alive until the exit is seen
        kill(c);
      });
    },
  };
}

let shared = null;

/** The process-wide host run_sql uses when the caller passes none (created on first use, forked on first run). */
export function defaultQueryHost() {
  if (!shared) shared = createQueryHost();
  return shared;
}

/** Stops the process-wide host (app quit, tests). */
export async function closeDefaultQueryHost() {
  const h = shared;
  shared = null;
  if (h) await h.close();
}
