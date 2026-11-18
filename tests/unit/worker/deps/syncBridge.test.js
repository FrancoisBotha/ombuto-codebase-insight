// DEPHL-004: pipeline stages are synchronous (better-sqlite3 transactions
// cannot span awaits), so the worker runs the async OSV client in a worker
// thread and blocks on it. These tests drive the bridge with fixture modules;
// nothing touches the network.
import { describe, it, expect } from 'vitest';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { runInWorkerSync, createSyncAdvisoryLookup } from '../../../../src/worker/deps/lookups/syncBridge.js';

const TASKS = pathToFileURL(path.resolve(__dirname, '../../../fixtures/lookups/asyncTasks.js')).href;

describe('sync bridge to an async task in a worker thread', () => {
  it('returns the resolved value synchronously', () => {
    const out = runInWorkerSync(TASKS, 'echo', { a: [1, 2] }, { timeoutMs: 10_000 });
    expect(out).toEqual({ ok: true, value: { echoed: { a: [1, 2] } } });
  });

  it('returns the rejection message instead of throwing', () => {
    const out = runInWorkerSync(TASKS, 'boom', null, { timeoutMs: 10_000 });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/boom from the worker/);
  });

  it('gives up after timeoutMs and reports a timeout', () => {
    const started = Date.now();
    const out = runInWorkerSync(TASKS, 'hang', null, { timeoutMs: 200 });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/timed out/i);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('reports a missing export', () => {
    const out = runInWorkerSync(TASKS, 'nope', null, { timeoutMs: 10_000 });
    expect(out.ok).toBe(false);
    expect(out.error).toMatch(/nope/);
  });
});

describe('createSyncAdvisoryLookup', () => {
  const pkgs = [{ ecosystem: 'npm', package: 'lodash', version: '4.17.20' }];

  it('passes packages and known ids through and returns the task result', () => {
    const lookup = createSyncAdvisoryLookup({ moduleUrl: TASKS, exportName: 'echo', timeoutMs: 10_000 });
    const out = lookup(pkgs, { knownAdvisoryIds: ['X-1'] });
    expect(out).toEqual({ echoed: { packages: pkgs, knownAdvisoryIds: ['X-1'] } });
  });

  it('turns a crashed or failed task into "every package not checked" with the reason', () => {
    const lookup = createSyncAdvisoryLookup({ moduleUrl: TASKS, exportName: 'offline', timeoutMs: 10_000 });
    const out = lookup(pkgs, { knownAdvisoryIds: [] });
    expect(out.results).toEqual([]);
    expect(out.advisories).toEqual([]);
    expect(out.failed).toEqual(pkgs);
    expect(out.errors.join(' ')).toMatch(/fetch failed/);
  });
});
