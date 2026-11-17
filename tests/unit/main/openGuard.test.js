// OPINV-009: main's REPO_OPEN_PATH / REPO_OPEN_DIALOG refuse to open a
// different repository while a pipeline run is in flight, returning
// { ok: false, reason: 'busy', message } (same pattern as RECENTS_REMOVE).
import { describe, it, expect, vi } from 'vitest';
import { createGuardedOpen, BUSY_MESSAGE } from '../../../src/main/repo/openGuard.js';

/** A workerManager stand-in whose active run (if any) belongs to `activeRepoId`. */
function fakeWorkerManager(activeRepoId) {
  return {
    isRunning: (repoId) => activeRepoId !== null && (repoId === undefined || repoId === activeRepoId),
  };
}

const OK = { ok: true, status: 'ready', repo: { repoId: 'b', path: '/repos/b' }, run: { runId: 1 } };

describe('openGuard', () => {
  it('refuses to open a different repo while a run is active for another repo', async () => {
    const open = vi.fn(async () => OK);
    const guarded = createGuardedOpen({
      workerManager: fakeWorkerManager('a'),
      open,
      resolveRepoId: async () => 'b',
    });

    const result = await guarded('/repos/b');

    expect(result).toEqual({ ok: false, reason: 'busy', message: BUSY_MESSAGE });
    expect(typeof result.message).toBe('string');
    expect(result.message).toMatch(/Wait for the analysis to finish/);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses when the target folder cannot be resolved while a run is active', async () => {
    const open = vi.fn(async () => OK);
    const guarded = createGuardedOpen({ workerManager: fakeWorkerManager('a'), open, resolveRepoId: async () => null });
    expect((await guarded('/nowhere')).reason).toBe('busy');
    expect(open).not.toHaveBeenCalled();
  });

  it('opens normally when no run is active', async () => {
    const open = vi.fn(async () => OK);
    const resolveRepoId = vi.fn(async () => 'b');
    const guarded = createGuardedOpen({ workerManager: fakeWorkerManager(null), open, resolveRepoId });

    expect(await guarded('/repos/b')).toBe(OK);
    expect(open).toHaveBeenCalledWith('/repos/b');
    expect(resolveRepoId).not.toHaveBeenCalled();
  });

  it('lets the repo that is being analysed be opened again', async () => {
    const open = vi.fn(async () => OK);
    const guarded = createGuardedOpen({ workerManager: fakeWorkerManager('a'), open, resolveRepoId: async () => 'a' });
    expect(await guarded('/repos/a')).toBe(OK);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('needs a workerManager and an open function', () => {
    expect(() => createGuardedOpen({ open: () => {} })).toThrow(TypeError);
    expect(() => createGuardedOpen({ workerManager: fakeWorkerManager(null) })).toThrow(TypeError);
  });
});
