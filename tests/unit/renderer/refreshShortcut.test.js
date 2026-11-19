// @vitest-environment happy-dom
// ⌘R (Ctrl+R on Windows/Linux) and the sidebar refresh button start an
// incremental re-analysis (epic 14 FR-090, TREND-006) through
// window.insight.repo.reanalyse, and show its progress: the Indexing screen
// and the sidebar footer follow the run events.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import App from '../../../src/renderer/App.vue';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { reanalyseRepo } from '../../../src/renderer/data/insightData.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const REPO = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main', committedAt: 1, lastAnalysedAt: 1 };
const STAGES = [{ id: 'extract-files', status: 'pending' }, { id: 'load-reporting', status: 'pending' }];

let listeners;
function makeBridge({ reanalyse } = {}) {
  listeners = [];
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    repo: {
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      reanalyse: reanalyse ?? vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null, rebuild: false, incremental: true })),
      info: vi.fn(async () => null),
      score: vi.fn(async () => null),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: { status: vi.fn(async () => null), onEvent: vi.fn((cb) => { listeners.push(cb); return () => {}; }) },
  };
}

let pinia;
let wrapper;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  window.insight = makeBridge();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

async function openRepo() {
  await useRepoStore().setOpened({ ok: true, status: 'ready', repo: REPO, run: { runId: 1, status: 'done', stages: [] } });
}

const press = (init) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('reanalyseRepo (data seam)', () => {
  it('calls window.insight.repo.reanalyse, and answers no-bridge without one', async () => {
    await expect(reanalyseRepo()).resolves.toMatchObject({ ok: true, incremental: true });
    expect(window.insight.repo.reanalyse).toHaveBeenCalled();
    delete window.insight;
    await expect(reanalyseRepo()).resolves.toMatchObject({ ok: false, reason: 'no-bridge' });
  });
});

describe('the refresh trigger (TREND-006)', () => {
  it('Ctrl+R starts an incremental re-analysis and shows its progress', async () => {
    wrapper = mount(App, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} } } });
    await openRepo();
    await flushPromises();
    press({ key: 'r', ctrlKey: true });
    await flushPromises();
    expect(window.insight.repo.reanalyse).toHaveBeenCalledTimes(1);
    expect(window.insight.repo.refresh).not.toHaveBeenCalled();
    expect(useInsightStore().scr).toBe('indexing');

    for (const cb of listeners) cb({ type: WORKER_MSG.RUN_STARTED, repoId: 'ra', runId: 2, stages: STAGES });
    await flushPromises();
    expect(useRepoStore().indexing).toBe(true);
    expect(wrapper.find('[data-sidebar-footer]').text()).toContain('Analysing…');
  });

  it('Cmd+R (metaKey) does the same', async () => {
    wrapper = mount(App, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} } } });
    await openRepo();
    await flushPromises();
    press({ key: 'R', metaKey: true });
    await flushPromises();
    expect(window.insight.repo.reanalyse).toHaveBeenCalledTimes(1);
  });

  it('the sidebar refresh button starts an incremental re-analysis', async () => {
    await openRepo();
    wrapper = mount(AppSidebar, { attachTo: document.body, global: { plugins: [pinia] } });
    await flushPromises();
    const btn = wrapper.find('[data-sidebar-refresh]');
    expect(btn.exists()).toBe(true);
    expect(btn.attributes('title')).toContain('⌘R');
    await btn.trigger('click');
    await flushPromises();
    expect(window.insight.repo.reanalyse).toHaveBeenCalledTimes(1);
    expect(window.insight.repo.refresh).not.toHaveBeenCalled();
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('does nothing without an open repo, and toasts a refusal (already analysing)', async () => {
    const repoStore = useRepoStore();
    await expect(repoStore.reanalyse()).resolves.toBeNull();
    expect(window.insight.repo.reanalyse).not.toHaveBeenCalled();

    window.insight.repo.reanalyse = vi.fn(async () => ({ ok: false, reason: 'busy', message: 'This repository is already being analysed.' }));
    await openRepo();
    await repoStore.reanalyse();
    expect(useInsightStore().state.toast).toBe('This repository is already being analysed.');
    expect(useInsightStore().scr).toBe('overview');
  });
});
