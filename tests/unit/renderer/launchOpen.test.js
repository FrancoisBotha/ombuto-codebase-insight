// @vitest-environment happy-dom
// NPX-002 (epic 44 §3.2): a repository path on the command line (first launch
// or a second launch handed over by the single-instance lock) is opened by
// main through openRepo; the renderer asks for it when the shell starts and
// whenever main says one is waiting, and applies the result exactly as an
// Open Folder result. Without a path nothing changes.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'a'.repeat(40), branch: 'main', committedAt: 1, lastAnalysedAt: 1 };

let launchListeners;
let pending;
function makeBridge() {
  launchListeners = [];
  pending = [];
  return {
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(),
      openPath: vi.fn(),
      info: vi.fn(async () => null),
      score: vi.fn(async () => null),
      takeLaunchOpen: vi.fn(async () => (pending.length ? pending.shift() : null)),
      onLaunchOpen: vi.fn((cb) => {
        launchListeners.push(cb);
        return () => {
          launchListeners = launchListeners.filter((l) => l !== cb);
        };
      }),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    settings: {},
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  window.insight = makeBridge();
});
afterEach(() => {
  useRepoStore().stop();
  delete window.insight;
});

describe('opening a command-line path (NPX-002)', () => {
  it('start() asks main for a waiting launch path and applies a ready result like Open Folder', async () => {
    pending.push({ ok: true, status: 'ready', repo: ALPHA, run: { runId: 1, status: 'done', stages: [] } });
    const repoStore = useRepoStore();
    repoStore.start();
    await flushPromises();
    expect(window.insight.repo.takeLaunchOpen).toHaveBeenCalledTimes(1);
    expect(repoStore.repo?.repoId).toBe('ra');
    expect(useInsightStore().scr).toBe('overview');
  });

  it('an indexing result shows the Indexing screen', async () => {
    pending.push({ ok: true, status: 'indexing', repo: ALPHA, run: null });
    const repoStore = useRepoStore();
    repoStore.start();
    await flushPromises();
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('a path that is not a git work tree shows the existing not-a-repository message on Welcome', async () => {
    pending.push({ ok: false, reason: 'not-a-repo', message: '"C:\\tmp" is not a git repository.' });
    const repoStore = useRepoStore();
    repoStore.start();
    await flushPromises();
    expect(useInsightStore().scr).toBe('welcome');
    expect(repoStore.repo).toBeNull();
    expect(repoStore.openError).toBe('"C:\\tmp" is not a git repository.');
  });

  it('without a launch path nothing changes (Welcome or the last screen)', async () => {
    const insight = useInsightStore();
    const before = insight.scr;
    const repoStore = useRepoStore();
    repoStore.start();
    await flushPromises();
    expect(window.insight.repo.takeLaunchOpen).toHaveBeenCalledTimes(1);
    expect(insight.scr).toBe(before);
    expect(repoStore.repo).toBeNull();
    expect(repoStore.openError).toBeNull();
  });

  it("a second launch's path arrives as an event and is opened in this window", async () => {
    const repoStore = useRepoStore();
    repoStore.start();
    await flushPromises();
    expect(launchListeners).toHaveLength(1);
    pending.push({ ok: true, status: 'ready', repo: ALPHA, run: { runId: 1, status: 'done', stages: [] } });
    launchListeners[0]();
    await flushPromises();
    expect(window.insight.repo.takeLaunchOpen).toHaveBeenCalledTimes(2);
    expect(repoStore.repo?.repoId).toBe('ra');
  });

  it('stop() unsubscribes from the launch event', async () => {
    const repoStore = useRepoStore();
    repoStore.start();
    expect(launchListeners).toHaveLength(1);
    repoStore.stop();
    expect(launchListeners).toHaveLength(0);
  });
});
