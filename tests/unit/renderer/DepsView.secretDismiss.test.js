// @vitest-environment happy-dom
// QFP-008 (epic 51 FR-255): dismiss and restore secret findings on the
// Dependencies screen's Secrets tab, over the QFP-007 bridge
// (secrets.dismiss / secrets.restore). Dismissed findings leave the default
// list for a "Dismissed" filter with Restore; the tab count and the summary
// cover active findings; the Secrets score follows after the reporting stage
// re-runs (a note with Re-analyse).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const SHA = 'd'.repeat(40);
const FP1 = '1'.repeat(64);
const FP2 = '2'.repeat(64);

const BASE = [
  {
    id: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical',
    path: 'config/app.env', line: 3, maskedPreview: 'AKIA************MPLE', entropy: 3.7, firstSeen: null, fingerprint: FP1,
  },
  {
    id: 2, ruleId: 'generic-high-entropy', ruleLabel: 'Generic high-entropy secret', severity: 'entropy', tone: 'warning',
    path: 'website/docusaurus.config.js', line: 12, maskedPreview: 'abcd****************9x', entropy: 4.4, firstSeen: null, fingerprint: FP2,
  },
];

const DEP_COUNTS = { total: 1, direct: 1, dev: 0, vulnerable: 0, majorBehind: 0, outdated: 0, licenseIssues: 0, deprecated: 0, notChecked: 0, critical: 0, high: 0, moderate: 0, low: 0 };

/** A bridge whose secrets:list answers from a live dismissal map, as main does (QFP-007). */
function bridge(initial = {}) {
  const dismissals = new Map(Object.entries(initial));
  const list = () => {
    const findings = BASE.map((f) => ({ ...f, dismissed: dismissals.has(f.fingerprint), reason: dismissals.get(f.fingerprint) ?? null }))
      .sort((a, b) => Number(a.dismissed) - Number(b.dismissed));
    const counts = { critical: 0, warning: 0 };
    for (const f of findings) if (!f.dismissed) counts[f.tone]++;
    const dismissed = findings.filter((f) => f.dismissed).length;
    return { commitSha: SHA, total: findings.length, active: findings.length - dismissed, dismissed, counts, findings };
  };
  window.insight = {
    dependencies: {
      summary: vi.fn(async () => ({ commitSha: SHA, available: true, counts: DEP_COUNTS })),
      list: vi.fn(async () => ({ commitSha: SHA, filter: 'all', search: '', total: 0, shown: 0, rows: [] })),
      advisories: vi.fn(async () => ({ advisories: [] })),
      usedIn: vi.fn(async () => ({ importsAvailable: true, files: [] })),
    },
    secrets: {
      list: vi.fn(async () => list()),
      dismiss: vi.fn(async (fingerprint, reason) => {
        dismissals.set(fingerprint, reason);
        return { fingerprint, reason, ruleId: 'x', pathAtDismissal: 'x', dismissedAt: 1, commitShaAtDismissal: SHA };
      }),
      restore: vi.fn(async (fingerprint) => ({ fingerprint, restored: dismissals.delete(fingerprint) })),
    },
    settings: { secretScan: vi.fn(async () => true) },
  };
}

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const repo = useRepoStore(pinia);
  store.setState({ depTab: 'secrets' });
  const wrapper = mount(DepsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store, repo };
}

const rows = (w) => w.findAll('[data-test="sc-row"]');
const paths = (w) => rows(w).map((r) => r.attributes('data-path'));
const row = (w, path) => rows(w).find((r) => r.attributes('data-path') === path);

async function dismiss(w, path, reason) {
  await row(w, path).find('[data-test="sc-dismiss"]').trigger('click');
  await row(w, path).find(`[data-test="sc-dismiss-reason"][data-reason="${reason}"]`).trigger('click');
  await flushPromises();
}

describe('DepsView Secrets tab dismissals (QFP-008)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('each finding has a Dismiss action that asks for the reason: Not a problem or Intended (AC1)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    for (const r of rows(wrapper)) expect(r.find('[data-test="sc-dismiss"]').exists()).toBe(true);
    const target = row(wrapper, 'website/docusaurus.config.js');
    expect(target.find('[data-test="sc-dismiss-reason"]').exists()).toBe(false);
    const openSpy = vi.spyOn(store, 'openFileAt');
    await target.find('[data-test="sc-dismiss"]').trigger('click');
    // the Dismiss button does not open the file
    expect(openSpy).not.toHaveBeenCalled();
    const reasons = row(wrapper, 'website/docusaurus.config.js').findAll('[data-test="sc-dismiss-reason"]');
    expect(reasons.map((b) => [b.attributes('data-reason'), b.text()])).toEqual([['not_a_problem', 'Not a problem'], ['intended', 'Intended']]);
    await reasons[0].trigger('click');
    await flushPromises();
    expect(window.insight.secrets.dismiss).toHaveBeenCalledWith(FP2, 'not_a_problem');
    expect(openSpy).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('dismissed findings leave the default list and appear under "Dismissed" with Restore (AC2)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    await dismiss(wrapper, 'website/docusaurus.config.js', 'intended');
    expect(paths(wrapper)).toEqual(['config/app.env']);

    await wrapper.find('[data-test="sc-dismissed-filter"]').trigger('click');
    expect(paths(wrapper)).toEqual(['website/docusaurus.config.js']);
    const d = row(wrapper, 'website/docusaurus.config.js');
    expect(d.text()).toContain('Intended');
    expect(d.find('[data-test="sc-dismiss"]').exists()).toBe(false);

    await d.find('[data-test="sc-restore"]').trigger('click');
    await flushPromises();
    expect(window.insight.secrets.restore).toHaveBeenCalledWith(FP2);
    expect(rows(wrapper)).toHaveLength(0);
    await wrapper.find('[data-test="sc-pill"][data-filter="all"]').trigger('click');
    expect(paths(wrapper)).toEqual(['config/app.env', 'website/docusaurus.config.js']);
    wrapper.unmount();
  });

  it('the summary and the tab count show active findings; the dismissed count sits beside the filter (AC3)', async () => {
    bridge({ [FP2]: 'not_a_problem' });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="dp-tab"][data-tab="secrets"] [data-test="dp-tab-n"]').text()).toBe('1');
    expect(wrapper.find('[data-test="sc-summary"]').text()).toBe('1 active finding · 1 critical, 0 warning');
    expect(wrapper.find('[data-test="sc-pill"][data-filter="all"]').text()).toContain('1');
    expect(wrapper.find('[data-test="sc-dismissed-filter"]').text()).toMatch(/Dismissed\s*1/);
    expect(paths(wrapper)).toEqual(['config/app.env']);

    await dismiss(wrapper, 'config/app.env', 'not_a_problem');
    expect(wrapper.find('[data-test="dp-tab"][data-tab="secrets"] [data-test="dp-tab-n"]').text()).toBe('0');
    expect(wrapper.find('[data-test="sc-dismissed-filter"]').text()).toMatch(/Dismissed\s*2/);
    expect(wrapper.find('[data-test="sc-nomatch"]').text()).toMatch(/No active findings/);
    wrapper.unmount();
  });

  it('after a dismissal, says the Secrets score updates once the reporting stage re-runs, with Re-analyse (AC4)', async () => {
    bridge();
    const { wrapper, repo } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="sc-score-note"]').exists()).toBe(false);
    await dismiss(wrapper, 'config/app.env', 'intended');
    const note = wrapper.find('[data-test="sc-score-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toMatch(/Secrets score/);
    const spy = vi.spyOn(repo, 'reanalyse').mockResolvedValue(null);
    await note.find('[data-test="sc-reanalyse"]').trigger('click');
    expect(spy).toHaveBeenCalled();
    wrapper.unmount();
  });

  it('a failed dismissal leaves the finding in the list and shows no note', async () => {
    bridge();
    window.insight.secrets.dismiss = vi.fn(async () => null);
    const { wrapper } = mountView();
    await flushPromises();
    await dismiss(wrapper, 'config/app.env', 'intended');
    expect(paths(wrapper)).toEqual(['config/app.env', 'website/docusaurus.config.js']);
    expect(wrapper.find('[data-test="sc-score-note"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
