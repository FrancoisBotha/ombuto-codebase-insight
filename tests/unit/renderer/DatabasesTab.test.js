// @vitest-environment happy-dom
// DBTAB-003 (epic 37 FR-204): Settings → Databases. The tab bar, the list
// that fills in per row, totals, badges, state text and sorting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import DatabasesTab from '../../../src/renderer/components/settings/DatabasesTab.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { LOCATION_KEYS } from '../../../src/renderer/stores/navHistory.js';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const NOW = new Date('2026-11-23T12:00:00.000Z');

const id = (ch) => ch.repeat(32);

function baseRow(over = {}) {
  return {
    repoId: id('a'),
    name: 'LibreChat',
    path: 'C:\\dev\\LibreChat',
    tracked: true,
    folderExists: true,
    isOpen: false,
    isRunning: false,
    dataDir: 'C:\\Users\\me\\repos\\' + id('a'),
    dbPath: 'C:\\Users\\me\\repos\\' + id('a') + '\\insight.db',
    sizeBytes: Math.round(1.3 * GIB),
    statsLoaded: false,
    snapshotCount: null,
    runCount: null,
    lastRunFinishedAt: null,
    schemaVersion: null,
    extractorVersion: null,
    state: null,
    reason: null,
    error: null,
    ...over,
  };
}

const TOTALS = {
  count: 6,
  databaseBytes: Math.round(1.8 * GIB),
  modelsBytes: Math.round(2.2 * GIB),
};

let pinia;
let wrapper;
let list;
let stats;
let pendingStats;

function installBridge(databases = [baseRow()], totals = TOTALS) {
  pendingStats = new Map();
  list = vi.fn(async () => ({ ok: true, databases: databases.map((r) => ({ ...r })), totals: { ...totals } }));
  stats = vi.fn((repoId) => new Promise((resolve) => pendingStats.set(repoId, resolve)));
  window.insight = { databases: { list, stats } };
}

async function mountTab() {
  wrapper = mount(DatabasesTab, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

async function mountSettings(stab) {
  useInsightStore().go('settings', stab ? { stab } : undefined);
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

function resolveStats(repoId, database) {
  const resolve = pendingStats.get(repoId);
  if (!resolve) throw new Error(`no stats request for ${repoId}`);
  resolve({ ok: true, database });
}

const rowIds = () => wrapper.findAll('[data-db-row]').map((r) => r.attributes('data-repo-id'));

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  vi.spyOn(Date, 'now').mockReturnValue(NOW.getTime());
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
  vi.restoreAllMocks();
});

describe('Settings Databases tab', () => {
  it('shows General, Prompts and Databases on the existing tab bar, and stab databases is a history location', async () => {
    installBridge();
    const store = useInsightStore();
    store.go('overview');
    await mountSettings();
    const labels = wrapper.findAll('[role=tab]').map((t) => t.text());
    expect(labels).toEqual(expect.arrayContaining(['General', 'Prompts', 'Databases']));
    expect(labels.indexOf('General')).toBeLessThan(labels.indexOf('Prompts'));
    expect(labels.indexOf('Prompts')).toBeLessThan(labels.indexOf('Databases'));
    expect(LOCATION_KEYS.settings).toEqual(expect.arrayContaining(['stab']));
    expect(list).not.toHaveBeenCalled();

    await wrapper.get('#settings-tab-databases').trigger('click');
    await flushPromises();
    expect(store.state.stab).toBe('databases');
    expect(wrapper.get('#settings-tab-databases').attributes('aria-selected')).toBe('true');
    expect(wrapper.get('#settings-panel-databases').attributes('role')).toBe('tabpanel');
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0][0]?.withStats).not.toBe(true);

    store.go('ask');
    store.back();
    expect(store.scr).toBe('settings');
    expect(store.state.stab).toBe('databases');
  });

  it('renders rows as soon as the list returns and fills statistics in per row', async () => {
    let resolveList;
    list = vi.fn(() => new Promise((resolve) => { resolveList = resolve; }));
    stats = vi.fn((repoId) => new Promise((resolve) => pendingStats.set(repoId, resolve)));
    pendingStats = new Map();
    window.insight = { databases: { list, stats } };
    const row = baseRow();
    await mountTab();
    expect(list).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-db-row]').exists()).toBe(false);
    expect(stats).not.toHaveBeenCalled();

    resolveList({ ok: true, databases: [row], totals: TOTALS });
    await flushPromises();
    expect(wrapper.get('[data-db-row]').attributes('data-repo-id')).toBe(row.repoId);
    expect(wrapper.get('[data-db-name]').text()).toBe('LibreChat');
    expect(wrapper.get('[data-db-size]').text()).toBe('1.3 GB');
    expect(wrapper.get('[data-db-snapshots]').attributes('data-db-pending')).toBe('true');
    expect(wrapper.get('[data-db-state]').text()).toBe('');
    expect(stats).toHaveBeenCalledWith(row.repoId);

    resolveStats(row.repoId, {
      ...row,
      statsLoaded: true,
      snapshotCount: 3,
      lastRunFinishedAt: '2026-11-19T12:00:00.000Z',
      state: 'rebuilds_on_next_run',
      reason: { kind: 'extractor', from: 16, to: 20 },
    });
    await flushPromises();
    expect(wrapper.get('[data-db-snapshots]').text()).toBe('3');
    expect(wrapper.get('[data-db-snapshots]').attributes('data-db-pending')).toBeUndefined();
    expect(wrapper.get('[data-db-last]').text()).toBe('4 days ago');
    expect(wrapper.get('[data-db-state]').text()).toBe('Rebuilds on next run');
  });

  it('reloads the list from the Refresh button and ignores statistics from the previous load', async () => {
    const first = baseRow({ sizeBytes: 100 * MIB });
    const resolvers = [];
    list = vi.fn()
      .mockResolvedValueOnce({ ok: true, databases: [{ ...first }], totals: { ...TOTALS } })
      .mockResolvedValueOnce({ ok: true, databases: [{ ...first, sizeBytes: 200 * MIB }], totals: { ...TOTALS, databaseBytes: 200 * MIB } });
    stats = vi.fn(() => new Promise((resolve) => resolvers.push(resolve)));
    window.insight = { databases: { list, stats } };
    await mountTab();
    expect(wrapper.get('[data-db-size]').text()).toBe('100 MB');
    expect(resolvers).toHaveLength(1);

    await wrapper.get('[data-databases-refresh]').trigger('click');
    await flushPromises();
    expect(list).toHaveBeenCalledTimes(2);
    expect(resolvers).toHaveLength(2);
    expect(wrapper.get('[data-db-size]').text()).toBe('200 MB');
    expect(wrapper.get('[data-db-snapshots]').attributes('data-db-pending')).toBe('true');

    resolvers[0]({
      ok: true,
      database: { ...first, statsLoaded: true, snapshotCount: 1, state: 'current', sizeBytes: 100 * MIB },
    });
    await flushPromises();
    expect(wrapper.get('[data-db-size]').text()).toBe('200 MB');
    expect(wrapper.get('[data-db-snapshots]').attributes('data-db-pending')).toBe('true');

    resolvers[1]({
      ok: true,
      database: {
        ...first,
        sizeBytes: 200 * MIB,
        statsLoaded: true,
        snapshotCount: 9,
        state: 'current',
        lastRunFinishedAt: '2026-11-19T12:00:00.000Z',
      },
    });
    await flushPromises();
    expect(wrapper.get('[data-db-snapshots]').text()).toBe('9');
    expect(wrapper.get('[data-db-size]').text()).toBe('200 MB');
  });

  it('shows the totals line and links embedding models to that setting', async () => {
    installBridge();
    const store = useInsightStore();
    store.go('settings', { stab: 'databases' });
    await mountTab();
    expect(wrapper.get('[data-databases-totals]').text()).toBe('6 databases · 1.8 GB · embedding models 2.2 GB');
    await wrapper.get('[data-databases-models-link]').trigger('click');
    expect(store.state.stab).toBe('general');
    expect(store.state.sanchor).toBe('embedding-model');
    expect(store.history.entries.at(-1).loc.stab).toBe('general');
    store.back();
    expect(store.state.stab).toBe('databases');
  });

  it('renders the table columns, the muted mono path, a right-aligned size and the actions menu', async () => {
    installBridge([baseRow({ statsLoaded: true, snapshotCount: 3, lastRunFinishedAt: '2026-11-19T12:00:00.000Z', state: 'current' })]);
    stats.mockResolvedValue({ ok: true, database: baseRow({ statsLoaded: true }) });
    await mountTab();
    expect(wrapper.findAll('[data-sort]').map((h) => h.text().trim())).toEqual([
      'Repository', 'Size', 'Snapshots', 'Last analysed', 'State',
    ]);
    expect(wrapper.get('[data-db-name]').text()).toBe('LibreChat');
    const path = wrapper.get('[data-db-path]');
    expect(path.text()).toBe('C:\\dev\\LibreChat');
    expect(path.attributes('style')).toMatch(/font-family:\s*var\(--font-mono\)/);
    expect(path.attributes('style')).toMatch(/color:\s*var\(--om-text-muted\)/);
    expect(wrapper.get('[data-db-size]').attributes('style')).toMatch(/text-align:\s*right/);
    expect(wrapper.get('[data-sort=size]').attributes('style')).toMatch(/text-align:\s*right/);
    expect(wrapper.get('[data-db-actions] .mdi-dots-vertical').exists()).toBe(true);
  });

  it('shows Open, Analysing with a spinner, a yellow orphan badge and a muted-red missing folder', async () => {
    const orphanId = id('c');
    const runningId = id('b');
    const rows = [
      baseRow({ repoId: id('a'), name: 'LibreChat', isOpen: true, statsLoaded: true, state: 'current', snapshotCount: 3, lastRunFinishedAt: '2026-11-19T12:00:00.000Z' }),
      baseRow({ repoId: runningId, name: 'herdr', isRunning: true, sizeBytes: 325 * MIB, statsLoaded: true, state: 'current', snapshotCount: 1, lastRunFinishedAt: '2026-11-22T12:00:00.000Z' }),
      baseRow({
        repoId: orphanId,
        name: 'jefffinance',
        path: 'C:\\dev\\build\\jefffinance',
        tracked: false,
        folderExists: false,
        sizeBytes: 28 * MIB,
        statsLoaded: true,
        state: 'current',
        snapshotCount: 2,
        lastRunFinishedAt: '2026-11-20T12:00:00.000Z',
      }),
    ];
    installBridge(rows);
    await mountTab();
    const open = wrapper.get(`[data-repo-id="${id('a')}"] [data-db-badge=open]`);
    expect(open.text()).toBe('Open');
    const analysing = wrapper.get(`[data-repo-id="${runningId}"] [data-db-badge=analysing]`);
    expect(analysing.text()).toContain('Analysing');
    expect(analysing.find('.mdi-loading.mdi-spin').exists()).toBe(true);
    const orphan = wrapper.get(`[data-repo-id="${orphanId}"] [data-db-badge=orphan]`);
    expect(orphan.text()).toBe('Not in recent list');
    expect(orphan.attributes('data-tone')).toBe('yellow');
    expect(orphan.classes()).toContain('om-tone-yellow');
    const missing = wrapper.get(`[data-repo-id="${orphanId}"] [data-db-badge=missing]`);
    expect(missing.text()).toBe('Folder missing');
    expect(missing.attributes('data-tone')).toBe('muted-red');
    expect(missing.attributes('style')).toMatch(/color:\s*var\(--om-danger\)/);
    expect(wrapper.get(`[data-repo-id="${orphanId}"] [data-db-path]`).text()).toBe('C:\\dev\\build\\jefffinance (old path)');
  });

  it('renders state text with muted, info and danger tones and a tooltip for why', async () => {
    const rows = [
      baseRow({ repoId: id('a'), name: 'current-repo', statsLoaded: true, state: 'current', snapshotCount: 1, lastRunFinishedAt: '2026-11-22T12:00:00.000Z', sizeBytes: 10 * MIB }),
      baseRow({
        repoId: id('b'), name: 'migrate-repo', statsLoaded: true, state: 'migrates_on_open',
        reason: { kind: 'schema', from: 12, to: 20 }, snapshotCount: 1, lastRunFinishedAt: '2026-11-22T12:00:00.000Z', sizeBytes: 20 * MIB,
      }),
      baseRow({
        repoId: id('c'), name: 'rebuild-repo', statsLoaded: true, state: 'rebuilds_on_next_run',
        reason: { kind: 'extractor', from: 16, to: 20 }, snapshotCount: 1, lastRunFinishedAt: '2026-11-22T12:00:00.000Z', sizeBytes: 30 * MIB,
      }),
      baseRow({
        repoId: id('d'), name: 'bad-repo', statsLoaded: true, state: 'unreadable', error: 'file is not a database',
        snapshotCount: null, lastRunFinishedAt: null, sizeBytes: 40 * MIB,
      }),
    ];
    installBridge(rows);
    await mountTab();
    const stateOf = (repoId) => wrapper.get(`[data-repo-id="${repoId}"] [data-db-state]`);
    expect(stateOf(id('a')).text()).toBe('Current');
    expect(stateOf(id('a')).attributes('data-tone')).toBe('muted');
    expect(stateOf(id('a')).attributes('title')).toBeUndefined();
    expect(stateOf(id('b')).text()).toBe('Migrates on open');
    expect(stateOf(id('b')).attributes('data-tone')).toBe('info');
    expect(stateOf(id('b')).attributes('title')).toBe('schema updated from 12 to 20');
    expect(stateOf(id('c')).text()).toBe('Rebuilds on next run');
    expect(stateOf(id('c')).attributes('data-tone')).toBe('info');
    expect(stateOf(id('c')).attributes('title')).toBe('extractor updated from 16 to 20');
    expect(stateOf(id('d')).text()).toBe('Unreadable');
    expect(stateOf(id('d')).attributes('data-tone')).toBe('danger');
  });

  it('sorts largest first and reorders when a column header is clicked', async () => {
    const rows = [
      baseRow({ repoId: id('b'), name: 'herdr', sizeBytes: 50 * MIB, statsLoaded: true, snapshotCount: 1, state: 'current', lastRunFinishedAt: '2026-11-01T00:00:00.000Z' }),
      baseRow({ repoId: id('a'), name: 'LibreChat', sizeBytes: 100 * MIB, statsLoaded: true, snapshotCount: 3, state: 'current', lastRunFinishedAt: '2026-11-20T00:00:00.000Z' }),
      baseRow({ repoId: id('c'), name: 'star-job-search', sizeBytes: 10 * MIB, statsLoaded: true, snapshotCount: 2, state: 'current', lastRunFinishedAt: '2026-11-10T00:00:00.000Z' }),
    ];
    installBridge(rows);
    await mountTab();
    expect(rowIds()).toEqual([id('a'), id('b'), id('c')]);
    expect(wrapper.get('[data-sort=size]').attributes('aria-sort')).toBe('descending');

    await wrapper.get('[data-sort=size]').trigger('click');
    expect(rowIds()).toEqual([id('c'), id('b'), id('a')]);
    expect(wrapper.get('[data-sort=size]').attributes('aria-sort')).toBe('ascending');

    await wrapper.get('[data-sort=repository]').trigger('click');
    expect(rowIds()).toEqual([id('b'), id('a'), id('c')]);
    expect(wrapper.get('[data-sort=repository]').attributes('aria-sort')).toBe('ascending');
  });
});
