// @vitest-environment happy-dom
// REPSET-003 (epic 33 FR-190): Repository Settings is a screen
// (views/RepoSettingsView.vue), no longer a modal. Its cards keep the
// panel's behaviour, in the order ANALYSIS, IGNORED PATHS, RISKS, ENTRY POINTS,
// APPEARANCE (REPSET-007 moved Appearance from the top to the bottom).
// EXCL-009 (epic 15 §14, FR-096): Repository Settings holds the
// open repo's Ignored Paths, moved out of the app-wide Settings → Analysis
// section (EXCL-005). Its header names the repo and its path. The list loads
// and saves through the data seam (getExclusions / setExclusions), flags
// pending changes with "Re-analyse now" (the ⌘R refresh flow → Indexing) and
// follows a repo switch while open.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };
const BETA = { path: 'D:\\work\\beta', repoId: 'rb', name: 'beta', headSha: 'bbbbbbb2222', branch: 'dev' };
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

async function mountPanel({ repo = ALPHA } = {}) {
  if (repo) useRepoStore().repo = repo;
  const store = useInsightStore();
  store.go('overview');
  store.openRepoSettings();
  wrapper = mount(RepoSettingsView, {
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

describe('Repository Settings → Ignored Paths (EXCL-009)', () => {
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

  it('header shows the open repo\'s name and full path', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(w.find('[data-repo-settings]').exists()).toBe(true);
    expect(w.find('[data-repo-settings-title]').text()).toContain('Repository Settings');
    expect(w.find('[data-repo-settings-name]').text()).toBe('alpha');
    expect(w.find('[data-repo-settings-path]').text()).toBe('C:\\dev\\alpha');
  });

  it('header says the settings apply to this repository only', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(w.find('[data-repo-settings-icon]').classes()).toContain('mdi-folder-cog-outline');
    expect(w.find('[data-repo-settings-scope]').text()).toBe('These settings apply to this repository only.');
  });

  it('is a screen, not a modal: no dialog role, backdrop or close button', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(useInsightStore().scr).toBe('repo-settings');
    expect(w.find('[role="dialog"]').exists()).toBe(false);
    expect(w.find('[data-repo-settings-close]').exists()).toBe(false);
    expect(useInsightStore().state.rset).toBeUndefined();
  });

  it('uses the Settings screen card layout and width (820px column)', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    const col = w.find('[data-repo-settings-column]');
    expect(col.attributes('style')).toContain('max-width: 820px');
  });

  // REPSET-007: Appearance moved from the top to the bottom.
  // SECF-008: Suppressions sits between Entry points and Appearance.
  // EGRS-006: Expected external services sits between Suppressions and Appearance.
  // XLAP-023: Dismissed findings sits between Expected external services and Appearance.
  // AUTHID-010: Contributors sits between Risks and Entry points.
  it('cards come in order ANALYSIS, IGNORED PATHS, RISKS, CONTRIBUTORS, ENTRY POINTS, SUPPRESSIONS, EXPECTED EXTERNAL SERVICES, DISMISSED FINDINGS, APPEARANCE', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    const sections = w.findAll('[data-repo-settings-section]');
    expect(sections.map((s) => s.attributes('data-repo-settings-section'))).toEqual(['analysis', 'ignored', 'risks', 'contributors', 'entry-points', 'suppressions', 'expected-services', 'dismissed-findings', 'appearance']);
    // Each card's first line is its heading, shown uppercase (CSS text-transform).
    const headings = sections.map((s) => s.find('[data-repo-settings-heading], [data-entry-points] > div > *'));
    // (The ENTRY POINTS heading is a MetricTip; its tooltip text follows the label.)
    expect(headings.map((h) => h.text().trim().toUpperCase().replace(/^(ENTRY POINTS).*$/s, '$1'))).toEqual(['ANALYSIS', 'IGNORED PATHS', 'RISKS', 'CONTRIBUTORS', 'ENTRY POINTS', 'SUPPRESSIONS', 'EXPECTED EXTERNAL SERVICES', 'DISMISSED FINDINGS', 'APPEARANCE']);
    for (const h of headings) expect(h.attributes('style')).toContain('text-transform: uppercase');
    // The moved cards keep their content.
    expect(sections[1].find('[data-ignored-input]').exists()).toBe(true);
    expect(sections[2].find('[data-ownership-risks]').exists()).toBe(true);
    expect(sections[3].find('[data-contributors]').exists()).toBe(true);
    expect(sections[4].find('[data-entry-points]').exists()).toBe(true);
    expect(sections[5].find('[data-security-suppressions]').exists()).toBe(true);
    expect(sections[6].find('[data-expected-services]').exists()).toBe(true);
    expect(sections[7].find('[data-dismissed-findings]').exists()).toBe(true);
    expect(sections[8].find('[data-repo-title-bar-color]').exists()).toBe(true);
  });

  it('Appearance is the last card, after Entry points (REPSET-007)', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    const sections = w.findAll('[data-repo-settings-section]');
    expect(sections.at(-1).attributes('data-repo-settings-section')).toBe('appearance');
    expect(sections.at(-1).find('[data-repo-title-bar-color]').exists()).toBe(true);
    // Every card is a sibling in the same 12px-gap column, so the moved card keeps the spacing.
    const parent = sections[0].element.parentElement;
    for (const s of sections) expect(s.element.parentElement).toBe(parent);
    expect(parent.getAttribute('style')).toContain('gap: 12px');
  });

  it('spacing: Entry points keeps its -12px wrapper offset; Appearance adds no margin of its own (REPSET-007)', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    const entry = w.find('[data-repo-settings-section="entry-points"]');
    expect(entry.attributes('style')).toContain('margin-top: -12px');
    const appearance = w.find('[data-repo-settings-section="appearance"]');
    expect(appearance.attributes('style') ?? '').not.toContain('margin');
  });

  it('loads the open repo\'s saved patterns from getExclusions()', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(window.insight.settings.exclusions).toHaveBeenCalled();
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
    expect(w.text()).not.toContain('node_modules/');
  });

  it('shows an empty list for a repo with no exclusions', async () => {
    window.insight = makeBridge({ patterns: [], applied: [], excludedFiles: 0, pending: false });
    const w = await mountPanel();
    expect(chips(w)).toEqual([]);
    expect(input(w).attributes('disabled')).toBeUndefined();
  });

  it('shows the helper text under the input', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(w.find('[data-ignored-help]').text()).toBe(HELP);
  });

  it('typing a pattern and pressing ⏎ saves it through setExclusions()', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    await typeAndEnter(w, 'tools\\legacy/');
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['.ombutocode/', '*.min.js', 'tools/legacy/']);
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js', 'tools/legacy/']);
    expect(input(w).element.value).toBe('');
    expect(w.find('[data-ignored-error]').exists()).toBe(false);
  });

  it('keeps an invalid pattern in the input with the validation message beneath it', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    await typeAndEnter(w, '../outside/');
    expect(window.insight.settings.setExclusions).not.toHaveBeenCalled();
    expect(input(w).element.value).toBe('../outside/');
    expect(w.find('[data-ignored-error]').text()).toContain('contains ".."');
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
  });

  it('keeps the pattern in the input with main\'s message when the save is rejected', async () => {
    window.insight = makeBridge();
    window.insight.settings.setExclusions = vi.fn(async () => ({ ok: false, message: 'Could not write the exclusions.' }));
    const w = await mountPanel();
    await typeAndEnter(w, 'vendor/');
    expect(input(w).element.value).toBe('vendor/');
    expect(w.find('[data-ignored-error]').text()).toBe('Could not write the exclusions.');
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
  });

  it('× on a chip removes the pattern and saves', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    await w.findAll('[data-ignored-remove]')[0].trigger('click');
    await flushPromises();
    expect(window.insight.settings.setExclusions).toHaveBeenCalledWith(['*.min.js']);
    expect(chips(w)).toEqual(['*.min.js']);
  });

  it('shows no pending notice when the saved list matches the analysed one', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
    expect(w.find('[data-ignored-pending]').exists()).toBe(false);
    expect(w.find('[data-reanalyse]').exists()).toBe(false);
  });

  it('shows "Changes apply after re-analysis" with Re-analyse now when pending', async () => {
    window.insight = makeBridge({ patterns: ['.ombutocode/'], applied: [], excludedFiles: 0, pending: true });
    const w = await mountPanel();
    expect(w.find('[data-ignored-pending]').text()).toContain('Changes apply after re-analysis');
    expect(w.find('[data-reanalyse]').text()).toContain('Re-analyse now');
  });

  it('shows the pending notice after a save makes the list differ', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    await typeAndEnter(w, 'vendor/');
    expect(w.find('[data-ignored-pending]').text()).toContain('Changes apply after re-analysis');
  });

  it('Re-analyse now runs the existing refresh flow and goes to Indexing', async () => {
    window.insight = makeBridge({ patterns: ['.ombutocode/'], applied: [], excludedFiles: 0, pending: true });
    const w = await mountPanel();
    await w.find('[data-reanalyse]').trigger('click');
    await flushPromises();
    expect(window.insight.repo.refresh).toHaveBeenCalledTimes(1);
    expect(useInsightStore().scr).toBe('indexing');
  });

  it('switching repo while open shows the new repo\'s name, path and list', async () => {
    window.insight = makeBridge();
    const w = await mountPanel();
    expect(chips(w)).toEqual(['.ombutocode/', '*.min.js']);
    window.insight.settings.exclusions = vi.fn(async () => ({ patterns: ['dist/'], applied: ['dist/'], excludedFiles: 3, pending: false }));
    useRepoStore().repo = BETA;
    await flushPromises();
    expect(window.insight.settings.exclusions).toHaveBeenCalled();
    expect(w.find('[data-repo-settings-name]').text()).toBe('beta');
    expect(w.find('[data-repo-settings-path]').text()).toBe('D:\\work\\beta');
    expect(chips(w)).toEqual(['dist/']);
  });

  it('with no repo open the input is disabled and the panel says so', async () => {
    window.insight = makeBridge();
    const w = await mountPanel({ repo: null });
    expect(input(w).attributes('disabled')).toBeDefined();
    expect(w.find('[data-ignored-norepo]').text()).toBe('Open a repository to choose what to exclude.');
    expect(chips(w)).toEqual([]);
    expect(window.insight.settings.exclusions).not.toHaveBeenCalled();
  });
});

describe('Settings → Analysis without Ignored Paths (EXCL-009)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('the app-wide Analysis section no longer holds Ignored Paths, the rest is unchanged', async () => {
    window.insight = makeBridge();
    useRepoStore().repo = ALPHA;
    useInsightStore().go('settings');
    wrapper = mount(SettingsView, {
      global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
    });
    await flushPromises();
    const analysis = wrapper.find('[data-settings-analysis]');
    expect(analysis.exists()).toBe(true);
    expect(analysis.text()).not.toContain('Ignored Paths');
    expect(wrapper.find('[data-ignored-input]').exists()).toBe(false);
    expect(wrapper.find('[data-ignored-help]').exists()).toBe(false);
    expect(window.insight.settings.exclusions).not.toHaveBeenCalled();
    // REPSET-005: the card is "Defaults for new repositories"; Languages moved to Repository Settings.
    expect(analysis.text()).toContain('Defaults for new repositories');
    expect(analysis.text()).not.toContain('Languages Detected');
    expect(analysis.text()).toContain('Git history range'); // TREND-007: the real range select
    expect(analysis.text()).toContain('Scan for secrets');
    expect(analysis.text()).toContain('Module summaries (LLM)');
    expect(analysis.text()).toContain('Auto re-analyse on branch switch'); // TREND-007: the real setting
  });
});
