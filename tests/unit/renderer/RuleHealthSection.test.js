// @vitest-environment happy-dom
// XLAP-025 (epic 41 §6, FR-213): Settings → Rule health. A table per rule ×
// language with the maturity and the local counts (shown, fixed, dismissed,
// noise-budget trips), and the developer setting "Show unverified anti-pattern
// findings" with an explanation. While it is on, `audit` findings appear in the
// Code Quality Anti-patterns panel with an "Unverified" marker. Data comes from
// the XLAP-024 antipatterns:rule-health and settings:show-audit-findings bridge.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RuleHealthSection from '../../../src/renderer/components/settings/RuleHealthSection.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import AntipatternsPanel from '../../../src/renderer/components/quality/AntipatternsPanel.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import * as data from '../../../src/renderer/data/insightData.js';

const SHA = 'a'.repeat(40);
const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: SHA, branch: 'main' };

const rule = (over) => ({
  ruleId: 'performance/query-in-loop', language: 'javascript', theme: 'performance',
  message: 'Runs a database query for every item in the loop.', maturity: 'default',
  shown: 12, fixed: 3, dismissed: { not_a_problem: 2, intended: 1, total: 3 }, noiseBudgetTrips: 0,
  ...over,
});

const HEALTH = (includeAudit) => ({
  includeAudit,
  snapshots: 4,
  latestCommitSha: SHA,
  rules: [
    rule({}),
    rule({ language: 'python', maturity: 'warning', shown: 5, fixed: 0, dismissed: { not_a_problem: 0, intended: 0, total: 0 }, noiseBudgetTrips: 2 }),
    rule({
      ruleId: 'async/floating-promise', language: 'typescript', theme: 'async', message: 'A promise is dropped.', maturity: 'audit',
      shown: includeAudit ? 7 : 0, fixed: 0, dismissed: { not_a_problem: 0, intended: 0, total: 0 }, noiseBudgetTrips: 0,
    }),
  ],
});

function makeBridge({ on = false, failSave = false } = {}) {
  const state = { on };
  return {
    state,
    settings: {
      showAuditFindings: vi.fn(async () => state.on),
      setShowAuditFindings: vi.fn(async (v) => {
        if (failSave) throw new Error('disk full');
        state.on = v;
        return v;
      }),
    },
    antipatterns: {
      ruleHealth: vi.fn(async () => HEALTH(state.on)),
    },
  };
}

let pinia;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  delete window.insight;
});

describe('insightData rule health and developer setting calls (XLAP-025)', () => {
  it('use the bridge, and read as null / off without one', async () => {
    const b = makeBridge({ on: true });
    window.insight = b;
    expect(await data.fetchAntipatternRuleHealth()).toMatchObject({ includeAudit: true, snapshots: 4 });
    expect(b.antipatterns.ruleHealth).toHaveBeenCalled();
    expect(await data.getShowAuditFindings()).toBe(true);
    expect(await data.saveShowAuditFindings(false)).toBe(false);
    expect(b.settings.setShowAuditFindings).toHaveBeenCalledWith(false);
    window.insight = {};
    expect(await data.fetchAntipatternRuleHealth()).toBeNull();
    expect(await data.getShowAuditFindings()).toBe(false);
    expect(await data.saveShowAuditFindings(true)).toBeNull();
  });
});

describe('Rule health section (XLAP-025)', () => {
  async function mountSection(opts) {
    const b = makeBridge(opts);
    window.insight = b;
    useRepoStore().repo = ALPHA;
    const w = mount(RuleHealthSection, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    return { w, b };
  }
  const row = (w, ruleId, language) => w.find(`[data-rule-health-row][data-rule="${ruleId}"][data-language="${language}"]`);

  it('shows one row per rule × language with the maturity and the counts', async () => {
    const { w } = await mountSection();
    expect(w.find('[data-rule-health-title]').text()).toBe('Rule health');
    const heads = w.findAll('[data-rule-health-col]').map((c) => c.text());
    expect(heads).toEqual(['Rule', 'Language', 'Maturity', 'Shown', 'Fixed', 'Dismissed', 'Noise-budget trips']);
    expect(w.findAll('[data-rule-health-row]')).toHaveLength(3);

    const js = row(w, 'performance/query-in-loop', 'javascript');
    expect(js.exists()).toBe(true);
    expect(js.text()).toContain('performance/query-in-loop');
    expect(js.find('[data-cell="maturity"]').text()).toBe('Default');
    expect(js.find('[data-cell="shown"]').text()).toBe('12');
    expect(js.find('[data-cell="fixed"]').text()).toBe('3');
    expect(js.find('[data-cell="dismissed"]').text()).toBe('3');
    expect(js.find('[data-cell="dismissed"]').attributes('title')).toContain('2 not a problem');
    expect(js.find('[data-cell="dismissed"]').attributes('title')).toContain('1 intended');
    expect(js.find('[data-cell="trips"]').text()).toBe('0');

    const py = row(w, 'performance/query-in-loop', 'python');
    expect(py.find('[data-cell="language"]').text()).toBe('python');
    expect(py.find('[data-cell="maturity"]').text()).toBe('Warning');
    expect(py.find('[data-cell="trips"]').text()).toBe('2');
    expect(py.attributes('data-noise-flagged')).toBe('true');
    expect(js.attributes('data-noise-flagged')).toBe('false');

    const ts = row(w, 'async/floating-promise', 'typescript');
    expect(ts.find('[data-cell="maturity"]').text()).toBe('Audit');
    expect(w.find('[data-rule-health-snapshots]').text()).toContain('4 analysed snapshots');
  });

  it('asks for a repository when none is open, and says when there is no data', async () => {
    window.insight = makeBridge();
    const w = mount(RuleHealthSection, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(w.findAll('[data-rule-health-row]')).toHaveLength(0);
    expect(w.find('[data-rule-health-no-repo]').exists()).toBe(true);
    // The developer setting is app-wide: present without a repository too.
    expect(w.find('[data-show-audit-toggle]').exists()).toBe(true);
  });

  it('has the developer setting, off by default, with an explanation', async () => {
    const { w, b } = await mountSection();
    const t = w.find('[data-show-audit-toggle]');
    expect(t.attributes('role')).toBe('switch');
    expect(t.attributes('aria-checked')).toBe('false');
    expect(t.attributes('aria-label')).toBe('Show unverified anti-pattern findings (developer)');
    expect(w.find('[data-show-audit-label]').text()).toBe('Show unverified anti-pattern findings (developer)');
    const help = w.find('[data-show-audit-help]').text();
    expect(help).toMatch(/audit/i);
    expect(help).toMatch(/Unverified/);
    expect(help).toMatch(/labelling/i);
    expect(b.settings.showAuditFindings).toHaveBeenCalled();
  });

  it('turning the switch on saves it and re-reads the counts with audit findings', async () => {
    const { w, b } = await mountSection();
    expect(row(w, 'async/floating-promise', 'typescript').find('[data-cell="shown"]').text()).toBe('0');
    await w.find('[data-show-audit-toggle]').trigger('click');
    await flushPromises();
    expect(b.settings.setShowAuditFindings).toHaveBeenCalledWith(true);
    expect(w.find('[data-show-audit-toggle]').attributes('aria-checked')).toBe('true');
    expect(b.antipatterns.ruleHealth).toHaveBeenCalledTimes(2);
    expect(row(w, 'async/floating-promise', 'typescript').find('[data-cell="shown"]').text()).toBe('7');
    // And off again.
    await w.find('[data-show-audit-toggle]').trigger('click');
    await flushPromises();
    expect(b.settings.setShowAuditFindings).toHaveBeenLastCalledWith(false);
    expect(w.find('[data-show-audit-toggle]').attributes('aria-checked')).toBe('false');
  });

  it('reads the switch as on when the setting is on', async () => {
    const { w } = await mountSection({ on: true });
    expect(w.find('[data-show-audit-toggle]').attributes('aria-checked')).toBe('true');
  });

  it('keeps the switch and shows an error when saving fails', async () => {
    const { w } = await mountSection({ failSave: true });
    await w.find('[data-show-audit-toggle]').trigger('click');
    await flushPromises();
    expect(w.find('[data-show-audit-toggle]').attributes('aria-checked')).toBe('false');
    expect(w.find('[data-rule-health-error]').exists()).toBe(true);
  });
});

describe('Settings screen has the Rule health section (XLAP-025)', () => {
  it('draws it on the General tab', async () => {
    window.insight = makeBridge();
    useRepoStore().repo = ALPHA;
    useInsightStore().go('settings');
    const w = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    const sec = w.find('#settings-panel-general [data-settings-rule-health]');
    expect(sec.exists()).toBe(true);
    expect(sec.findAll('[data-rule-health-row]')).toHaveLength(3);
    expect(sec.find('[data-show-audit-toggle]').exists()).toBe(true);
  });
});

describe('Anti-patterns panel marks audit findings as unverified (XLAP-025)', () => {
  const finding = (over) => ({
    id: 1, kind: 'finding', ruleId: 'logic/self-assign-or-compare', theme: 'logic', category: 'correctness',
    language: 'javascript', path: 'src/a.js', startLine: 3, endLine: 3, severity: 'warning', maturity: 'default',
    unverified: false, confidence: 'high', message: 'Both sides are the same expression.', fix: 'Use the variable you meant.',
    evidence: [], entryPointsReached: 0, reach: 'none', symbolId: null,
    fingerprint: 'fp-1', suppressed: false, changed: false, noiseBudget: null,
    ...over,
  });
  const A = finding({ id: 1, fingerprint: 'fp-a' });
  const U = finding({ id: 2, fingerprint: 'fp-u', path: 'src/u.js', maturity: 'audit', unverified: true });

  it('shows "Unverified" on audit rows only', async () => {
    const findings = [A, U];
    window.insight = {
      antipatterns: {
        stats: vi.fn(async () => ({ commitSha: SHA, total: 2, changed: 0, reached: 0, dismissed: 0, noiseBudgetRules: 0, checked: { functions: 10, rules: 6 } })),
        groups: vi.fn(async () => ({
          commitSha: SHA, previousCommitSha: null, includeAudit: true, total: 2, noiseBudget: [],
          themes: [{ theme: 'logic', count: 2, rules: [{ ruleId: 'logic/self-assign-or-compare', count: 2, unverified: true, files: findings.map((f) => ({ path: f.path, count: 1, findings: [f] })) }] }],
        })),
      },
    };
    useInsightStore(pinia);
    const w = mount(AntipatternsPanel, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    const u = w.find('[data-test="ap-row"][data-id="2"]');
    const a = w.find('[data-test="ap-row"][data-id="1"]');
    expect(u.find('[data-test="ap-unverified"]').exists()).toBe(true);
    expect(u.find('[data-test="ap-unverified"]').text()).toBe('Unverified');
    expect(u.attributes('data-unverified')).toBe('true');
    expect(a.find('[data-test="ap-unverified"]').exists()).toBe(false);
  });
});
