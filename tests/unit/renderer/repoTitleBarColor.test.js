// @vitest-environment happy-dom
// REPSET-004 (epic 33 FR-191): the title bar colour is saved per repository.
// Repository Settings → APPEARANCE shows the swatches (SETTINGS_SWATCHES) plus
// "none" with the Settings ring style; a pick saves titleBarColor through the
// REPSET-001 IPC (settings.setRepoPreferences) and tints the title bar at once.
// insightStore's tbColor follows the open repo's titleBarColor on open, on a
// switch and after a restart. Settings → Appearance keeps Theme only. The
// sidebar switcher and the Welcome recent list show an 8px dot in each repo's
// colour; a repo without a colour shows none.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import WelcomeView from '../../../src/renderer/views/WelcomeView.vue';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { SETTINGS_SWATCHES } from '../../../src/shared/settings/titleBarSwatches.js';

const NOW_S = Math.floor(Date.now() / 1000);
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };
const BETA = { path: 'D:\\work\\beta', repoId: 'rb', name: 'beta', headSha: 'bbbbbbb2222', branch: 'dev' };
const RECENTS = [
  { repoId: 'ra', path: ALPHA.path, displayName: 'alpha', lastOpenedAt: NOW_S - 60, lastAnalysedAt: NOW_S - 3600 },
  { repoId: 'rb', path: BETA.path, displayName: 'beta', lastOpenedAt: NOW_S - 600, lastAnalysedAt: NOW_S - 86400 },
];
const RED = SETTINGS_SWATCHES[0];
const TEAL = SETTINGS_SWATCHES[5];
const RING = '0 0 0 2px var(--om-card), 0 0 0 4px var(--om-text-strong)';

/** A bridge whose repo preferences live in `prefs` (repoId → titleBarColor). */
function makeBridge(prefs = { ra: RED, rb: null }) {
  const stored = { ...prefs };
  const full = (id) => ({ titleBarColor: stored[id] ?? null, historyRange: '12', secretScan: true });
  return {
    stored,
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openPath: vi.fn(async (p) => ({ ok: true, status: 'ready', repo: p === BETA.path ? BETA : ALPHA, run: { runId: 1, status: 'done' } })),
      openDialog: vi.fn(async () => ({ ok: false, reason: 'cancelled' })),
      refresh: vi.fn(),
      info: vi.fn(async () => null),
      score: vi.fn(async () => null),
    },
    recents: { list: vi.fn(async () => RECENTS), remove: vi.fn(async (id) => ({ ok: true, recents: RECENTS.filter((r) => r.repoId !== id) })) },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      repoPreferences: vi.fn(async (id) => (id ? full(id) : null)),
      setRepoPreferences: vi.fn(async (id, patch) => {
        stored[id] = patch.titleBarColor;
        return { ok: true, preferences: full(id) };
      }),
      currentRepoPreferences: vi.fn(async () => null),
    },
  };
}

const opened = (repo) => ({ ok: true, status: 'ready', repo, run: { runId: 1, status: 'done' } });
const MOUNT = (pinia) => ({ global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });

let pinia;
let wrappers = [];
const track = (w) => (wrappers.push(w), w);

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  for (const w of wrappers) w.unmount();
  wrappers = [];
  delete window.insight;
});

async function openRepo(repo) {
  await useRepoStore().setOpened(opened(repo));
  await flushPromises();
}

async function mountRepoSettings(repo = ALPHA) {
  await openRepo(repo);
  useInsightStore().openRepoSettings();
  const w = track(mount(RepoSettingsView, MOUNT(pinia)));
  await flushPromises();
  return w;
}

const titleBarStyle = (tb) => tb.find('.app-drag').attributes('style');
/**
 * The title bar's background colour. happy-dom keeps a hex set after a var()
 * background shorthand only in style.backgroundColor, so read that first.
 */
const titleBarBg = (tb) => {
  const el = tb.find('.app-drag').element;
  return el.style.backgroundColor || el.style.background;
};

describe('Repository Settings → Appearance title bar colour (REPSET-004)', () => {
  it('shows every SETTINGS_SWATCHES colour plus "none", with the Settings ring on the saved one', async () => {
    window.insight = makeBridge();
    const w = await mountRepoSettings();
    const card = w.find('[data-repo-settings-section="appearance"]');
    const swatches = card.findAll('[data-tb-swatch]');
    expect(swatches.map((s) => s.attributes('data-tb-swatch'))).toEqual([...SETTINGS_SWATCHES]);
    const none = card.find('[data-tb-swatch-none]');
    expect(none.exists()).toBe(true);
    const red = card.find(`[data-tb-swatch="${RED}"]`);
    expect(red.attributes('style')).toContain(RING);
    expect(red.attributes('style')).toContain('26px');
    expect(none.attributes('style')).not.toContain(RING);
    expect(card.find(`[data-tb-swatch="${TEAL}"]`).attributes('style')).not.toContain(RING);
  });

  it('"none" carries the ring for a repo without a colour', async () => {
    window.insight = makeBridge({ ra: null, rb: null });
    const w = await mountRepoSettings();
    expect(w.find('[data-tb-swatch-none]').attributes('style')).toContain(RING);
  });

  it('choosing a swatch saves titleBarColor for the open repo and tints the title bar at once (.2s)', async () => {
    window.insight = makeBridge();
    const w = await mountRepoSettings();
    const tb = track(mount(TitleBar, MOUNT(pinia)));
    await flushPromises();
    expect(titleBarStyle(tb)).toContain('transition: background-color .2s');
    await w.find(`[data-tb-swatch="${TEAL}"]`).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setRepoPreferences).toHaveBeenCalledWith('ra', { titleBarColor: TEAL });
    expect(useInsightStore().state.tbColor).toBe(TEAL);
    expect(w.find(`[data-tb-swatch="${TEAL}"]`).attributes('style')).toContain(RING);
    expect(titleBarBg(tb)).toMatch(/^(#0097a7|rgb\(0, 151, 167\))$/);
  });

  it('"none" saves null and gives the default title bar', async () => {
    window.insight = makeBridge();
    const w = await mountRepoSettings();
    const tb = track(mount(TitleBar, MOUNT(pinia)));
    await w.find('[data-tb-swatch-none]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setRepoPreferences).toHaveBeenCalledWith('ra', { titleBarColor: null });
    expect(useInsightStore().state.tbColor).toBeNull();
    expect(titleBarStyle(tb)).toContain('var(--om-titlebar)');
  });

  it('a rejected save leaves the title bar unchanged', async () => {
    window.insight = makeBridge();
    window.insight.settings.setRepoPreferences = vi.fn(async () => ({ ok: false, message: 'nope' }));
    const w = await mountRepoSettings();
    await w.find(`[data-tb-swatch="${TEAL}"]`).trigger('click');
    await flushPromises();
    expect(useInsightStore().state.tbColor).toBe(RED);
  });
});

describe('tbColor follows the open repo (REPSET-004)', () => {
  it('is applied on open', async () => {
    window.insight = makeBridge();
    await openRepo(ALPHA);
    expect(window.insight.settings.repoPreferences).toHaveBeenCalledWith('ra');
    expect(useInsightStore().state.tbColor).toBe(RED);
  });

  it('switching between two repos with different colours switches the title bar', async () => {
    window.insight = makeBridge({ ra: RED, rb: TEAL });
    const tb = track(mount(TitleBar, MOUNT(pinia)));
    await openRepo(ALPHA);
    expect(useInsightStore().state.tbColor).toBe(RED);
    expect(titleBarBg(tb)).toMatch(/^(#d32f2f|rgb\(211, 47, 47\))$/);
    await openRepo(BETA);
    expect(useInsightStore().state.tbColor).toBe(TEAL);
    expect(titleBarBg(tb)).toMatch(/^(#0097a7|rgb\(0, 151, 167\))$/);
    await openRepo(ALPHA);
    expect(useInsightStore().state.tbColor).toBe(RED);
  });

  it('a repo with no colour ("none") gives the default title bar after a coloured one', async () => {
    window.insight = makeBridge({ ra: RED, rb: null });
    const tb = track(mount(TitleBar, MOUNT(pinia)));
    await openRepo(ALPHA);
    await openRepo(BETA);
    expect(useInsightStore().state.tbColor).toBeNull();
    expect(titleBarStyle(tb)).toContain('var(--om-titlebar)');
  });

  it('a colour saved for one repo stays with it: switching away and back restores each', async () => {
    window.insight = makeBridge({ ra: null, rb: null });
    const w = await mountRepoSettings(ALPHA);
    await w.find(`[data-tb-swatch="${TEAL}"]`).trigger('click');
    await flushPromises();
    await openRepo(BETA);
    expect(useInsightStore().state.tbColor).toBeNull();
    await openRepo(ALPHA);
    expect(useInsightStore().state.tbColor).toBe(TEAL);
  });

  it('survives an app restart: a fresh renderer re-applies the saved colour on open', async () => {
    const bridge = makeBridge({ ra: null, rb: null });
    window.insight = bridge;
    const w = await mountRepoSettings(ALPHA);
    await w.find(`[data-tb-swatch="${RED}"]`).trigger('click');
    await flushPromises();
    // Restart: new stores, same main-side storage.
    pinia = createPinia();
    setActivePinia(pinia);
    expect(useInsightStore().state.tbColor).toBeUndefined();
    await openRepo(ALPHA);
    expect(useInsightStore().state.tbColor).toBe(RED);
  });

  it('removing the open repo from recents resets the title bar', async () => {
    window.insight = makeBridge();
    await openRepo(ALPHA);
    await useRepoStore().remove('ra');
    expect(useInsightStore().state.tbColor).toBeNull();
  });
});

describe('Settings → Appearance keeps Theme only (REPSET-004)', () => {
  it('has no title bar colour control; Theme stays', async () => {
    window.insight = makeBridge();
    await openRepo(ALPHA);
    useInsightStore().go('settings');
    const w = track(mount(SettingsView, MOUNT(pinia)));
    await flushPromises();
    expect(w.text()).not.toContain('Title Bar Color');
    expect(w.find('[data-tb-swatch]').exists()).toBe(false);
    expect(w.find('[data-tb-swatch-none]').exists()).toBe(false);
    for (const c of SETTINGS_SWATCHES) expect(w.find(`button[title="${c}"]`).exists()).toBe(false);
    expect(w.text()).toContain('Appearance');
    expect(w.text()).toContain('Theme');
  });
});

describe('repo colour dots (REPSET-004)', () => {
  it('the sidebar switcher shows an 8px dot in each repo\'s colour left of its name, none without a colour', async () => {
    window.insight = makeBridge({ ra: RED, rb: null });
    await openRepo(ALPHA);
    useInsightStore().go('inventory');
    const w = track(mount(AppSidebar, { attachTo: document.body, global: { plugins: [pinia] } }));
    await flushPromises();
    await w.find('[data-sidebar-repo]').trigger('click');
    await flushPromises();
    const rows = w.findAll('[data-switcher-recent]');
    const alpha = rows.find((r) => r.text().includes('alpha'));
    const beta = rows.find((r) => r.text().includes('beta'));
    const dot = alpha.find('[data-repo-dot]');
    expect(dot.exists()).toBe(true);
    const style = dot.attributes('style');
    expect(style).toContain('width: 8px');
    expect(style).toContain('height: 8px');
    expect(style).toContain('border-radius: 50%');
    expect(style).toMatch(/background: (#d32f2f|rgb\(211, 47, 47\))/);
    // Left of the name: the dot comes right before the name in the same row.
    const nameRow = dot.element.parentElement;
    expect(nameRow.textContent).toContain('alpha');
    expect(dot.element.nextElementSibling.textContent).toBe('alpha');
    expect(beta.find('[data-repo-dot]').exists()).toBe(false);
  });

  it('the switcher dot follows a colour change', async () => {
    window.insight = makeBridge({ ra: null, rb: null });
    const rs = await mountRepoSettings(ALPHA);
    await rs.find(`[data-tb-swatch="${TEAL}"]`).trigger('click');
    await flushPromises();
    useInsightStore().go('inventory');
    const w = track(mount(AppSidebar, { attachTo: document.body, global: { plugins: [pinia] } }));
    await w.find('[data-sidebar-repo]').trigger('click');
    await flushPromises();
    const alpha = w.findAll('[data-switcher-recent]').find((r) => r.text().includes('alpha'));
    expect(alpha.find('[data-repo-dot]').attributes('style')).toMatch(/background: (#0097a7|rgb\(0, 151, 167\))/);
  });

  it('the Welcome recent list shows the same dot, none without a colour', async () => {
    window.insight = makeBridge({ ra: null, rb: TEAL });
    const w = track(mount(WelcomeView, MOUNT(pinia)));
    await flushPromises();
    const rows = w.findAll('[data-recent]');
    const alpha = rows.find((r) => r.text().includes('alpha'));
    const beta = rows.find((r) => r.text().includes('beta'));
    expect(alpha.find('[data-repo-dot]').exists()).toBe(false);
    const dot = beta.find('[data-repo-dot]');
    expect(dot.exists()).toBe(true);
    const style = dot.attributes('style');
    expect(style).toContain('width: 8px');
    expect(style).toContain('height: 8px');
    expect(style).toContain('border-radius: 50%');
    expect(style).toMatch(/background: (#0097a7|rgb\(0, 151, 167\))/);
    expect(dot.element.nextElementSibling.textContent).toBe('beta');
  });
});
