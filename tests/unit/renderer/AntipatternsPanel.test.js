// @vitest-environment happy-dom
// XLAP-021 (epic 41 §3.7 / §6, FR-210): the Code Quality Anti-patterns panel.
// Rows read consequence first, then evidence, the reach chip (opens the entry
// points), the fix and a code-view jump; findings are grouped theme → rule →
// file in consequence order; noise-budget summary rows; the "nothing worth
// flagging" empty state. Data comes from the XLAP-020 antipatterns:* bridge.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import AntipatternsPanel from '../../../src/renderer/components/quality/AntipatternsPanel.vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'a'.repeat(40);

const finding = (over) => ({
  id: 1, kind: 'finding', ruleId: 'logic/self-assign-or-compare', theme: 'logic', category: 'correctness',
  language: 'javascript', path: 'src/a.js', startLine: 3, endLine: 3, severity: 'warning', maturity: 'default',
  unverified: false, confidence: 'high', message: 'Both sides are the same expression.', fix: 'Use the variable you meant.',
  evidence: [{ kind: 'Assign', operator: '=' }, { kind: 'Function', name: 'save', qualifiedName: 'User.save' }],
  entryPointsReached: 0, reach: 'none', symbolId: null, fingerprint: 'fp', suppressed: false, changed: false, noiseBudget: null,
  ...over,
});

const QUERY = finding({
  id: 10, ruleId: 'performance/query-in-loop', theme: 'performance', path: 'api/convos.js', startLine: 40, endLine: 42,
  severity: 'error', message: 'Runs a database query for every item in the loop.', fix: 'Load them in one query before the loop.',
  evidence: [{ kind: 'Call', callee: 'Message.findOne' }, { kind: 'Loop', loopKind: 'for_of', variable: 'c' }],
  entryPointsReached: 3, reach: 'call',
});
const SELF = finding({ id: 11, path: 'src/a.js', startLine: 3 });
const SELF_CHANGED = finding({ id: 12, path: 'src/b.js', startLine: 9, changed: true });
const NOISE = finding({
  id: 13, kind: 'noise_budget', ruleId: 'async/floating-promise', theme: 'async', path: 'src/jobs.js', startLine: 7,
  message: 'A promise is dropped, so its failure is never seen.', fix: 'Await it or handle its rejection.',
  evidence: [{ kind: 'Call', callee: 'job.save' }], noiseBudget: { findings: 12, budget: 5, hidden: 11 },
});

/** The groups answer, deliberately out of consequence order. */
function groupsOf(findings) {
  const themes = new Map();
  for (const f of findings) {
    if (!themes.has(f.theme)) themes.set(f.theme, new Map());
    const rules = themes.get(f.theme);
    if (!rules.has(f.ruleId)) rules.set(f.ruleId, new Map());
    const files = rules.get(f.ruleId);
    if (!files.has(f.path)) files.set(f.path, []);
    files.get(f.path).push(f);
  }
  return {
    commitSha: SHA, previousCommitSha: null, includeAudit: false, total: findings.length,
    themes: [...themes].map(([theme, rules]) => ({
      theme,
      count: [...rules.values()].reduce((n, files) => n + [...files.values()].flat().length, 0),
      rules: [...rules].map(([ruleId, files]) => ({
        ruleId, count: [...files.values()].flat().length, severity: 'warning', maturity: 'default', unverified: false,
        message: null, fix: null, noiseBudget: null,
        files: [...files].map(([p, list]) => ({ path: p, count: list.length, findings: list })),
      })),
    })),
    noiseBudget: findings.filter((f) => f.kind === 'noise_budget').map((f) => ({ id: f.id, ruleId: f.ruleId, theme: f.theme, path: f.path, startLine: f.startLine, ...f.noiseBudget, label: 'x' })),
  };
}

function bridge({ findings = [SELF, NOISE, SELF_CHANGED, QUERY], checked = { functions: 4212, rules: 6 } } = {}) {
  window.insight = {
    antipatterns: {
      stats: vi.fn(async () => ({ commitSha: SHA, total: findings.length, changed: 0, reached: 1, dismissed: 0, noiseBudgetRules: 1, checked })),
      groups: vi.fn(async () => groupsOf(findings)),
      findings: vi.fn(async () => ({ commitSha: SHA, total: findings.length, findings })),
    },
    flow: {
      reach: vi.fn(async (p) => ({
        commitSha: SHA, path: p, reachProd: 1, reachProdWeak: 1, reachTest: 0, chokepointCount: 0, byKind: {}, approximate: false,
        totalProd: 4, totalTest: 0,
        groups: [{ kind: 'http', entryPoints: [{ entryId: 'e1', kind: 'http', rule: 'express', label: 'POST /api/convos', path: 'api/routes.js', line: 12, chokepoint: false, level: 'call', strong: true }] }],
        tests: [],
      })),
    },
  };
}

function mountPanel() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const wrapper = mount(AntipatternsPanel, { global: { plugins: [pinia], directives: { hover: {} } } });
  return { wrapper, store };
}

const rows = (w) => w.findAll('[data-test="ap-row"]');

afterEach(() => {
  delete window.insight;
});

describe('AntipatternsPanel', () => {
  it('orders rows by consequence: production reach, then severity, then changed since the last snapshot', async () => {
    bridge();
    const { wrapper } = mountPanel();
    await flushPromises();
    expect(rows(wrapper).map((r) => Number(r.attributes('data-id')))).toEqual([10, 12, 11, 13]);
    wrapper.unmount();
  });

  it('groups by theme → rule → file', async () => {
    bridge();
    const { wrapper } = mountPanel();
    await flushPromises();
    const themes = wrapper.findAll('[data-test="ap-theme"]');
    expect(themes.map((t) => t.attributes('data-theme'))).toEqual(['performance', 'logic', 'async']);
    expect(themes[1].find('[data-test="ap-theme-head"]').text()).toContain('Logic');
    expect(themes[1].find('[data-test="ap-theme-head"]').text()).toContain('2');
    const logicRules = themes[1].findAll('[data-test="ap-rule"]');
    expect(logicRules.map((r) => r.attributes('data-rule'))).toEqual(['logic/self-assign-or-compare']);
    expect(logicRules[0].findAll('[data-test="ap-file"]').map((f) => f.attributes('data-path'))).toEqual(['src/b.js', 'src/a.js']);
    wrapper.unmount();
  });

  it('reads each row as consequence, evidence, reach chip, fix and a code-view jump, in that order', async () => {
    bridge();
    const { wrapper } = mountPanel();
    await flushPromises();
    const row = rows(wrapper)[0];
    const parts = row.findAll('[data-part]').map((p) => p.attributes('data-part'));
    expect(parts).toEqual(['consequence', 'evidence', 'reach', 'fix', 'jump']);
    expect(row.find('[data-part="consequence"]').text()).toBe('Runs a database query for every item in the loop.');
    expect(row.find('[data-part="evidence"]').text()).toContain('Call to `Message.findOne` · inside a for…of loop over `c`');
    expect(row.find('[data-part="reach"]').text()).toBe('Reached from 3 entry points');
    expect(row.find('[data-part="fix"]').text()).toContain('Load them in one query before the loop.');
    expect(row.text()).not.toMatch(/^performance\/query-in-loop/);
    wrapper.unmount();
  });

  it('opens the reaching entry points from the reach chip, and each opens its handler', async () => {
    bridge();
    const { wrapper, store } = mountPanel();
    await flushPromises();
    const row = rows(wrapper)[0];
    expect(row.find('[data-test="ap-entry-points"]').exists()).toBe(false);
    await row.find('[data-part="reach"]').trigger('click');
    await flushPromises();
    expect(window.insight.flow.reach).toHaveBeenCalledWith('api/convos.js');
    const eps = rows(wrapper)[0].findAll('[data-test="ap-entry-point"]');
    expect(eps.map((e) => e.text())).toEqual([expect.stringContaining('POST /api/convos')]);
    const openFileAt = vi.spyOn(store, 'openFileAt');
    await eps[0].trigger('click');
    expect(openFileAt).toHaveBeenCalledWith('api/routes.js', 12, 12);
    // A finding no production entry point reaches has a chip that opens nothing.
    const quiet = rows(wrapper).find((r) => r.attributes('data-id') === '11');
    expect(quiet.find('[data-part="reach"]').attributes('disabled')).toBeDefined();
    wrapper.unmount();
  });

  it('jumps to the code at the finding lines', async () => {
    bridge();
    const { wrapper, store } = mountPanel();
    await flushPromises();
    const openFileAt = vi.spyOn(store, 'openFileAt');
    await rows(wrapper)[0].find('[data-part="jump"]').trigger('click');
    expect(openFileAt).toHaveBeenCalledWith('api/convos.js', 40, 42);
    wrapper.unmount();
  });

  it('shows a rule over its noise budget as one summary row', async () => {
    bridge();
    const { wrapper } = mountPanel();
    await flushPromises();
    const summary = wrapper.findAll('[data-test="ap-noise"]');
    expect(summary).toHaveLength(1);
    expect(summary[0].attributes('data-id')).toBe('13');
    expect(summary[0].text()).toContain('12 findings of this rule, over its noise budget of 5: shown as one row (11 more hidden)');
    const row = rows(wrapper).find((r) => r.find('[data-test="ap-noise"]').exists());
    expect(row.attributes('data-id')).toBe('13');
    expect(row.find('[data-part="consequence"]').text()).toBe('A promise is dropped, so its failure is never seen.');
    wrapper.unmount();
  });

  it('shows the empty state with what was checked when nothing is worth flagging', async () => {
    bridge({ findings: [] });
    const { wrapper } = mountPanel();
    await flushPromises();
    expect(rows(wrapper)).toHaveLength(0);
    expect(wrapper.find('[data-test="ap-empty"]').text()).toBe('Checked 4,212 functions against 6 rules. Nothing worth flagging.');
    wrapper.unmount();
  });

  it('draws nothing when the bridge has no anti-pattern answers', async () => {
    window.insight = {};
    const { wrapper } = mountPanel();
    await flushPromises();
    expect(wrapper.find('[data-test="ap-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('Code Quality screen', () => {
  it('shows the Anti-patterns panel', async () => {
    bridge();
    window.insight.quality = {
      stats: vi.fn(async () => ({ commitSha: SHA, available: true, counts: {} })),
      duplication: vi.fn(async () => ({ commitSha: SHA, available: true, total: 0, clusters: [] })),
      deadCode: vi.fn(async () => ({ commitSha: SHA, available: true, total: 0, findings: [] })),
      smells: vi.fn(async () => ({ commitSha: SHA, available: true, total: 0, findings: [], rules: [], languages: [] })),
      docsTodos: vi.fn(async () => ({ commitSha: SHA, available: true, todos: [], tags: [] })),
      untested: vi.fn(async () => ({ commitSha: SHA, available: true, files: [] })),
    };
    const pinia = createPinia();
    useInsightStore(pinia).setState({ screen: 'quality' });
    const wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(wrapper.find('[data-test="ap-panel"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="ap-row"]')).toHaveLength(4);
    wrapper.unmount();
  });
});
