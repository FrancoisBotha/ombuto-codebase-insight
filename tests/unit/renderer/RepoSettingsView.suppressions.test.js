// @vitest-environment happy-dom
// SECF-008 (epic 29 FR-177): Repository Settings → Suppressions. The user adds
// a repo rule (a security rule id and an optional path glob) and removes
// rules; a change applies from the next analysis, so it offers "Re-analyse
// now" (a toast and an in-panel notice that run the ⌘R refresh).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

const same = (a, b) => a.ruleId === b.ruleId && (a.path ?? null) === (b.path ?? null);

function makeBridge({ rules = [], addResult } = {}) {
  const saved = { rules: rules.map((r) => ({ ruleId: r.ruleId, path: r.path ?? null })) };
  return {
    saved,
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: { summary: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      setExclusions: vi.fn(),
      ownershipRisks: vi.fn(async () => 'auto'),
      setOwnershipRisks: vi.fn(),
      entryPoints: vi.fn(async () => ({ entries: [], pending: false })),
      setEntryPoints: vi.fn(),
      securitySuppressions: vi.fn(async () => ({ rules: saved.rules.map((r) => ({ ...r })) })),
      addSecuritySuppression: vi.fn(async (rule) => {
        if (addResult) return addResult;
        const r = { ruleId: rule.ruleId, path: rule.path ?? null };
        if (!saved.rules.some((x) => same(x, r))) saved.rules.push(r);
        return { ok: true, rules: saved.rules.map((x) => ({ ...x })), pending: true };
      }),
      removeSecuritySuppression: vi.fn(async (rule) => {
        saved.rules = saved.rules.filter((x) => !same(x, rule));
        return { ok: true, rules: saved.rules.map((x) => ({ ...x })), pending: true };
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
  wrapper = mount(RepoSettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return { wrapper, store };
}

const section = (w) => w.find('[data-security-suppressions]');
const rows = (w) => w.findAll('[data-security-suppression]');

async function add(w, ruleId, glob = '') {
  await w.find('[data-security-suppression-rule]').setValue(ruleId);
  await w.find('[data-security-suppression-path]').setValue(glob);
  await w.find('[data-security-suppression-add]').trigger('click');
  await flushPromises();
}

describe('Repository Settings → Suppressions (SECF-008)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('insightData list/add/remove use the settings bridge and degrade without one', async () => {
    await expect(data.getSecuritySuppressions()).resolves.toBeNull();
    await expect(data.addSecuritySuppression({ ruleId: 'js-eval' })).resolves.toMatchObject({ ok: false });
    await expect(data.removeSecuritySuppression({ ruleId: 'js-eval' })).resolves.toMatchObject({ ok: false });
    window.insight = makeBridge({ rules: [{ ruleId: 'js-eval' }] });
    await expect(data.getSecuritySuppressions()).resolves.toEqual({ rules: [{ ruleId: 'js-eval', path: null }] });
    await expect(data.addSecuritySuppression({ ruleId: 'py-eval', path: 'test/' })).resolves.toMatchObject({ ok: true });
    expect(window.insight.settings.addSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'py-eval', path: 'test/' });
    await expect(data.removeSecuritySuppression({ ruleId: 'js-eval', path: null })).resolves.toMatchObject({ ok: true });
    expect(window.insight.settings.removeSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'js-eval', path: null });
  });

  it('has a Suppressions section listing the repo rules', async () => {
    window.insight = makeBridge({ rules: [{ ruleId: 'js-eval' }, { ruleId: 'js-weak-hash', path: 'test/' }] });
    const { wrapper: w } = await mountPanel();
    expect(w.find('[data-repo-settings-section="suppressions"]').exists()).toBe(true);
    expect(section(w).text()).toContain('Suppressions');
    expect(rows(w).map((r) => [r.attributes('data-rule-id'), r.attributes('data-path')])).toEqual([
      ['js-eval', ''],
      ['js-weak-hash', 'test/'],
    ]);
    expect(rows(w)[0].text()).toContain('All files');
    expect(rows(w)[1].text()).toContain('test/');
  });

  it('shows an empty state with no rules', async () => {
    window.insight = makeBridge();
    const { wrapper: w } = await mountPanel();
    expect(w.find('[data-security-suppressions-empty]').exists()).toBe(true);
  });

  it('adds a rule (normalised glob) and offers "Re-analyse now"', async () => {
    window.insight = makeBridge();
    const { wrapper: w, store } = await mountPanel();
    await add(w, ' js-eval ', './test/');
    expect(window.insight.settings.addSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'js-eval', path: 'test/' });
    expect(rows(w).map((r) => r.attributes('data-rule-id'))).toEqual(['js-eval']);
    expect(store.state.toast).toMatch(/re-analyse/i);
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
    const notice = w.find('[data-security-suppressions-pending]');
    expect(notice.exists()).toBe(true);
    await notice.find('[data-security-suppressions-reanalyse]').trigger('click');
    expect(window.insight.repo.refresh).toHaveBeenCalled();
  });

  it('adds a rule with no path for every file', async () => {
    window.insight = makeBridge();
    const { wrapper: w } = await mountPanel();
    await add(w, 'js-eval');
    expect(window.insight.settings.addSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'js-eval', path: null });
  });

  it('rejects an invalid rule inline without saving', async () => {
    window.insight = makeBridge();
    const { wrapper: w } = await mountPanel();
    await add(w, 'js-eval', '../outside/');
    expect(window.insight.settings.addSecuritySuppression).not.toHaveBeenCalled();
    expect(w.find('[data-security-suppression-error]').exists()).toBe(true);
  });

  it('removes a rule', async () => {
    window.insight = makeBridge({ rules: [{ ruleId: 'js-eval' }, { ruleId: 'js-weak-hash', path: 'test/' }] });
    const { wrapper: w, store } = await mountPanel();
    await rows(w)[1].find('[data-security-suppression-remove]').trigger('click');
    await flushPromises();
    expect(window.insight.settings.removeSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'js-weak-hash', path: 'test/' });
    expect(rows(w)).toHaveLength(1);
    expect(store.state.toastAction?.label).toBe('Re-analyse now');
  });

  it('shows the main-side error when saving fails', async () => {
    window.insight = makeBridge({ addResult: { ok: false, message: 'No repository is open.' } });
    const { wrapper: w } = await mountPanel();
    await add(w, 'js-eval');
    expect(w.find('[data-security-suppression-error]').text()).toContain('No repository is open.');
    expect(rows(w)).toHaveLength(0);
  });
});
