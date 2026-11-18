// @vitest-environment happy-dom
// OVHS-005 (epic 5 FR-032): after indexing and on reopen the app lands on
// Overview; the sidebar health pill and Welcome's recent-row chips show the
// real score and tone from the score query (window.insight.repo.score), with
// a neutral placeholder pill / no chip when a repo has no snapshot.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import WelcomeView from '../../../src/renderer/views/WelcomeView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { getHealthScore } from '../../../src/renderer/data/insightData.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const NOW_S = Math.floor(Date.now() / 1000);
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main', committedAt: 1, lastAnalysedAt: NOW_S - 3600 };
const BETA = { path: 'C:\\dev\\beta', repoId: 'rb', name: 'beta', headSha: 'bbbbbbb2222', branch: 'dev', committedAt: 1, lastAnalysedAt: NOW_S - 86400 };
const GAMMA = { path: 'C:\\dev\\gamma', repoId: 'rg', name: 'gamma', headSha: 'ccccccc3333', branch: 'main', committedAt: 1, lastAnalysedAt: null };
const RECENTS = [
  { repoId: 'ra', path: ALPHA.path, displayName: 'alpha', lastOpenedAt: NOW_S - 60, lastAnalysedAt: NOW_S - 3600 },
  { repoId: 'rb', path: BETA.path, displayName: 'beta', lastOpenedAt: NOW_S - 600, lastAnalysedAt: NOW_S - 86400 },
  { repoId: 'rg', path: GAMMA.path, displayName: 'gamma', lastOpenedAt: NOW_S - 6000, lastAnalysedAt: null },
];
const score = (s, tone, label) => ({ commitSha: 'x', score: s, tone, label, weightsVersion: 'provisional-1', provisional: true });
// alpha: GOOD, beta: POOR, gamma: no snapshot.
const SCORES = { ra: score(84, 'green', 'GOOD'), rb: score(41, 'red', 'POOR'), rg: null };

let listeners;
let currentScore;
function makeBridge() {
  listeners = [];
  currentScore = SCORES.ra;
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(async () => ({ ok: false, reason: 'cancelled', message: '' })),
      openPath: vi.fn(async (p) => {
        const repo = [ALPHA, BETA, GAMMA].find((r) => r.path === p);
        return repo === GAMMA
          ? { ok: true, status: 'indexing', repo, run: null }
          : { ok: true, status: 'ready', repo, run: { runId: 2, status: 'done' } };
      }),
      openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(),
      info: vi.fn(async () => null),
      score: vi.fn(async (repoId) => (repoId === undefined ? currentScore : SCORES[repoId] ?? null)),
    },
    recents: { list: vi.fn(async () => RECENTS), remove: vi.fn() },
    run: { status: vi.fn(async () => null), onEvent: vi.fn((cb) => { listeners.push(cb); return () => {}; }) },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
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

async function mountSidebar(repo = ALPHA) {
  const repoStore = useRepoStore();
  await repoStore.setOpened({ ok: true, status: 'ready', repo, run: { runId: 1, status: 'done' } });
  wrapper = mount(AppSidebar, { attachTo: document.body, global: { plugins: [pinia] } });
  await flushPromises();
  return wrapper;
}
const pill = (w) => w.find('[data-health-pill]');

describe('landing on Overview', () => {
  it('the end of an indexing run lands on Overview', async () => {
    const repoStore = useRepoStore();
    repoStore.start();
    await repoStore.setOpened({ ok: true, status: 'indexing', repo: GAMMA, run: null });
    expect(useInsightStore().scr).toBe('indexing');
    for (const cb of listeners) cb({ type: WORKER_MSG.RUN_STARTED, repoId: 'rg', runId: 3, stages: [] });
    for (const cb of listeners) cb({ type: WORKER_MSG.RUN_COMPLETED, repoId: 'rg', runId: 3, stages: [] });
    await flushPromises();
    expect(useInsightStore().scr).toBe('overview');
    repoStore.stop();
  });

  it('reopening an analysed repo from Welcome lands on Overview', async () => {
    wrapper = mount(WelcomeView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    const row = wrapper.findAll('[data-recent]').find((r) => r.text().includes('beta'));
    await row.trigger('click');
    await flushPromises();
    expect(window.insight.repo.openPath).toHaveBeenCalledWith(BETA.path);
    expect(useInsightStore().scr).toBe('overview');
  });

  it('reopening an analysed repo from the sidebar repo switcher lands on Overview', async () => {
    const w = await mountSidebar(ALPHA);
    useInsightStore().go('hotspots');
    await w.find('[data-sidebar-repo]').trigger('click');
    await flushPromises();
    const beta = w.findAll('[data-switcher-recent]').find((r) => r.text().includes('beta'));
    await beta.trigger('click');
    await flushPromises();
    expect(useRepoStore().repo.repoId).toBe('rb');
    expect(useInsightStore().scr).toBe('overview');
  });
});

describe('sidebar health pill', () => {
  it('shows the real score and tone from the score query', async () => {
    const w = await mountSidebar(ALPHA);
    expect(window.insight.repo.score).toHaveBeenCalled();
    expect(pill(w).text()).toBe('84');
    expect(pill(w).attributes('data-tone')).toBe('green');
    expect(pill(w).attributes('style')).toContain('--om-tone-green-bg');
    expect(pill(w).attributes('style')).toContain('--om-tone-green-fg');
  });

  it('uses the red tone for a POOR score', async () => {
    currentScore = SCORES.rb;
    const w = await mountSidebar(BETA);
    expect(pill(w).text()).toBe('41');
    expect(pill(w).attributes('data-tone')).toBe('red');
    expect(pill(w).attributes('style')).toContain('--om-tone-red-bg');
  });

  it('shows a neutral placeholder when the repo has no snapshot', async () => {
    currentScore = null;
    const w = await mountSidebar(GAMMA);
    expect(pill(w).text()).toBe('—');
    expect(pill(w).attributes('data-tone')).toBe('neutral');
    expect(pill(w).attributes('style')).toContain('--om-tone-neutral-bg');
  });

  it('updates to the new score when a run completes', async () => {
    currentScore = null;
    const repoStore = useRepoStore();
    repoStore.start();
    const w = await mountSidebar(ALPHA);
    expect(pill(w).text()).toBe('—');
    currentScore = SCORES.ra;
    for (const cb of listeners) cb({ type: WORKER_MSG.RUN_COMPLETED, repoId: 'ra', runId: 5, stages: [] });
    await flushPromises();
    expect(pill(w).text()).toBe('84');
    expect(pill(w).attributes('data-tone')).toBe('green');
    repoStore.stop();
  });
});

describe('Welcome recent-row score chips', () => {
  it('shows each repo\'s real score chip and tone, and no chip without a snapshot', async () => {
    wrapper = mount(WelcomeView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    const rows = wrapper.findAll('[data-recent]');
    expect(rows).toHaveLength(3);
    const chipOf = (name) => rows.find((r) => r.text().includes(name)).find('[data-score-chip]');
    expect(window.insight.repo.score).toHaveBeenCalledWith('ra');
    expect(window.insight.repo.score).toHaveBeenCalledWith('rb');
    expect(window.insight.repo.score).toHaveBeenCalledWith('rg');

    expect(chipOf('alpha').text()).toBe('84');
    expect(chipOf('alpha').attributes('data-tone')).toBe('green');
    expect(chipOf('alpha').attributes('style')).toContain('--om-tone-green-bg');
    expect(chipOf('beta').text()).toBe('41');
    expect(chipOf('beta').attributes('data-tone')).toBe('red');
    expect(chipOf('beta').attributes('style')).toContain('--om-tone-red-bg');
    expect(chipOf('gamma').exists()).toBe(false);
    expect(wrapper.findAll('[title="Health score"]')).toHaveLength(2);
  });

  it('shows no chips without the score query (no bridge method)', async () => {
    delete window.insight.repo.score;
    wrapper = mount(WelcomeView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(wrapper.findAll('[data-recent]')).toHaveLength(3);
    expect(wrapper.findAll('[data-score-chip]')).toHaveLength(0);
  });
});

describe('no sample score', () => {
  it('getHealthScore goes through the bridge and resolves null without one', async () => {
    await expect(getHealthScore('rb')).resolves.toEqual(SCORES.rb);
    expect(window.insight.repo.score).toHaveBeenCalledWith('rb');
    await expect(getHealthScore()).resolves.toEqual(SCORES.ra);
    delete window.insight;
    await expect(getHealthScore('rb')).resolves.toBeNull();
  });

  it('the shell and Welcome carry no hard-coded score', () => {
    for (const rel of ['src/renderer/components/shell/AppSidebar.vue', 'src/renderer/views/WelcomeView.vue', 'src/renderer/App.vue']) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src, rel).not.toMatch(/score:\s*['"\d]/);
      expect(src, rel).not.toMatch(/>\s*\d{2}\s*</);
    }
  });
});
