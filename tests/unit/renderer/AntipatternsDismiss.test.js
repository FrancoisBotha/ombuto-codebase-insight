// @vitest-environment happy-dom
// XLAP-023 (epic 41 §3.7 / §6, FR-211): dismiss and restore anti-pattern
// findings in the renderer. Each Anti-patterns panel row has "Not a problem"
// and "Intended"; dismissing is quiet: the row collapses with an undo.
// Repository Settings → Dismissed findings lists the dismissals and restores
// them. Data comes from the XLAP-022 antipatterns:dismiss / restore /
// dismissals bridge.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AntipatternsPanel from '../../../src/renderer/components/quality/AntipatternsPanel.vue';
import DismissedFindingsSection from '../../../src/renderer/components/settings/DismissedFindingsSection.vue';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const SHA = 'a'.repeat(40);
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: SHA, branch: 'main' };

const finding = (over) => ({
  id: 1, kind: 'finding', ruleId: 'logic/self-assign-or-compare', theme: 'logic', category: 'correctness',
  language: 'javascript', path: 'src/a.js', startLine: 3, endLine: 3, severity: 'warning', maturity: 'default',
  unverified: false, confidence: 'high', message: 'Both sides are the same expression.', fix: 'Use the variable you meant.',
  evidence: [{ kind: 'Assign', operator: '=' }], entryPointsReached: 0, reach: 'none', symbolId: null,
  fingerprint: 'fp-1', suppressed: false, changed: false, noiseBudget: null,
  ...over,
});

const A = finding({ id: 1, fingerprint: 'fp-a', path: 'src/a.js' });
const B = finding({ id: 2, fingerprint: 'fp-b', path: 'src/b.js', startLine: 9 });

function groupsOf(findings) {
  return {
    commitSha: SHA, previousCommitSha: null, includeAudit: false, total: findings.length,
    themes: [{
      theme: 'logic', count: findings.length,
      rules: [{
        ruleId: 'logic/self-assign-or-compare', count: findings.length, severity: 'warning', maturity: 'default', unverified: false,
        message: null, fix: null, noiseBudget: null,
        files: findings.map((f) => ({ path: f.path, count: 1, findings: [f] })),
      }],
    }],
    noiseBudget: [],
  };
}

const DISMISSED = [
  {
    fingerprint: 'fp-x', ruleId: 'performance/query-in-loop', message: 'Runs a database query for every item in the loop.',
    reason: 'not_a_problem', path: 'api/convos.js', pathAtDismissal: 'api/old.js', dismissedAt: 1795000000,
    commitShaAtDismissal: SHA, inCommit: true,
  },
  {
    fingerprint: 'fp-y', ruleId: 'async/floating-promise', message: 'A promise is dropped, so its failure is never seen.',
    reason: 'intended', path: 'src/jobs.js', pathAtDismissal: 'src/jobs.js', dismissedAt: 1794000000,
    commitShaAtDismissal: SHA, inCommit: false,
  },
];

function antipatternsBridge({ findings = [A, B], dismissals = DISMISSED } = {}) {
  const state = { dismissals: dismissals.map((d) => ({ ...d })) };
  return {
    state,
    stats: vi.fn(async () => ({ commitSha: SHA, total: findings.length, changed: 0, reached: 0, dismissed: 0, noiseBudgetRules: 0, checked: { functions: 10, rules: 6 } })),
    groups: vi.fn(async () => groupsOf(findings)),
    findings: vi.fn(async () => ({ commitSha: SHA, total: findings.length, findings })),
    dismiss: vi.fn(async (fingerprint, reason) => {
      const f = findings.find((x) => x.fingerprint === fingerprint);
      if (!f) return null;
      return { fingerprint, ruleId: f.ruleId, reason, pathAtDismissal: f.path, dismissedAt: 1795000000, commitShaAtDismissal: SHA };
    }),
    restore: vi.fn(async (fingerprint) => {
      const before = state.dismissals.length;
      state.dismissals = state.dismissals.filter((d) => d.fingerprint !== fingerprint);
      return { fingerprint, restored: state.dismissals.length < before };
    }),
    dismissals: vi.fn(async () => state.dismissals.map((d) => ({ ...d }))),
  };
}

afterEach(() => {
  delete window.insight;
});

describe('insightData dismissal calls (XLAP-023)', () => {
  it('use the antipatterns bridge and resolve to null without one', async () => {
    const ap = antipatternsBridge();
    window.insight = { antipatterns: ap };
    expect(await data.dismissAntipatternFinding('fp-a', 'intended')).toMatchObject({ fingerprint: 'fp-a', reason: 'intended' });
    expect(ap.dismiss).toHaveBeenCalledWith('fp-a', 'intended');
    expect(await data.restoreAntipatternFinding('fp-x')).toEqual({ fingerprint: 'fp-x', restored: true });
    expect(ap.restore).toHaveBeenCalledWith('fp-x');
    expect(await data.fetchDismissedAntipatternFindings()).toHaveLength(1);
    window.insight = {};
    expect(await data.dismissAntipatternFinding('fp-a', 'intended')).toBeNull();
    expect(await data.restoreAntipatternFinding('fp-a')).toBeNull();
    expect(await data.fetchDismissedAntipatternFindings()).toBeNull();
  });
});

describe('Anti-patterns panel: dismiss with undo (XLAP-023)', () => {
  function mountPanel() {
    const pinia = createPinia();
    useInsightStore(pinia);
    return mount(AntipatternsPanel, { global: { plugins: [pinia], directives: { hover: {} } } });
  }
  const row = (w, id) => w.find(`[data-test="ap-row"][data-id="${id}"]`);

  it('gives each row "Not a problem" and "Intended"', async () => {
    window.insight = { antipatterns: antipatternsBridge() };
    const w = mountPanel();
    await flushPromises();
    const rows = w.findAll('[data-test="ap-row"]');
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.find('[data-test="ap-dismiss-not-a-problem"]').text()).toBe('Not a problem');
      expect(r.find('[data-test="ap-dismiss-intended"]').text()).toBe('Intended');
    }
    w.unmount();
  });

  it('dismisses as "not a problem": the row collapses to a quiet line with undo', async () => {
    const ap = antipatternsBridge();
    window.insight = { antipatterns: ap };
    const w = mountPanel();
    await flushPromises();
    await row(w, 1).find('[data-test="ap-dismiss-not-a-problem"]').trigger('click');
    await flushPromises();
    expect(ap.dismiss).toHaveBeenCalledWith('fp-a', 'not_a_problem');
    const r = row(w, 1);
    expect(r.attributes('data-dismissed')).toBe('not_a_problem');
    expect(r.find('[data-part="consequence"]').exists()).toBe(false);
    expect(r.find('[data-test="ap-dismiss-intended"]').exists()).toBe(false);
    expect(r.find('[data-test="ap-dismissed"]').text()).toContain('Dismissed as not a problem');
    expect(r.find('[data-test="ap-undo"]').text()).toBe('Undo');
    // The other row is untouched.
    expect(row(w, 2).find('[data-part="consequence"]').exists()).toBe(true);
    w.unmount();
  });

  it('dismisses as "intended"', async () => {
    const ap = antipatternsBridge();
    window.insight = { antipatterns: ap };
    const w = mountPanel();
    await flushPromises();
    await row(w, 2).find('[data-test="ap-dismiss-intended"]').trigger('click');
    await flushPromises();
    expect(ap.dismiss).toHaveBeenCalledWith('fp-b', 'intended');
    expect(row(w, 2).find('[data-test="ap-dismissed"]').text()).toContain('Dismissed as intended');
    w.unmount();
  });

  it('undo restores the finding and expands the row again', async () => {
    const ap = antipatternsBridge();
    window.insight = { antipatterns: ap };
    const w = mountPanel();
    await flushPromises();
    await row(w, 1).find('[data-test="ap-dismiss-not-a-problem"]').trigger('click');
    await flushPromises();
    await row(w, 1).find('[data-test="ap-undo"]').trigger('click');
    await flushPromises();
    expect(ap.restore).toHaveBeenCalledWith('fp-a');
    const r = row(w, 1);
    expect(r.attributes('data-dismissed')).toBeUndefined();
    expect(r.find('[data-test="ap-dismissed"]').exists()).toBe(false);
    expect(r.find('[data-part="consequence"]').text()).toBe('Both sides are the same expression.');
    expect(r.find('[data-test="ap-dismiss-not-a-problem"]').exists()).toBe(true);
    w.unmount();
  });

  it('keeps the row when the dismissal could not be saved', async () => {
    const ap = antipatternsBridge();
    ap.dismiss.mockResolvedValueOnce(null);
    window.insight = { antipatterns: ap };
    const w = mountPanel();
    await flushPromises();
    await row(w, 1).find('[data-test="ap-dismiss-intended"]').trigger('click');
    await flushPromises();
    expect(row(w, 1).find('[data-part="consequence"]').exists()).toBe(true);
    expect(row(w, 1).find('[data-test="ap-dismissed"]').exists()).toBe(false);
    w.unmount();
  });
});

describe('Repository Settings → Dismissed findings (XLAP-023)', () => {
  let pinia;
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    useRepoStore().repo = ALPHA;
  });

  const mountSection = () => mount(DismissedFindingsSection, { global: { plugins: [pinia], directives: { hover: {} } } });
  const items = (w) => w.findAll('[data-dismissed-finding]');

  it('lists the dismissals: rule, consequence, path and reason, newest first', async () => {
    window.insight = { antipatterns: antipatternsBridge() };
    const w = mountSection();
    await flushPromises();
    expect(w.find('[data-repo-settings-heading]').text()).toBe('Dismissed findings');
    const list = items(w);
    expect(list.map((i) => i.attributes('data-fingerprint'))).toEqual(['fp-x', 'fp-y']);
    expect(list[0].text()).toContain('Runs a database query for every item in the loop.');
    expect(list[0].text()).toContain('performance/query-in-loop');
    expect(list[0].text()).toContain('api/convos.js');
    expect(list[0].text()).toContain('Not a problem');
    expect(list[1].text()).toContain('Intended');
    expect(list[1].text()).toContain('Not in the analysed commit');
    w.unmount();
  });

  it('restores a dismissal and drops it from the list', async () => {
    const ap = antipatternsBridge();
    window.insight = { antipatterns: ap };
    const w = mountSection();
    await flushPromises();
    await items(w)[0].find('[data-dismissed-finding-restore]').trigger('click');
    await flushPromises();
    expect(ap.restore).toHaveBeenCalledWith('fp-x');
    expect(items(w).map((i) => i.attributes('data-fingerprint'))).toEqual(['fp-y']);
    w.unmount();
  });

  it('says so when nothing is dismissed', async () => {
    window.insight = { antipatterns: antipatternsBridge({ dismissals: [] }) };
    const w = mountSection();
    await flushPromises();
    expect(items(w)).toHaveLength(0);
    expect(w.find('[data-dismissed-findings-empty]').exists()).toBe(true);
    w.unmount();
  });

  it('is a section of the Repository Settings screen', async () => {
    window.insight = {
      antipatterns: antipatternsBridge(),
      repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
      overview: { summary: vi.fn(async () => null) },
      settings: {
        exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
        ownershipRisks: vi.fn(async () => 'auto'),
        entryPoints: vi.fn(async () => ({ entries: [], pending: false })),
        securitySuppressions: vi.fn(async () => ({ rules: [] })),
      },
    };
    const store = useInsightStore();
    store.go('overview');
    store.openRepoSettings();
    const w = mount(RepoSettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    const section = w.find('[data-repo-settings-section="dismissed-findings"]');
    expect(section.exists()).toBe(true);
    expect(section.findAll('[data-dismissed-finding]')).toHaveLength(2);
    w.unmount();
  });
});
