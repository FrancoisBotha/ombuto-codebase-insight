// @vitest-environment happy-dom
// FLOW-005 (epic 27 FR-167): the Repository Settings "Entry points" list.
// The user adds a file or path#symbol and removes entries; entries the head
// commit's Transform could not resolve are flagged; saving offers
// "Re-analyse now" (a toast and an in-panel notice that run the ⌘R refresh).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsPanel from '../../../src/renderer/components/shell/RepoSettingsPanel.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

function makeBridge({ entries = [], setResult } = {}) {
  const saved = { entries: entries.map((e) => e.spec), statuses: new Map(entries.map((e) => [e.spec, e.status])) };
  return {
    saved,
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: { summary: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      setExclusions: vi.fn(),
      ownershipRisks: vi.fn(async () => 'auto'),
      setOwnershipRisks: vi.fn(),
      entryPoints: vi.fn(async () => ({
        entries: saved.entries.map((spec) => {
          const status = saved.statuses.get(spec) ?? 'pending';
          return { spec, status, resolved: status === 'pending' ? null : status === 'resolved' };
        }),
        pending: saved.entries.some((s) => !saved.statuses.has(s)),
      })),
      setEntryPoints: vi.fn(async (list) => {
        if (setResult) return setResult;
        saved.entries = [...list];
        return { ok: true, entries: [...list], pending: true };
      }),
    },
  };
}

let pinia;
let wrapper;

async function mountPanel() {
  useRepoStore().repo = ALPHA;
  const store = useInsightStore();
  store.go('overview');
  store.openRepoSettings();
  wrapper = mount(RepoSettingsPanel, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return { wrapper, store };
}

const section = (w) => w.find('[data-entry-points]');
const rows = (w) => w.findAll('[data-entry-point]');

async function add(w, text) {
  const input = w.find('[data-entry-point-input]');
  await input.setValue(text);
  await w.find('[data-entry-point-add]').trigger('click');
  await flushPromises();
}

describe('Repository Settings → Entry points (FLOW-005)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('getUserEntryPoints / saveUserEntryPoints use settings.entryPoints / setEntryPoints and degrade without a bridge', async () => {
    await expect(data.getUserEntryPoints()).resolves.toBeNull();
    await expect(data.saveUserEntryPoints(['a.js'])).resolves.toMatchObject({ ok: false });
    window.insight = makeBridge({ entries: [{ spec: 'a.js', status: 'resolved' }] });
    await expect(data.getUserEntryPoints()).resolves.toMatchObject({ entries: [{ spec: 'a.js', status: 'resolved' }] });
    await expect(data.saveUserEntryPoints(['b.js'])).resolves.toMatchObject({ ok: true, entries: ['b.js'] });
    expect(window.insight.settings.setEntryPoints).toHaveBeenCalledWith(['b.js']);
  });

  it('lists the saved entry points with a help line on adding a file or path#symbol', async () => {
    window.insight = makeBridge({ entries: [{ spec: 'src/cli.js', status: 'resolved' }, { spec: 'src/app.js#Runner.start', status: 'resolved' }] });
    const { wrapper: w } = await mountPanel();
    expect(section(w).exists()).toBe(true);
    expect(section(w).text()).toContain('Entry points');
    expect(rows(w).map((r) => r.attributes('data-entry-point'))).toEqual(['src/cli.js', 'src/app.js#Runner.start']);
    expect(w.find('[data-entry-point-help]').text()).toContain('path#symbol');
  });

  it('flags entries that did not resolve, with the reason', async () => {
    window.insight = makeBridge({
      entries: [
        { spec: 'src/cli.js', status: 'resolved' },
        { spec: 'src/gone.js', status: 'unknown_path' },
        { spec: 'src/app.js#nope', status: 'unknown_symbol' },
      ],
    });
    const { wrapper: w } = await mountPanel();
    const [ok, gone, nope] = rows(w);
    expect(ok.attributes('data-unresolved')).toBe('false');
    expect(ok.find('[data-entry-point-flag]').exists()).toBe(false);
    expect(gone.attributes('data-unresolved')).toBe('true');
    expect(gone.find('[data-entry-point-flag]').text()).toContain('File not found');
    expect(nope.find('[data-entry-point-flag]').text()).toContain('Symbol not found');
  });

  it('adds an entry (normalised), saves the list and offers "Re-analyse now"', async () => {
    window.insight = makeBridge({ entries: [{ spec: 'src/cli.js', status: 'resolved' }] });
    const { wrapper: w, store } = await mountPanel();
    await add(w, ' ./src/worker.js#run ');
    expect(window.insight.settings.setEntryPoints).toHaveBeenCalledWith(['src/cli.js', 'src/worker.js#run']);
    expect(rows(w).map((r) => r.attributes('data-entry-point'))).toEqual(['src/cli.js', 'src/worker.js#run']);
    expect(store.state.toast).toMatch(/re-analyse/i);
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
    const notice = w.find('[data-entry-points-pending]');
    expect(notice.exists()).toBe(true);
    await notice.find('[data-entry-points-reanalyse]').trigger('click');
    expect(window.insight.repo.refresh).toHaveBeenCalled();
  });

  it('rejects an invalid entry inline without saving', async () => {
    window.insight = makeBridge();
    const { wrapper: w } = await mountPanel();
    await add(w, '../outside.js');
    expect(window.insight.settings.setEntryPoints).not.toHaveBeenCalled();
    expect(w.find('[data-entry-point-error]').text()).toContain('inside the repository');
  });

  it('removes an entry and saves the shorter list', async () => {
    window.insight = makeBridge({ entries: [{ spec: 'src/cli.js', status: 'resolved' }, { spec: 'src/gone.js', status: 'unknown_path' }] });
    const { wrapper: w, store } = await mountPanel();
    await rows(w)[1].find('[data-entry-point-remove]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setEntryPoints).toHaveBeenCalledWith(['src/cli.js']);
    expect(rows(w)).toHaveLength(1);
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
  });

  it('shows the main-side error when saving fails', async () => {
    window.insight = makeBridge({ setResult: { ok: false, message: 'No repository is open.' } });
    const { wrapper: w } = await mountPanel();
    await add(w, 'src/a.js');
    expect(w.find('[data-entry-point-error]').text()).toContain('No repository is open.');
    expect(rows(w)).toHaveLength(0);
  });
});
