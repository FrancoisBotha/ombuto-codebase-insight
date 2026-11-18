// @vitest-environment happy-dom
// SECRT-007 (epic 9 FR-059): Files marks lines with a secret finding in the
// code pane gutter, CRITICAL tone for provider keys and WARNING for
// entropy-only hits. Hovering or selecting a marker shows a finding panel with
// the rule and the masked preview only. The code pane still shows the file as
// committed. Opening Files at a finding's line (the Secrets tab) scrolls to and
// highlights it. Files without findings render as before.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { EditorView } from '@codemirror/view';
import FileView from '../../../src/renderer/views/FileView.vue';
import CodeView from '../../../src/renderer/components/CodeView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { secretLineFn, secretPanelView } from '../../../src/renderer/lib/secretGutterModel.js';

const SHA = 'a'.repeat(40);
const PATH = 'config/app.env';
const AWS_ID = 'AKIAIOSFODNN7EXAMPLE';
const TOKEN = 'Zx9kQ2mP7vR4tL8wN3bY6hJ1';
const CONTENT = `AWS_ACCESS_KEY_ID=${AWS_ID}\nDEBUG=true\napi_token = "${TOKEN}"\nPORT=8080\n`;
const file = (p) => ({ type: 'file', name: p.split('/').pop(), path: p, language: 'plaintext', lines: 4, bytes: CONTENT.length, isBinary: false, isGenerated: false });
const TREE = { commitSha: SHA, fileCount: 2, children: [file(PATH), file('src/plain.js')] };

const LINES = {
  path: PATH,
  lines: [
    { line: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical', maskedPreview: 'AKIA****************' },
    { line: 3, ruleId: 'generic-api-key', ruleLabel: 'Generic high-entropy secret', severity: 'entropy', tone: 'warning', maskedPreview: 'Zx9k********************' },
  ],
};

function bridge(lines = LINES) {
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: CONTENT }),
      search: async () => [],
      metrics: async () => null,
      history: async () => null,
      blame: async () => null,
    },
    secrets: {
      fileLines: vi.fn(async (p) => (lines && p === PATH ? { ...lines, path: p } : { path: p, lines: [] })),
    },
  };
  return window.insight.secrets;
}

function mountView(state = {}, stubs = { Teleport: true }) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(FileView, { global: { plugins: [pinia], directives: { hover: {} }, stubs } });
  return { wrapper, store };
}

afterEach(() => {
  vi.restoreAllMocks();
  delete window.insight;
});

describe('secretGutterModel', () => {
  it('maps finding lines to a tone, a colour token and the findings on that line', () => {
    const fn = secretLineFn(LINES, PATH);
    expect(fn(1)).toMatchObject({ tone: 'critical', fg: 'var(--om-danger)' });
    expect(fn(3)).toMatchObject({ tone: 'warning', fg: 'var(--om-warning)' });
    expect(fn(2)).toBeNull();
    expect(fn(1).findings).toHaveLength(1);
  });

  it('uses CRITICAL when a line has both a provider and an entropy finding', () => {
    const fn = secretLineFn({ path: PATH, lines: [{ ...LINES.lines[1], line: 5 }, { ...LINES.lines[0], line: 5 }] }, PATH);
    expect(fn(5).tone).toBe('critical');
    expect(fn(5).findings).toHaveLength(2);
  });

  it('is null without findings, without an answer or for another path', () => {
    expect(secretLineFn(null, PATH)).toBeNull();
    expect(secretLineFn({ path: PATH, lines: [] }, PATH)).toBeNull();
    expect(secretLineFn(LINES, 'other.js')).toBeNull();
  });

  it('builds the panel from the rule and masked preview only', () => {
    const v = secretPanelView(secretLineFn(LINES, PATH)(1), 1);
    expect(v.line).toBe(1);
    expect(v.findings[0]).toEqual({ key: '1:aws-access-key-id', rule: 'AWS access key ID', label: 'CRITICAL', tone: 'red', preview: 'AKIA****************' });
    expect(secretPanelView(null, 1)).toBeNull();
  });
});

describe('Files secret gutter (FR-059)', () => {
  it('loads the finding lines for the open file and marks each line in the gutter by tone', async () => {
    const api = bridge();
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(api.fileLines).toHaveBeenCalledWith(PATH);
    const marks = wrapper.findAll('.cv-secret-mark');
    expect(marks).toHaveLength(2);
    expect(marks.map((m) => m.attributes('data-line'))).toEqual(['1', '3']);
    expect(marks[0].attributes('data-tone')).toBe('critical');
    expect(marks[0].attributes('style')).toContain('var(--om-danger)');
    expect(marks[1].attributes('data-tone')).toBe('warning');
    expect(marks[1].attributes('style')).toContain('var(--om-warning)');
    expect(wrapper.find('[data-test="secret-legend"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('hovering a marker shows the finding panel with the rule and masked preview only', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(wrapper.find('[data-test="secret-panel"]').exists()).toBe(false);
    await wrapper.findAll('.cv-secret-mark')[0].trigger('mouseenter');
    const panel = wrapper.find('[data-test="secret-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('AWS access key ID');
    expect(panel.text()).toContain('AKIA****************');
    expect(panel.text()).toContain('CRITICAL');
    expect(panel.text()).not.toContain(AWS_ID);
    await wrapper.findAll('.cv-secret-mark')[0].trigger('mouseleave');
    expect(wrapper.find('[data-test="secret-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('selecting a marker keeps the panel open until it is closed', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    const mark = wrapper.findAll('.cv-secret-mark')[1];
    await mark.trigger('click');
    await mark.trigger('mouseleave');
    const panel = wrapper.find('[data-test="secret-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('Generic high-entropy secret');
    expect(panel.text()).toContain('WARNING');
    expect(panel.text()).toContain('Zx9k********************');
    expect(panel.text()).not.toContain(TOKEN);
    await wrapper.find('[data-test="secret-panel-close"]').trigger('click');
    expect(wrapper.find('[data-test="secret-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('still shows the file as committed in the code pane (no in-pane masking)', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(wrapper.findComponent(CodeView).props('code')).toBe(CONTENT);
    const text = wrapper.find('.cm-content').text();
    expect(text).toContain(AWS_ID);
    expect(text).toContain(TOKEN);
    wrapper.unmount();
  });

  it('opening Files at a finding line scrolls to and highlights that line', async () => {
    bridge();
    const scroll = vi.spyOn(EditorView, 'scrollIntoView');
    const { wrapper, store } = mountView({ fsel: 'src/plain.js' });
    await flushPromises();
    store.openFileAt(PATH, 3, 3);
    await flushPromises();
    const cv = wrapper.findComponent(CodeView);
    expect(cv.props('hlA')).toBe(3);
    expect(cv.props('hlB')).toBe(3);
    expect(wrapper.findAll('.cv-cited')).toHaveLength(1);
    expect(scroll).toHaveBeenCalled();
    const doc = CONTENT.split('\n');
    const pos = doc[0].length + 1 + doc[1].length + 1; // start of line 3
    expect(scroll.mock.calls.at(-1)[0]).toBe(pos);
    // The finding on the opened line is shown in the panel.
    const panel = wrapper.find('[data-test="secret-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('Generic high-entropy secret');
    wrapper.unmount();
  });

  it('renders files without findings as before: no secret gutter, legend or panel', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/plain.js' });
    await flushPromises();
    expect(wrapper.findComponent(CodeView).props('secrets')).toBeNull();
    expect(wrapper.find('.cv-secret').exists()).toBe(false);
    expect(wrapper.find('.cv-secret-mark').exists()).toBe(false);
    expect(wrapper.find('[data-test="secret-legend"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="secret-panel"]').exists()).toBe(false);
    expect(wrapper.findAll('.cv-age-bar').length).toBeGreaterThan(0);
    wrapper.unmount();
  });

  it('renders as before when the secrets bridge is absent', async () => {
    bridge();
    delete window.insight.secrets;
    const { wrapper } = mountView({ fsel: PATH });
    await flushPromises();
    expect(wrapper.findComponent(CodeView).props('secrets')).toBeNull();
    expect(wrapper.find('.cv-secret-mark').exists()).toBe(false);
    wrapper.unmount();
  });
});
