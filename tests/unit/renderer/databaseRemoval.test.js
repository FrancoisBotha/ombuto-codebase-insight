// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { defineComponent } from 'vue';
import DatabasesTab from '../../../src/renderer/components/settings/DatabasesTab.vue';
import WelcomeView from '../../../src/renderer/views/WelcomeView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const row = { repoId: 'a'.repeat(32), name: 'LibreChat', path: 'C:/dev/LibreChat', sizeBytes: 1.3 * 1024 ** 3, tracked: true, statsLoaded: true };
let pinia, wrapper, rows, recentRows;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  rows = [{ ...row }];
  recentRows = [{ repoId: row.repoId, displayName: row.name, path: row.path }];
  window.insight = {
    databases: {
      list: vi.fn(async () => ({ ok: true, databases: rows, totals: { count: rows.length, databaseBytes: rows.reduce((sum, r) => sum + r.sizeBytes, 0), modelsBytes: 0 } })),
      deleteData: vi.fn(async () => { rows = []; return { ok: true }; }),
      forget: vi.fn(async () => { rows = []; recentRows = []; return { ok: true }; }),
    },
    recents: { list: vi.fn(async () => recentRows), remove: vi.fn() },
    git: { check: vi.fn(async () => ({ available: true })) },
    repo: { openPath: vi.fn() },
  };
});
afterEach(() => { wrapper?.unmount(); delete window.insight; });
async function render(component = DatabasesTab) {
  wrapper = mount(component, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
}
async function choose(action) {
  await wrapper.get('[data-db-actions]').trigger('click');
  await wrapper.get(`[data-db-${action}]`).trigger('click');
  await flushPromises();
}

describe('database removal confirmation', () => {
  it('names the repository, path, size and settings in one destructive Forget dialog without typing', async () => {
    await render();
    await choose('forget');
    const dialog = wrapper.get('[role=dialog]');
    for (const text of [row.name, row.path, '1.3 GB', 'The repository folder itself is not touched. Re-opening it analyses it from scratch.', 'Exclusions', 'Ownership risks', 'Entry points', 'Analysis stages', 'title bar colour', 'Egress allowlist', 'Security suppressions', 'Report settings']) expect(dialog.text()).toContain(text);
    expect(dialog.find('input').exists()).toBe(false);
    expect(dialog.get('[data-delete-confirm]').text()).toBe('Forget LibreChat · free 1.3 GB');
    expect(dialog.get('[data-delete-confirm]').classes()).toContain('om-btn--danger');
    expect(window.insight.databases.forget).not.toHaveBeenCalled();
    await dialog.get('[data-delete-cancel]').trigger('click');
    expect(wrapper.find('[role=dialog]').exists()).toBe(false);
  });

  it.each(['delete', 'forget'])('routes %s correctly and refreshes the inventory, totals and recents', async (action) => {
    await render();
    await choose(action);
    if (action === 'delete') expect(wrapper.get('[role=dialog]').text()).toContain('recent list and settings are kept');
    await wrapper.get('[data-delete-confirm]').trigger('click');
    await flushPromises();
    expect(window.insight.databases[action === 'delete' ? 'deleteData' : 'forget']).toHaveBeenCalledWith(row.repoId);
    expect(window.insight.recents.remove).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-db-row]')).toHaveLength(0);
    expect(wrapper.get('[data-databases-totals]').text()).toContain('0 databases · 0 B');
    expect(useRepoStore().recents).toHaveLength(action === 'forget' ? 0 : 1);
  });

  it('offers only Delete for an orphan and uses forget', async () => {
    rows[0].tracked = false;
    await render();
    await wrapper.get('[data-db-actions]').trigger('click');
    expect(wrapper.find('[data-db-delete]').exists()).toBe(false);
    expect(wrapper.get('[data-db-forget]').text()).toBe('Delete');
    await wrapper.get('[data-db-forget]').trigger('click');
    await wrapper.get('[data-delete-confirm]').trigger('click');
    await flushPromises();
    expect(window.insight.databases.forget).toHaveBeenCalledWith(row.repoId);
  });

  it('disables both actions for a running inventory row with the explanation', async () => {
    rows[0].isRunning = true;
    await render();
    await wrapper.get('[data-db-actions]').trigger('click');
    for (const action of ['delete', 'forget']) {
      const button = wrapper.get(`[data-db-${action}]`);
      expect(button.attributes('disabled')).toBeDefined();
      expect(button.attributes('title')).toBe('Wait for the analysis to finish');
      await button.trigger('click');
    }
    expect(wrapper.find('[role=dialog]').exists()).toBe(false);
  });

  it('guards a run that starts while the dialog is open', async () => {
    await render();
    await choose('forget');
    useRepoStore().repo = { ...row };
    useRepoStore().starting = true;
    await flushPromises();
    expect(wrapper.get('[data-delete-confirm]').attributes('disabled')).toBeDefined();
    await wrapper.get('[data-delete-confirm]').trigger('click');
    expect(window.insight.databases.forget).not.toHaveBeenCalled();
  });

  it.each(['delete', 'forget'])('closes an open repo and lands on Welcome before %s, even when Settings unmounts', async (action) => {
    const repo = useRepoStore();
    const insight = useInsightStore();
    repo.repo = { ...row };
    repo.info = { fileCount: 9 };
    repo.score = { score: 80 };
    insight.go('settings');
    insight.setState({ tbColor: '#ff0000', fsel: 'old.js' });
    const method = action === 'delete' ? 'deleteData' : 'forget';
    window.insight.databases[method].mockImplementation(async () => {
      expect(repo.repo).toBeNull();
      expect(repo.info).toBeNull();
      expect(repo.score).toBeNull();
      expect(insight.scr).toBe('welcome');
      expect(insight.state.tbColor).toBeNull();
      expect(insight.state.fsel).toBeUndefined();
      return { ok: false, message: 'The database is locked.' };
    });
    await render(defineComponent({ components: { DatabasesTab, WelcomeView }, setup: () => ({ insight }), template: '<DatabasesTab v-if="insight.scr === \'settings\'" /><WelcomeView v-else />' }));
    await choose(action);
    expect(wrapper.get('[role=dialog]').text()).toContain('currently open');
    await wrapper.get('[data-delete-confirm]').trigger('click');
    await flushPromises();
    expect(window.insight.databases[method]).toHaveBeenCalledOnce();
    expect(wrapper.get('[data-open-error]').text()).toContain('The database is locked.');
    expect(repo.recents).toHaveLength(1);
  });

  it('shows main failures and allows retry without losing the row', async () => {
    window.insight.databases.forget.mockResolvedValue({ ok: false, message: 'Wait for the analysis to finish' });
    await render();
    await choose('forget');
    await wrapper.get('[data-delete-confirm]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('Wait for the analysis to finish');
    expect(wrapper.findAll('[data-db-row]')).toHaveLength(1);
    expect(wrapper.get('[data-delete-confirm]').attributes('disabled')).toBeUndefined();
  });

  it('Welcome uses the same sized Forget confirmation without opening the repo', async () => {
    await render(WelcomeView);
    await wrapper.get('[title="Forget repository"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-delete-confirm]').text()).toBe('Forget LibreChat · free 1.3 GB');
    expect(wrapper.get('[role=dialog]').text()).toContain('Ownership risks');
    await wrapper.get('[data-delete-confirm]').trigger('click');
    await flushPromises();
    expect(window.insight.databases.forget).toHaveBeenCalledWith(row.repoId);
    expect(window.insight.repo.openPath).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-recent]')).toHaveLength(0);
  });

  it('Welcome disables Forget for running repos and reports inventory errors', async () => {
    rows[0].isRunning = true;
    await render(WelcomeView);
    const button = wrapper.get('[data-recent] button');
    expect(button.attributes('disabled')).toBeDefined();
    expect(button.attributes('title')).toBe('Wait for the analysis to finish');
    wrapper.unmount();
    window.insight.databases.list.mockRejectedValue(new Error('Could not read database sizes'));
    await render(WelcomeView);
    await wrapper.get('[title="Forget repository"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Could not read database sizes');
    expect(window.insight.databases.forget).not.toHaveBeenCalled();
  });
});
