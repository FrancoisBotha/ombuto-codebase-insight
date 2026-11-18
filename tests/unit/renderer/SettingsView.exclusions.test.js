// @vitest-environment happy-dom
// EXCL-005 (epic 15 FR-096): Settings → Analysis → Ignored Paths shows and
// edits the open repo's real exclusions through the data seam
// (getExclusions / setExclusions), flags pending changes with "Re-analyse
// now" (the ⌘R refresh flow → Indexing), and is disabled with no repo open.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };
const HELP = 'Folders end with /, for example .ombutocode/. A pattern without / matches file names anywhere, for example *.min.js. .gitignore is always respected.';

function makeBridge(state = { patterns: ['.ombutocode/', '*.min.js'], applied: ['.ombutocode/', '*.min.js'], excludedFiles: 12, pending: false }) {
  return {
    repo: {
      refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })),
      info: vi.fn(async () => null),
    },
    settings: {
      exclusions: vi.fn(async () => state),
      setExclusions: vi.fn(async (patterns) => ({ ok: true, patterns, pending: true })),
    },
  };
}

let pinia;
let wrapper;

async function mountSettings({ repo = ALPHA } = {}) {
  if (repo) useRepoStore().repo = repo;
  useInsightStore().go('settings');
  wrapper = mount(SettingsView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

const chips = (w) => w.findAll('[data-ignored-chip]').map((c) => c.text().trim());
const input = (w) => w.find('[data-ignored-input]');

async function typeAndEnter(w, value) {
  const el = input(w);
  await el.setValue(value);
  await el.trigger('keydown', { key: 'Enter' });
  await flushPromises();
}

describe('Settings → Analysis → Ignored Paths (EXCL-005)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('drops the prototype sample globs from insightStore defaults', () => {
    expect(useInsightStore().state.ignored).toBeUndefined();
  });

  it('loads the open repo\'s saved patterns from getExclusions()', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    expect(window.insight.settings.exclusions).toHaveBeenCalled();
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
    expect(w.text()).not.toContain('node_modules/');
  });

  it('shows an empty list for a repo with no exclusions', async () => {
    window.insight = makeBridge({ patterns: [], applied: [], excludedFiles: 0, pending: false });
    const w = await mountSettings();
    expect(chips(w)).toEqual([]);
    expect(input(w).attributes('disabled')).toBeUndefined();
  });

  it('shows the helper text under the input', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    expect(w.find('[data-ignored-help]').text()).toBe(HELP);
  });

  it('typing a pattern and pressing ⏎ saves it through setExclusions()', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    await typeAndEnter(w, 'tools\\legacy/');
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['.ombutocode/', '*.min.js', 'tools/legacy/']);
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js', 'tools/legacy/']);
    expect(input(w).element.value).toBe('');
    expect(w.find('[data-ignored-error]').exists()).toBe(false);
  });

  it('keeps an invalid pattern in the input with the validation message beneath it', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    await typeAndEnter(w, '../outside/');
    expect(window.insight.settings.setExclusions).not.toHaveBeenCalled();
    expect(input(w).element.value).toBe('../outside/');
    expect(w.find('[data-ignored-error]').text()).toContain('contains ".."');
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
  });

  it('keeps the pattern in the input with main\'s message when the save is rejected', async () => {
    window.insight = makeBridge();
    window.insight.settings.setExclusions = vi.fn(async () => ({ ok: false, message: 'Could not write the exclusions.' }));
    const w = await mountSettings();
    await typeAndEnter(w, 'vendor/');
    expect(input(w).element.value).toBe('vendor/');
    expect(w.find('[data-ignored-error]').text()).toBe('Could not write the exclusions.');
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
  });

  it('× on a chip removes the pattern and saves', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    await w.findAll('[data-ignored-remove]')[0].trigger('click');
    await flushPromises();
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['*.min.js']);
    expect(chips(w)).toEqual(['*.min.js']);
  });

  it('shows no pending notice when the saved list matches the analysed one', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
    expect(w.find('[data-ignored-pending]').exists()).toBe(false);
    expect(w.find('[data-reanalyse]').exists()).toBe(false);
  });

  it('shows "Changes apply after re-analysis" with Re-analyse now when pending', async () => {
    window.insight = makeBridge({ patterns: ['.ombutocode/'], applied: [], excludedFiles: 0, pending: true });
    const w = await mountSettings();
    expect(w.find('[data-ignored-pending]').text()).toContain('Changes apply after re-analysis');
    expect(w.find('[data-reanalyse]').text()).toContain('Re-analyse now');
  });

  it('shows the pending notice after a save makes the list differ', async () => {
    window.insight = makeBridge();
    const w = await mountSettings();
    await typeAndEnter(w, 'vendor/');
    expect(w.find('[data-ignored-pending]').text()).toContain('Changes apply after re-analysis');
  });

  it('Re-analyse now runs the existing refresh flow and goes to Indexing', async () => {
    window.insight = makeBridge({ patterns: ['.ombutocode/'], applied: [], excludedFiles: 0, pending: true });
    const w = await mountSettings();
    await w.find('[data-reanalyse]').trigger('click');
    await flushPromises();
    expect(window.insight.repo.refresh).toHaveBeenCalledTimes(1);
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('with no repo open the input is disabled and the section says so', async () => {
    window.insight = makeBridge();
    const w = await mountSettings({ repo: null });
    expect(input(w).attributes('disabled')).toBeDefined();
    expect(w.find('[data-ignored-norepo]').text()).toBe('Open a repository to choose what to exclude.');
    expect(chips(w)).toEqual([]);
    expect(window.insight.settings.exclusions).not.toHaveBeenCalled();
  });
});
