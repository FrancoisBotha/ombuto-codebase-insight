// @vitest-environment happy-dom
// OVHS-007 (epic 5 FR-150): the Repository Settings "Risks" section with the
// switch "Count single-owner files as risks". In automatic mode it shows the
// effective value and why (from the overview's ownershipRisks status: the
// analysed history's author count); once overridden it offers "Reset to
// automatic". A change saves for the open repo (settings.setOwnershipRisks)
// and offers "Re-analyse now" — the toast and in-panel notice used for an
// exclusion change, which run the ⌘R refresh flow (Indexing).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsPanel from '../../../src/renderer/components/shell/RepoSettingsPanel.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

/** The overview's ownershipRisks status for a snapshot reported with `counted` and `authorCount` authors. */
const status = ({ counted, setting = 'auto', authorCount }) => ({
  counted, setting, fromAuto: setting === 'auto', pending: false, authorCount, reason: 'x',
});

function makeBridge({ setting = 'auto', counted = false, authorCount = 1, overview = true } = {}) {
  const saved = { setting };
  return {
    saved,
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: {
      summary: vi.fn(async () => (overview ? { available: true, ownershipRisks: status({ counted, setting: saved.setting, authorCount }) } : { available: false, ownershipRisks: null })),
    },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      setExclusions: vi.fn(),
      ownershipRisks: vi.fn(async () => saved.setting),
      setOwnershipRisks: vi.fn(async (value) => {
        saved.setting = value;
        return { ok: true, setting: value };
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
  return wrapper;
}

const section = (w) => w.find('[data-ownership-risks]');
const toggle = (w) => w.find('[data-ownership-toggle]');
const note = (w) => w.find('[data-ownership-note]');

describe('Repository Settings → Risks: Count single-owner files as risks (OVHS-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('has a Risks section with the switch and a one-line explanation', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(section(w).exists()).toBe(true);
    expect(section(w).text()).toContain('Risks');
    expect(section(w).text()).toContain('Count single-owner files as risks');
    expect(toggle(w).attributes('role')).toBe('switch');
    const help = w.find('[data-ownership-help]');
    expect(help.exists()).toBe(true);
    expect(help.text().length).toBeGreaterThan(20);
    expect(help.text()).not.toContain('\n');
  });

  it('auto off: one author shows the switch off with "Off: this repository has one author" and no reset link', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: false, authorCount: 1 });
    const w = await mountPanel();
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    expect(note(w).text()).toContain('Automatic');
    expect(note(w).text()).toContain('Off: this repository has one author');
    expect(w.find('[data-ownership-reset]').exists()).toBe(false);
  });

  it('auto on: several authors show the switch on with the author count and no reset link', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: true, authorCount: 4 });
    const w = await mountPanel();
    expect(toggle(w).attributes('aria-checked')).toBe('true');
    expect(note(w).text()).toContain('Automatic');
    expect(note(w).text()).toContain('On: this repository has 4 authors');
    expect(w.find('[data-ownership-reset]').exists()).toBe(false);
  });

  it('overridden: shows the stored value, says it is overridden and offers "Reset to automatic"', async () => {
    window.insight = makeBridge({ setting: true, counted: true, authorCount: 1 });
    const w = await mountPanel();
    expect(toggle(w).attributes('aria-checked')).toBe('true');
    expect(note(w).text()).toContain('Overridden');
    expect(note(w).text()).not.toContain('Automatic:');
    expect(w.find('[data-ownership-reset]').text()).toBe('Reset to automatic');
  });

  it('changing the switch saves the override for the open repo and offers "Re-analyse now" (toast and notice)', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: false, authorCount: 1 });
    const w = await mountPanel();
    expect(w.find('[data-ownership-pending]').exists()).toBe(false);
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setOwnershipRisks).toHaveBeenCalledWith(true);
    expect(toggle(w).attributes('aria-checked')).toBe('true');
    expect(w.find('[data-ownership-reset]').exists()).toBe(true);
    // Same flow as an exclusion change: a toast with the action, and the in-panel notice.
    const store = useInsightStore();
    expect(store.state.toast).toMatch(/re-analyse to apply/i);
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
    expect(w.find('[data-ownership-pending]').text()).toContain('Changes apply after re-analysis');
    expect(w.find('[data-ownership-reanalyse]').text()).toContain('Re-analyse now');
  });

  it('"Re-analyse now" runs the refresh flow and goes to Indexing', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: true, authorCount: 3 });
    const w = await mountPanel();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setOwnershipRisks).toHaveBeenCalledWith(false);
    await w.find('[data-ownership-reanalyse]').trigger('click');
    await flushPromises();
    expect(window.insight.repo.refresh).toHaveBeenCalledTimes(1);
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('the toast action also runs the refresh flow', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: true, authorCount: 3 });
    const w = await mountPanel();
    await toggle(w).trigger('click');
    await flushPromises();
    await useInsightStore().state.toastAction.run();
    await flushPromises();
    expect(window.insight.repo.refresh).toHaveBeenCalledTimes(1);
  });

  it('"Reset to automatic" saves auto; back at the analysed value there is nothing to re-analyse', async () => {
    window.insight = makeBridge({ setting: true, counted: false, authorCount: 1 });
    const w = await mountPanel();
    // Overridden on, snapshot reported off: pending until re-analysed.
    expect(w.find('[data-ownership-pending]').exists()).toBe(true);
    await w.find('[data-ownership-reset]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.setOwnershipRisks).toHaveBeenCalledWith('auto');
    expect(note(w).text()).toContain('Off: this repository has one author');
    expect(w.find('[data-ownership-reset]').exists()).toBe(false);
    expect(w.find('[data-ownership-pending]').exists()).toBe(false);
  });

  it('shows main\'s message when the save is rejected and keeps the old value', async () => {
    window.insight = makeBridge({ setting: 'auto', counted: false, authorCount: 1 });
    window.insight.settings.setOwnershipRisks = vi.fn(async () => ({ ok: false, message: 'Could not write the setting.' }));
    const w = await mountPanel();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(w.find('[data-ownership-error]').text()).toBe('Could not write the setting.');
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    expect(w.find('[data-ownership-pending]').exists()).toBe(false);
  });

  it('before the first analysis automatic mode says it is decided from the authors at the next analysis', async () => {
    window.insight = makeBridge({ overview: false });
    const w = await mountPanel();
    expect(note(w).text()).toContain('Automatic');
    expect(note(w).text()).toMatch(/next analysis/i);
  });
});
