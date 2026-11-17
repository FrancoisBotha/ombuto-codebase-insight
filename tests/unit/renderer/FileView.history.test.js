// @vitest-environment happy-dom
// Files History tab (HSPOT-005, FR-022, FR-023): monthly change bars and the
// commits that touched the file (subject, author, date, +/−) from the
// files:history query, and "History unavailable" with the reason when the
// history status says history could not be read.
import { describe, it, expect, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { SHALLOW_REASON } from '../../../src/worker/stages/extractHistory.js';

const SHA = 'a'.repeat(40);
const file = (path) => ({
  type: 'file', name: path.slice(path.lastIndexOf('/') + 1), path,
  language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false,
});
const TREE = { commitSha: SHA, fileCount: 1, children: [file('src/app.js')] };
const t = (y, m, d) => Date.UTC(y, m - 1, d) / 1000;

const HISTORY = {
  commitSha: SHA, path: 'src/app.js', historyAvailable: true,
  months: [{ month: '2026-01', commits: 1 }, { month: '2026-02', commits: 0 }, { month: '2026-03', commits: 2 }],
  commits: [
    { sha: '1'.repeat(40), subject: 'Fix the rounding bug', authorName: 'Ann Author', authoredAt: t(2026, 3, 20), committedAt: t(2026, 3, 20), path: 'src/app.js', oldPath: null, changeType: 'M', linesAdded: 12, linesDeleted: 4, isFix: true },
    { sha: '2'.repeat(40), subject: 'Tidy imports', authorName: 'Bo Builder', authoredAt: t(2026, 3, 2), committedAt: t(2026, 3, 2), path: 'src/app.js', oldPath: null, changeType: 'M', linesAdded: 1, linesDeleted: 1, isFix: false },
    { sha: '3'.repeat(40), subject: 'Initial import', authorName: 'Ann Author', authoredAt: t(2026, 1, 9), committedAt: t(2026, 1, 9), path: 'src/start.js', oldPath: null, changeType: 'A', linesAdded: 40, linesDeleted: 0, isFix: false },
  ],
};

const OK = { commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' };
const SHALLOW = { commitSha: SHA, available: false, reason: 'shallow', message: SHALLOW_REASON, stageStatus: 'skipped' };

function bridge({ status = OK, history = HISTORY } = {}) {
  const calls = [];
  window.insight = {
    files: {
      tree: async () => TREE,
      content: async (p) => ({ ...file(p), content: 'a\nb\nc\n' }),
      search: async () => [],
      metrics: async () => null,
      history: async (p) => { calls.push(p); return history ? { ...history, path: p } : null; },
    },
    history: { status: async () => status },
  };
  return calls;
}

function mountView(state = {}) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState(state);
  const wrapper = mount(FileView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } },
  });
  return { wrapper, store };
}

const historyTab = (wrapper) => wrapper.findAll('button').find((b) => b.text() === 'History');

describe('FileView History tab', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('shows monthly change bars and the commit list from files:history', async () => {
    const calls = bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js' });
    await flushPromises();
    await historyTab(wrapper).trigger('click');
    await flushPromises();

    expect(calls).toContain('src/app.js');
    const bars = wrapper.findAll('[data-month-bar]');
    expect(bars).toHaveLength(3);
    expect(bars[2].attributes('title')).toBe('2 commits · Mar ’26');
    expect(bars[2].attributes('style')).toContain('height: 100%');
    expect(wrapper.find('[data-months]').text()).toContain('Jan ’26');
    expect(wrapper.find('[data-months]').text()).toContain('Mar ’26');

    const rows = wrapper.findAll('[data-commit-row]');
    expect(rows).toHaveLength(3);
    const first = rows[0].text();
    expect(first).toContain('Fix the rounding bug');
    expect(first).toContain('Ann Author');
    expect(first).toContain('2026-03-20');
    expect(first).toContain('1111111');
    expect(first).toContain('+12');
    expect(first).toContain('−4');
    // The oldest commit touched the file under its earlier name.
    expect(rows[2].text()).toContain('src/start.js');
    expect(wrapper.text()).not.toContain('Not analysed yet');
    expect(wrapper.text()).not.toContain('History unavailable');
    wrapper.unmount();
  });

  it('opens straight on the History tab when ftab is history', async () => {
    bridge();
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'history' });
    await flushPromises();
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(3);
    wrapper.unmount();
  });

  it('says so when no commit touched the file', async () => {
    bridge({ history: { ...HISTORY, months: [], commits: [] } });
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'history' });
    await flushPromises();
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(0);
    expect(wrapper.text()).toMatch(/No commits/i);
    wrapper.unmount();
  });

  it('shows "History unavailable" with the reason on a shallow clone', async () => {
    bridge({ status: SHALLOW, history: { ...HISTORY, historyAvailable: false, months: [], commits: [] } });
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'history' });
    await flushPromises();
    const panel = wrapper.find('[data-history-unavailable]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain('History unavailable');
    expect(panel.text()).toContain('shallow clone');
    expect(wrapper.findAll('[data-commit-row]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('never offers an active Fetch Full History control', async () => {
    bridge({ status: SHALLOW, history: { ...HISTORY, historyAvailable: false, months: [], commits: [] } });
    const { wrapper } = mountView({ fsel: 'src/app.js', ftab: 'history' });
    await flushPromises();
    for (const b of wrapper.findAll('button').filter((x) => /Fetch Full History/i.test(x.text()))) {
      expect(b.attributes('disabled')).toBeDefined();
    }
    wrapper.unmount();
  });
});
