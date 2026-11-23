// @vitest-environment happy-dom
// SECF-012 (epic 29 FR-176): Files marks lines from security:fileLines with a
// security gutter marker, next to and distinct from the secret markers.
// Clicking a marker opens a finding panel with title, confidence, severity,
// evidence, fix and a link to the finding on the Security screen. Opening
// Files from a finding scrolls to and highlights its lines.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { EditorView } from '@codemirror/view';
import FileView from '../../../src/renderer/views/FileView.vue';
import CodeView from '../../../src/renderer/components/CodeView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import {
  securityLineFn, securityPanelView, evidenceLines, SECURITY_SCREEN, SECURITY_SEL_KEY,
} from '../../../src/renderer/lib/securityGutterModel.js';

const SHA = 'b'.repeat(40);
const PATH = 'src/api/users.js';
const CONTENT = [
  "import db from './db.js';",
  'export function find(req) {',
  '  const id = req.query.id;',
  '  return db.query("SELECT * FROM users WHERE id = " + id);',
  '}',
  'export const token = () => Math.random();',
  '',
].join('\n');
const file = (p) => ({ type: 'file', name: p.split('/').pop(), path: p, language: 'javascript', lines: 7, bytes: CONTENT.length, isBinary: false, isGenerated: false });
const TREE = { commitSha: SHA, fileCount: 2, children: [file(PATH), file('src/plain.js')] };

const LINES = {
  path: PATH,
  suppressed: 1,
  lines: [
    { id: 11, line: 4, startLine: 4, endLine: 4, ruleId: 'js.sql-injection', title: 'SQL built from untrusted input', severity: 'critical', confidence: 'high' },
    { id: 12, line: 6, startLine: 6, endLine: 6, ruleId: 'js.insecure-random', title: 'Insecure randomness', severity: 'medium', confidence: 'low' },
  ],
};

const DETAIL = {
  11: {
    ...LINES.lines[0], startLine: 3, endLine: 4, path: PATH, cwe: ['CWE-89'], owasp: 'A03', owaspName: 'Injection',
    evidence: ['source', 'interpolated', 'reach'], entryPointsReached: 4, reach: 'call',
    message: 'User input is concatenated into a SQL query.', fix: 'Use a parameterised query with placeholders.',
  },
  12: {
    ...LINES.lines[1], path: PATH, cwe: ['CWE-338'], owasp: 'A02', owaspName: 'Cryptographic Failures',
    evidence: ['pattern'], entryPointsReached: 0, reach: 'none',
    message: 'Math.random is not cryptographically secure.', fix: 'Use crypto.randomUUID or crypto.getRandomValues.',
  },
};

const SECRET_LINES = {
  path: PATH,
  lines: [{ line: 4, ruleId: 'generic-api-key', ruleLabel: 'Generic high-entropy secret', severity: 'entropy', tone: 'warning', maskedPreview: 'Zx9k****' }],
};

function bridge({ lines = LINES, secrets = null } = {}) {
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: CONTENT }),
      search: async () => [],
      metrics: async () => null,
      history: async () => null,
      blame: async () => null,
    },
    secrets: { fileLines: vi.fn(async (p) => (secrets && p === PATH ? secrets : { path: p, lines: [] })) },
    security: {
      fileLines: vi.fn(async (p) => (lines && p === PATH ? lines : { path: p, suppressed: 0, lines: [] })),
      finding: vi.fn(async (id) => DETAIL[id] ?? null),
    },
  };
  return window.insight.security;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(FileView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete window.insight;
});

describe('securityGutterModel', () => {
  it('maps finding lines to the worst severity, a colour and the findings on that line', () => {
    const fn = securityLineFn(LINES, PATH);
    expect(fn(4)).toMatchObject({ severity: 'critical', fg: 'var(--om-danger)' });
    expect(fn(6)).toMatchObject({ severity: 'medium' });
    expect(fn(4).tip).toContain('SQL built from untrusted input');
    expect(fn(5)).toBeNull();
    const both = securityLineFn({ path: PATH, lines: [{ ...LINES.lines[1], line: 9 }, { ...LINES.lines[0], line: 9 }] }, PATH);
    expect(both(9).severity).toBe('critical');
    expect(both(9).findings.map((f) => f.id)).toEqual([11, 12]);
  });

  it('is null without findings, without an answer or for another path', () => {
    expect(securityLineFn(null, PATH)).toBeNull();
    expect(securityLineFn({ path: PATH, lines: [] }, PATH)).toBeNull();
    expect(securityLineFn(LINES, 'other.js')).toBeNull();
  });

  it('spells out the evidence ladder', () => {
    expect(evidenceLines(['source', 'interpolated', 'reach'], 4, 'call')).toEqual([
      'A request source is in the same function',
      'Argument is built by interpolation',
      'Reached by 4 production entry points (by call)',
    ]);
    expect(evidenceLines(['reach'], 1, 'import')).toEqual(['Reached by 1 production entry point (by import)']);
    expect(evidenceLines(['pattern'], 0, 'none')).toEqual(['Pattern match only']);
    expect(evidenceLines(null)).toEqual([]);
  });

  it('builds the panel from the line findings and their details', () => {
    const mark = securityLineFn(LINES, PATH)(4);
    const loading = securityPanelView(mark, 4, {});
    expect(loading.line).toBe(4);
    expect(loading.findings[0]).toMatchObject({ id: 11, title: 'SQL built from untrusted input', severityLabel: 'CRITICAL', confidenceLabel: 'High confidence', loading: true, fix: null });
    const v = securityPanelView(mark, 4, { 11: DETAIL[11] });
    expect(v.findings[0]).toMatchObject({ loading: false, fix: DETAIL[11].fix, cwe: 'CWE-89' });
    expect(v.findings[0].evidence).toHaveLength(3);
    expect(securityPanelView(null, 4, {})).toBeNull();
  });
});

describe('Files security gutter (SECF-012)', () => {
  it('marks each security finding line in its own gutter, next to and distinct from the secret markers', async () => {
    const api = bridge({ secrets: SECRET_LINES });
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(api.fileLines).toHaveBeenCalledWith(PATH);
    const marks = wrapper.findAll('.cv-security-mark');
    expect(marks.map((m) => m.attributes('data-line'))).toEqual(['4', '6']);
    expect(marks[0].attributes('data-severity')).toBe('critical');
    expect(marks[0].classes()).toContain('mdi-shield-alert');
    expect(marks[0].attributes('style')).toContain('var(--om-danger)');
    expect(marks[1].attributes('data-severity')).toBe('medium');
    // The secret marker on line 4 is separate, in its own gutter, and placed beside the security gutter.
    const secret = wrapper.findAll('.cv-secret-mark');
    expect(secret).toHaveLength(1);
    expect(secret[0].classes()).not.toContain('mdi-shield-alert');
    const gutters = wrapper.findAll('.cm-gutter').map((g) => g.classes());
    const si = gutters.findIndex((c) => c.includes('cv-secret'));
    const ci = gutters.findIndex((c) => c.includes('cv-security'));
    expect(si).toBeGreaterThanOrEqual(0);
    expect(ci).toBe(si + 1);
    expect(wrapper.find('[data-test="security-legend"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('clicking a marker opens the finding panel with title, confidence, severity, evidence, fix and a Security link', async () => {
    const api = bridge();
    const { wrapper, store } = mountView({ fsel: PATH });
    await flushPromises();
    expect(wrapper.find('[data-test="security-panel"]').exists()).toBe(false);
    await wrapper.findAll('.cv-security-mark')[0].trigger('click');
    await flushPromises();
    expect(api.finding).toHaveBeenCalledWith(11);
    const panel = wrapper.find('[data-test="security-panel"]');
    expect(panel.exists()).toBe(true);
    const text = panel.text();
    expect(text).toContain('SQL built from untrusted input');
    expect(text).toContain('CRITICAL');
    expect(text).toContain('High confidence');
    expect(text).toContain('A request source is in the same function');
    expect(text).toContain('Reached by 4 production entry points (by call)');
    expect(text).toContain('Use a parameterised query with placeholders.');
    const link = panel.find('[data-test="security-panel-open"]');
    expect(link.exists()).toBe(true);
    await link.trigger('click');
    expect(store.state.screen).toBe(SECURITY_SCREEN);
    expect(store.state[SECURITY_SEL_KEY]).toBe(11);
    wrapper.unmount();
  });

  it('the panel stays open until closed, and clicking the marker again closes it', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    const mark = wrapper.findAll('.cv-security-mark')[1];
    await mark.trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="security-panel"]').text()).toContain('Insecure randomness');
    expect(wrapper.find('[data-test="security-panel"]').text()).toContain('Pattern match only');
    await wrapper.find('[data-test="security-panel-close"]').trigger('click');
    expect(wrapper.find('[data-test="security-panel"]').exists()).toBe(false);
    await wrapper.findAll('.cv-security-mark')[1].trigger('click');
    expect(wrapper.find('[data-test="security-panel"]').exists()).toBe(true);
    await wrapper.findAll('.cv-security-mark')[1].trigger('click');
    expect(wrapper.find('[data-test="security-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('opening Files from a finding scrolls to and highlights its lines, with its panel open', async () => {
    bridge();
    const scroll = vi.spyOn(EditorView, 'scrollIntoView');
    const { wrapper, store } = mountView({ fsel: 'src/plain.js' });
    await flushPromises();
    store.openFileAt(PATH, 4, 4);
    await flushPromises();
    const cv = wrapper.findComponent(CodeView);
    expect(cv.props('hlA')).toBe(4);
    expect(cv.props('hlB')).toBe(4);
    expect(wrapper.findAll('.cv-cited')).toHaveLength(1);
    const doc = CONTENT.split('\n');
    const pos = doc.slice(0, 3).reduce((n, l) => n + l.length + 1, 0); // start of line 4
    expect(scroll.mock.calls.at(-1)[0]).toBe(pos);
    const panel = wrapper.find('[data-test="security-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('SQL built from untrusted input');
    wrapper.unmount();
  });

  it('renders files without findings as before: no security gutter, legend or panel', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/plain.js' });
    await flushPromises();
    expect(wrapper.findComponent(CodeView).props('security')).toBeNull();
    expect(wrapper.find('.cv-security').exists()).toBe(false);
    expect(wrapper.find('[data-test="security-legend"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="security-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders as before when the security bridge is absent', async () => {
    bridge();
    delete window.insight.security;
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(wrapper.find('.cv-security-mark').exists()).toBe(false);
    wrapper.unmount();
  });
});
