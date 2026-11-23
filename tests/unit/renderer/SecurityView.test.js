// @vitest-environment happy-dom
// SECF-011 (epic 29 FR-176, §6): the Security screen. Stat strip, filters
// (severity, confidence, CWE, language, rule, Suppressed (N)), the findings
// table sorted by confidence then severity, confidence and severity badges,
// the detail panel in the §6 order, Open in Files, Suppress… and the empty
// state. Data comes from the SECF-010 security:* bridge.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import SecurityView from '../../../src/renderer/views/SecurityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'e'.repeat(40);

const finding = (over) => ({
  id: 1, ruleId: 'js-sql-string', title: 'SQL built from a string', language: 'javascript',
  path: 'src/db.js', startLine: 5, endLine: 5, cwe: ['CWE-89'], owasp: 'A03',
  severity: 'high', confidence: 'medium', evidence: ['nonliteral'], entryPointsReached: 0, reach: 'none',
  symbolId: null, suppressed: false, suppression: null, ...over,
});

// Deliberately not in display order: the view sorts by confidence then severity.
const FINDINGS = [
  finding({ id: 1, confidence: 'low', severity: 'critical', ruleId: 'py-weak-hash', title: 'Weak hash', language: 'python', path: 'app/crypto.py', startLine: 3, endLine: 3, cwe: ['CWE-328'], owasp: 'A02', evidence: ['pattern'] }),
  finding({ id: 2, confidence: 'high', severity: 'medium', path: 'src/api.js', startLine: 12, endLine: 13, evidence: ['source', 'reach'], entryPointsReached: 4, reach: 'call' }),
  finding({ id: 3, confidence: 'high', severity: 'critical', ruleId: 'py-shell', title: 'Shell command from a variable', language: 'python', path: 'app/run.py', startLine: 8, endLine: 8, cwe: ['CWE-78'], evidence: ['nonliteral', 'reach'], entryPointsReached: 1, reach: 'call' }),
  finding({ id: 4, confidence: 'medium', severity: 'high' }),
  finding({ id: 5, confidence: 'high', severity: 'high', suppressed: true, suppression: 'inline', path: 'src/old.js' }),
];

const CONTENT = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');

function stats(findings) {
  const live = findings.filter((x) => !x.suppressed);
  const count = (k, v) => live.filter((x) => x[k] === v).length;
  return {
    commitSha: SHA, total: live.length, suppressed: findings.length - live.length,
    bySeverity: { critical: count('severity', 'critical'), high: count('severity', 'high'), medium: count('severity', 'medium'), low: count('severity', 'low') },
    byConfidence: { high: count('confidence', 'high'), medium: count('confidence', 'medium'), low: count('confidence', 'low') },
    byCwe: [], byLanguage: [],
  };
}

function bridge({ findings = FINDINGS } = {}) {
  window.insight = {
    security: {
      stats: vi.fn(async () => stats(findings)),
      findings: vi.fn(async () => ({ commitSha: SHA, total: findings.length, findings })),
      finding: vi.fn(async (id) => {
        const x = findings.find((y) => y.id === id);
        return x ? {
          ...x, message: 'Text is joined into SQL.', fix: 'Use a parameterised query.', owaspName: 'Injection', symbol: null,
          entryPoints: x.entryPointsReached ? [{ entryId: 'e1', kind: 'http', rule: 'express', label: 'GET /users', path: 'src/routes.js', line: 4, reach: 'call' }] : [],
        } : null;
      }),
      fileLines: vi.fn(async () => null),
    },
    files: {
      content: vi.fn(async (p) => ({ path: p, language: 'javascript', content: CONTENT, isBinary: false })),
    },
    settings: {
      addSecuritySuppression: vi.fn(async (rule) => ({ ok: true, rules: [rule], pending: true })),
    },
  };
}

function mountView(state) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'security', ...(state || {}) });
  const wrapper = mount(SecurityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const rows = (w) => w.findAll('[data-test="sec-row"]');
const rowIds = (w) => rows(w).map((r) => Number(r.attributes('data-id')));
const select = async (w, name, value) => {
  await w.find(`[data-test="sec-filter"][data-filter="${name}"]`).setValue(value);
  await flushPromises();
};

describe('SecurityView', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows the stat strip by severity and confidence, plus the suppressed count', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const v = Object.fromEntries(wrapper.findAll('[data-test="sec-stat"]').map((c) => [c.attributes('data-k'), c.find('[data-test="sec-stat-v"]').text()]));
    expect(v).toMatchObject({
      'sev-critical': '2', 'sev-high': '1', 'sev-medium': '1', 'sev-low': '0',
      'conf-high': '2', 'conf-medium': '1', 'conf-low': '1', suppressed: '1',
    });
    wrapper.unmount();
  });

  it('lists findings sorted by confidence then severity, with the table columns', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('[data-test="sec-col"]').map((c) => c.text())).toEqual(['Confidence', 'Severity', 'Rule', 'Location', 'CWE', 'Reach']);
    expect(rowIds(wrapper)).toEqual([3, 2, 4, 1]);
    const r = rows(wrapper)[1];
    expect(r.find('[data-test="sec-title"]').text()).toBe('SQL built from a string');
    expect(r.find('[data-test="sec-loc"]').text()).toBe('src/api.js:12');
    expect(r.find('[data-test="sec-cwe"]').text()).toBe('CWE-89');
    expect(r.find('[data-test="sec-reach"]').text()).toBe('4 routes');
    expect(rows(wrapper)[2].find('[data-test="sec-reach"]').text()).toBe('—');
    wrapper.unmount();
  });

  it('uses red, amber and neutral confidence badges (low labelled "signal") and the severity tones', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const conf = (i) => rows(wrapper)[i].find('[data-test="sec-conf"] .om-badge');
    expect(conf(0).classes()).toContain('om-tone-red');
    expect(conf(2).classes()).toContain('om-tone-yellow');
    expect(conf(3).classes()).toContain('om-tone-neutral');
    expect(rows(wrapper)[3].find('[data-test="sec-conf"]').text()).toMatch(/signal/i);
    const sev = (i) => rows(wrapper)[i].find('[data-test="sec-sev"]');
    expect(sev(0).classes()).toContain('om-tone-red');
    expect(sev(1).classes()).toContain('om-tone-yellow');
    expect(sev(2).classes()).toContain('om-tone-orange');
    wrapper.unmount();
  });

  it('filters by severity, confidence, CWE, language and rule', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await select(wrapper, 'severity', 'critical');
    expect(rowIds(wrapper)).toEqual([3, 1]);
    await select(wrapper, 'severity', '');
    await select(wrapper, 'confidence', 'high');
    expect(rowIds(wrapper)).toEqual([3, 2]);
    await select(wrapper, 'confidence', '');
    await select(wrapper, 'cwe', 'CWE-89');
    expect(rowIds(wrapper)).toEqual([2, 4]);
    await select(wrapper, 'cwe', '');
    await select(wrapper, 'language', 'python');
    expect(rowIds(wrapper)).toEqual([3, 1]);
    await select(wrapper, 'rule', 'py-weak-hash');
    expect(rowIds(wrapper)).toEqual([1]);
    expect(store.state.secF).toMatchObject({ language: 'python', rule: 'py-weak-hash' });
    wrapper.unmount();
  });

  it('hides suppressed findings behind "Suppressed (N)", which shows them with their reason', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(rowIds(wrapper)).not.toContain(5);
    const toggle = wrapper.find('[data-test="sec-suppressed"]');
    expect(toggle.text()).toBe('Suppressed (1)');
    await toggle.trigger('click');
    await flushPromises();
    expect(rowIds(wrapper)).toEqual([5]);
    expect(rows(wrapper)[0].text()).toMatch(/inline/i);
    wrapper.unmount();
  });

  it('shows the detail panel in order: title, badges, evidence, code, fix, CWE/OWASP, Suppress…', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await rows(wrapper)[1].trigger('click');
    await flushPromises();
    expect(store.state.secSel).toBe(2);
    const d = wrapper.find('[data-test="sec-detail"]');
    expect(d.findAll('[data-part]').map((p) => p.attributes('data-part'))).toEqual(['title', 'badges', 'evidence', 'code', 'fix', 'class', 'suppress']);
    expect(d.find('[data-part="title"]').text()).toContain('SQL built from a string');
    expect(d.find('[data-part="evidence"]').text()).toContain('Why we think so');
    expect(d.find('[data-part="evidence"]').text()).toMatch(/request source/i);
    expect(d.find('[data-part="evidence"]').text()).toMatch(/4 routes/);
    const hits = d.findAll('[data-test="sec-code-line"][data-hit="true"]').map((l) => l.attributes('data-n'));
    expect(hits).toEqual(['12', '13']);
    expect(d.find('[data-part="fix"]').text()).toContain('Use a parameterised query.');
    expect(d.find('[data-part="class"]').text()).toContain('CWE-89 · OWASP A03:2021 Injection');
    wrapper.unmount();
  });

  it('Suppress… shows the inline comment and adds a repo rule', async () => {
    bridge();
    const { wrapper } = mountView({ secSel: 1 });
    await flushPromises();
    await wrapper.find('[data-test="sec-suppress"]').trigger('click');
    expect(wrapper.find('[data-test="sec-comment"]').text()).toBe('# insight-ignore: py-weak-hash');
    const add = wrapper.find('[data-test="sec-add-rule"]');
    expect(add.text()).toBe('Add repo rule');
    await add.trigger('click');
    await flushPromises();
    expect(window.insight.settings.addSecuritySuppression).toHaveBeenCalledWith({ ruleId: 'py-weak-hash', path: 'app/crypto.py' });
    wrapper.unmount();
  });

  it('opens Files at the finding lines from every row and from the detail panel', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const spy = vi.spyOn(store, 'openFileAt');
    const opens = wrapper.findAll('[data-test="sec-open"]');
    expect(opens).toHaveLength(4);
    expect(opens.every((b) => b.text().includes('Open in Files'))).toBe(true);
    await opens[1].trigger('click');
    expect(spy).toHaveBeenCalledWith('src/api.js', 12, 13);
    expect(store.state.screen).toBe('file');
    expect(store.state.fhl).toMatchObject({ path: 'src/api.js', startLine: 12, endLine: 13 });
    wrapper.unmount();

    const again = mountView({ secSel: 3 });
    await flushPromises();
    const spy2 = vi.spyOn(again.store, 'openFileAt');
    await again.wrapper.find('[data-test="sec-detail-open"]').trigger('click');
    expect(spy2).toHaveBeenCalledWith('app/run.py', 8, 8);
    again.wrapper.unmount();
  });

  it('shows the heuristic empty state when nothing was found', async () => {
    bridge({ findings: [] });
    const { wrapper } = mountView();
    await flushPromises();
    const empty = wrapper.find('[data-test="sec-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("No likely security issues found for this commit. This is a heuristic scan — it doesn't prove the code is safe.");
    expect(rows(wrapper)).toHaveLength(0);
    wrapper.unmount();
  });
});
