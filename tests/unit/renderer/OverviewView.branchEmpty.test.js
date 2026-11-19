// @vitest-environment happy-dom
// TREND-007 (epic 14 FR-091): when HEAD is on a branch or commit with no
// snapshot, Overview shows "This branch hasn't been analysed" with Analyse
// Branch, which starts an incremental re-analysis (repo.reanalyse). A HEAD
// change found on window focus moves the open repo to the new commit and
// re-reads Overview.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const REPO = { repoId: 'r1', name: 'harbor', path: '/w/harbor', headSha: OLD, branch: 'main' };

function report(commitSha) {
  return {
    commitSha, available: true, generatedAt: 1_760_000_100, healthScore: 70, tone: { tone: 'green', label: 'GOOD' },
    weightsVersion: 'v1', provisional: false, summary: { files: 3, loc: 30, languages: [] }, subscores: [],
  };
}
const noReport = (commitSha) => ({ commitSha, available: false, generatedAt: null, healthScore: null, subscores: [] });

let headListener = null;

function bridge({ analysed = new Set([OLD]), reanalyse } = {}) {
  const state = { head: OLD };
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })) },
    overview: {
      summary: vi.fn(async () => (analysed.has(state.head) ? report(state.head) : noReport(state.head))),
      risks: vi.fn(async () => ({ risks: [] })),
      topHotspots: vi.fn(async () => ({ total: 0, hotspots: [], treemap: [] })),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    repo: {
      info: vi.fn(async () => null),
      score: vi.fn(async () => null),
      reanalyse: reanalyse ?? vi.fn(async () => ({ ok: true, status: 'indexing', repo: { ...REPO, headSha: state.head }, incremental: true })),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO })),
      onHeadChanged: vi.fn((cb) => {
        headListener = cb;
        return () => { headListener = null; };
      }),
    },
  };
  return state;
}

function mountView() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const repo = useRepoStore();
  const store = useInsightStore();
  repo.repo = { ...REPO };
  repo.start();
  store.go('overview');
  const wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, repo, store };
}

const empty = (w) => w.find('[data-test="ov-empty"]');
const analyseButton = (w) => w.findAll('button').find((b) => b.text().includes('Analyse Branch'));

describe('Overview branch empty state (TREND-007)', () => {
  afterEach(() => {
    delete window.insight;
    headListener = null;
  });

  it('shows "This branch hasn’t been analysed" with Analyse Branch for a commit without a snapshot', async () => {
    const state = bridge({ analysed: new Set() });
    state.head = OLD;
    const { wrapper } = mountView();
    await flushPromises();
    expect(empty(wrapper).exists()).toBe(true);
    expect(empty(wrapper).text()).toMatch(/This branch hasn[’']t been analysed/);
    expect(empty(wrapper).text()).toContain('main');
    expect(analyseButton(wrapper)).toBeTruthy();
    wrapper.unmount();
  });

  it('Analyse Branch starts an incremental re-analysis of the open repo', async () => {
    bridge({ analysed: new Set() });
    const { wrapper, store } = mountView();
    await flushPromises();
    await analyseButton(wrapper).trigger('click');
    await flushPromises();
    expect(window.insight.repo.reanalyse).toHaveBeenCalledTimes(1);
    expect(window.insight.repo.refresh).not.toHaveBeenCalled();
    expect(store.scr).toBe('indexing');
    wrapper.unmount();
  });

  it('toasts and stays put when the re-analysis cannot start', async () => {
    bridge({ analysed: new Set(), reanalyse: vi.fn(async () => ({ ok: false, reason: 'busy', message: 'This repository is already being analysed.' })) });
    const { wrapper, store } = mountView();
    await flushPromises();
    await analyseButton(wrapper).trigger('click');
    await flushPromises();
    expect(store.scr).toBe('overview');
    expect(store.state.toast).toBe('This repository is already being analysed.');
    wrapper.unmount();
  });

  it('switches to the empty state when HEAD moves to a branch with no snapshot (focus check)', async () => {
    const state = bridge();
    const { wrapper, repo } = mountView();
    await flushPromises();
    expect(empty(wrapper).exists()).toBe(false);
    expect(window.insight.repo.onHeadChanged).toHaveBeenCalled();

    state.head = NEW;
    headListener({ changed: true, repoId: 'r1', previousSha: OLD, headSha: NEW, branch: 'feature/x', committedAt: 1_760_000_000, hasSnapshot: false, autoReanalyse: false, started: false });
    await flushPromises();
    expect(repo.repo.headSha).toBe(NEW);
    expect(repo.repo.branch).toBe('feature/x');
    expect(empty(wrapper).text()).toMatch(/This branch hasn[’']t been analysed/);
    expect(empty(wrapper).text()).toContain('feature/x');
    wrapper.unmount();
  });

  it('ignores HEAD-change events for another repository', async () => {
    bridge();
    const { wrapper, repo } = mountView();
    await flushPromises();
    headListener({ changed: true, repoId: 'other', previousSha: OLD, headSha: NEW, branch: 'x', hasSnapshot: false });
    await flushPromises();
    expect(repo.repo.headSha).toBe(OLD);
    expect(empty(wrapper).exists()).toBe(false);
    wrapper.unmount();
  });
});
