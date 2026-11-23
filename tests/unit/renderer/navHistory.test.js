// NAV-001 (epic 23 FR-156, FR-157): navigation history in the insight store.
// go() records entries with each screen's location state; back() / forward()
// restore them under browser rules; history is per repo and session.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPinia } from 'pinia';

vi.mock('../../../src/renderer/data/insightData.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getRepoInfo: vi.fn(async () => null),
  getHealthScore: vi.fn(async () => null),
  getChangeSummary: vi.fn(async () => null),
  listRecents: vi.fn(async () => []),
  removeRecent: vi.fn(async () => ({ ok: true, recents: [] })),
}));

const { useInsightStore } = await import('../../../src/renderer/stores/insightStore.js');
const { useRepoStore } = await import('../../../src/renderer/stores/repoStore.js');
const { LOCATION_KEYS, TRANSIENT_KEYS, HISTORY_LIMIT } = await import('../../../src/renderer/stores/navHistory.js');

/** A store already on Overview with a fresh history (as after opening a repo). */
function fresh() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('welcome');
  store.clearHistory();
  store.go('overview');
  return { pinia, store };
}

/** Screen ids the app shell renders (App.vue's VIEWS map). */
function screenIds() {
  const src = readFileSync(fileURLToPath(new URL('../../../src/renderer/App.vue', import.meta.url)), 'utf8');
  const block = src.match(/const VIEWS = \{([\s\S]*?)\};/)[1];
  return [...block.matchAll(/'?([\w-]+)'?:\s*\w+View/g)].map((m) => m[1]);
}

afterEach(() => vi.clearAllMocks());

describe('LOCATION_KEYS', () => {
  it('has an entry for every screen id the app renders', () => {
    const ids = screenIds();
    expect(ids.length).toBeGreaterThanOrEqual(15);
    for (const id of ids) expect(Array.isArray(LOCATION_KEYS[id]), id).toBe(true);
  });

  it('Repository Settings is a screen location, not a transient panel key (REPSET-003)', () => {
    expect(screenIds()).toContain('repo-settings');
    expect(LOCATION_KEYS['repo-settings']).toEqual([]);
    expect(TRANSIENT_KEYS).not.toContain('rset');
  });

  it('lists the location keys named by the epic', () => {
    expect(LOCATION_KEYS.hotspots).toEqual(expect.arrayContaining(['sel', 'metric', 'explain']));
    expect(LOCATION_KEYS.file).toEqual(expect.arrayContaining(['fsel', 'ftab', 'fhl']));
    expect(LOCATION_KEYS.architecture).toEqual(expect.arrayContaining(['arch', 'node', 'c4sel']));
    expect(LOCATION_KEYS.diagrams).toEqual(expect.arrayContaining(['diagram', 'dtab', 'dgOpen']));
    expect(LOCATION_KEYS.deps).toEqual(expect.arrayContaining(['depTab', 'depQ', 'depFilter', 'sortKey', 'sortDir']));
    expect(LOCATION_KEYS.history).toEqual(expect.arrayContaining(['gsel', 'gfocus']));
    expect(LOCATION_KEYS.complexity).toEqual(expect.arrayContaining(['cxSel', 'cxF']));
    expect(LOCATION_KEYS.quality).toEqual(expect.arrayContaining(['qtab']));
    expect(LOCATION_KEYS.security).toEqual(expect.arrayContaining(['secSel', 'secF']));
  });

  it('never includes one-shot or transient keys', () => {
    for (const k of ['askPrefill', 'toast', 'toastAction', 'pal', 'exportOpen', 'copied']) {
      expect(TRANSIENT_KEYS).toContain(k);
    }
    for (const keys of Object.values(LOCATION_KEYS)) {
      for (const k of TRANSIENT_KEYS) expect(keys).not.toContain(k);
    }
  });
});

describe('navigation history', () => {
  it('go() records an entry and exposes canBack / backScreen', () => {
    const { store } = fresh();
    expect(store.canBack).toBe(false);
    store.go('hotspots');
    expect(store.canBack).toBe(true);
    expect(store.backScreen).toBe('overview');
    expect(store.canForward).toBe(false);
    expect(store.forwardScreen).toBe(null);
  });

  it('Back restores the selection, metric and explain state the screen had when left', () => {
    const { store } = fresh();
    store.go('hotspots');
    store.setState({ sel: 'src/a.js', metric: 'churn', explain: 'done' });
    store.openFileAt('src/b.js', 3, 9);
    store.setState({ ftab: 'history' });
    store.go('architecture', { node: 'src/lib' });

    store.back();
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/b.js');
    expect(store.state.ftab).toBe('history');
    store.back();
    expect(store.scr).toBe('hotspots');
    expect(store.state.sel).toBe('src/a.js');
    expect(store.state.metric).toBe('churn');
    expect(store.state.explain).toBe('done');

    expect(store.canForward).toBe(true);
    expect(store.forwardScreen).toBe('file');
    store.forward();
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/b.js');
    expect(store.state.ftab).toBe('history');
  });

  it('back() and forward() add no entries', () => {
    const { store } = fresh();
    store.go('hotspots');
    store.go('deps');
    const n = store.history.entries.length;
    store.back();
    store.back();
    store.forward();
    expect(store.history.entries.length).toBe(n);
    expect(store.scr).toBe('hotspots');
    expect(store.backScreen).toBe('overview');
    expect(store.forwardScreen).toBe('deps');
  });

  it('back() and forward() do nothing at the ends', () => {
    const { store } = fresh();
    store.back();
    expect(store.scr).toBe('overview');
    store.forward();
    expect(store.scr).toBe('overview');
  });

  it('a new go() after back() drops the forward entries', () => {
    const { store } = fresh();
    store.go('hotspots');
    store.go('deps');
    store.back();
    store.back();
    store.go('quality');
    expect(store.canForward).toBe(false);
    expect(store.history.entries.map((e) => e.screen)).toEqual(['overview', 'quality']);
  });

  it('go() to the identical location adds no entry', () => {
    const { store } = fresh();
    store.go('deps', { depQ: 'vue' });
    const n = store.history.entries.length;
    store.go('deps', { depQ: 'vue' });
    store.go('deps');
    expect(store.history.entries.length).toBe(n);
    store.go('deps', { depQ: 'pinia' });
    expect(store.history.entries.length).toBe(n + 1);
  });

  it('keeps at most 50 entries, dropping the oldest', () => {
    const { store } = fresh();
    for (let i = 0; i < 60; i++) store.go('deps', { depQ: 'p' + i });
    expect(HISTORY_LIMIT).toBe(50);
    expect(store.history.entries.length).toBe(50);
    expect(store.history.entries[0].loc.depQ).toBe('p10');
    expect(store.history.entries[49].loc.depQ).toBe('p59');
    expect(store.history.index).toBe(49);
  });

  it('restoring bumps navKey so the view remounts, on every screen', () => {
    const { store } = fresh();
    for (const id of screenIds().filter((s) => s !== 'welcome')) {
      store.go(id);
      const k = store.navKey;
      store.back();
      expect(store.navKey).not.toBe(k);
      store.forward();
      expect(store.scr).toBe(id);
    }
  });

  it('never stores or replays askPrefill, toast or panels', () => {
    const { store } = fresh();
    store.askAbout('src/a.js');
    expect(store.state.askPrefill).not.toBe(null);
    store.setState({ askPrefill: null });
    store.go('hotspots');
    store.toast('hello');
    store.setState({ pal: true, exportOpen: true });
    for (const e of store.history.entries) {
      for (const k of TRANSIENT_KEYS) expect(e.loc).not.toHaveProperty(k);
    }
    store.back();
    expect(store.scr).toBe('ask');
    expect(store.state.askPrefill).toBe(null);
    expect(store.state.pal).toBe(false);
    expect(store.state.exportOpen).toBe(false);
  });

  it('back() to Ask clears a prefill that was never consumed', () => {
    const { store } = fresh();
    store.askAbout('src/a.js');
    store.go('hotspots');
    store.setState({ askPrefill: { question: 'stale', path: 'x', key: 99 } });
    store.back();
    expect(store.state.askPrefill).toBe(null);
  });

  it('going to Welcome clears history', () => {
    const { store } = fresh();
    store.go('hotspots');
    store.go('deps');
    store.go('welcome');
    expect(store.canBack).toBe(false);
    expect(store.canForward).toBe(false);
    expect(store.history.entries.length).toBe(1);
  });

  it('opening a repo clears history', async () => {
    const { pinia, store } = fresh();
    const repo = useRepoStore(pinia);
    await repo.setOpened({ ok: true, status: 'ready', repo: { repoId: 'r1', path: '/a' }, run: null });
    store.go('hotspots');
    store.go('deps');
    expect(store.canBack).toBe(true);
    await repo.setOpened({ ok: true, status: 'ready', repo: { repoId: 'r2', path: '/b' }, run: null });
    expect(store.scr).toBe('overview');
    expect(store.canBack).toBe(false);
    expect(store.history.entries.map((e) => e.screen)).toEqual(['overview']);
  });

  it('closing the open repo clears history', async () => {
    const { pinia, store } = fresh();
    const repo = useRepoStore(pinia);
    await repo.setOpened({ ok: true, status: 'ready', repo: { repoId: 'r1', path: '/a' }, run: null });
    store.go('hotspots');
    await repo.remove('r1');
    expect(store.canBack).toBe(false);
    expect(store.canForward).toBe(false);
  });
});
