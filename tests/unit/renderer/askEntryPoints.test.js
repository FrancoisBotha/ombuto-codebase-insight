// @vitest-environment happy-dom
// ASK-009 (epic 10 FR-066): "Ask About File" in Files, Ask in the Hotspots
// inspector and ⌘J open Ask with a question pre-filled and scoped to the file.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import FileView from '../../../src/renderer/views/FileView.vue';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import App from '../../../src/renderer/App.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'c'.repeat(40);

function hotspotsBridge() {
  const f = (p, rank) => ({
    rank, path: p, modulePath: 'src', language: 'javascript', lines: 100, loc: 90, functionCount: 2,
    complexitySum: 10, complexityMax: 5, churnCommits: 5, churnLines: 50, firstCommitAt: 1, lastCommitAt: 2,
    codeAgeDays: 3, fixCommits: 1, isTest: false, isGenerated: false,
    metrics: { churn_x_complexity: 50, churn: 5, complexity: 10, code_age: 3, bug_fixes: 1 },
  });
  window.insight = {
    hotspots: {
      summary: vi.fn(async () => ({ commitSha: SHA, metric: 'churn_x_complexity', historyAvailable: true, headCommittedAt: 10, fixKeywords: [], files: [f('src/a.js', 1), f('src/b.js', 2)] })),
      fileTimeline: vi.fn(async () => null),
    },
  };
}

const stubs = { Teleport: true, CodeView: true };

afterEach(() => {
  delete window.insight;
});

describe('Ask entry points (FR-066)', () => {
  it('askAbout(path) opens Ask with a question pre-filled and scoped to the file', () => {
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    store.askAbout('src/x.js');
    expect(store.state.screen).toBe('ask');
    expect(store.state.askPrefill).toMatchObject({ path: 'src/x.js' });
    expect(store.state.askPrefill.question).toContain('src/x.js');
  });

  it('Files → Ask About File opens Ask scoped to the open file', async () => {
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    store.setState({ fsel: 'src/app.js', sel: 'src/app.js' });
    const w = mount(FileView, { global: { plugins: [pinia], directives: { hover: {} }, stubs } });
    await flushPromises();
    await w.findAll('button').find((b) => b.text().includes('Ask About File')).trigger('click');
    expect(store.state.screen).toBe('ask');
    expect(store.state.askPrefill).toMatchObject({ path: 'src/app.js' });
    w.unmount();
  });

  it('Hotspots inspector → Ask opens Ask scoped to the selected file', async () => {
    hotspotsBridge();
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    const w = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs } });
    await flushPromises();
    await w.findAll('[data-test="hs-rank"]')[1].trigger('click');
    await flushPromises();
    await w.findAll('button').find((b) => b.text().trim() === 'Ask').trigger('click');
    expect(store.state.screen).toBe('ask');
    expect(store.state.askPrefill).toMatchObject({ path: 'src/b.js' });
    w.unmount();
  });

  it('⌘J / Ctrl+J opens Ask, pre-filled for the open file on Files', async () => {
    const pinia = createPinia();
    const store = useInsightStore(pinia);
    const w = mount(App, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { ...stubs, AskView: true, FileView: true, OverviewView: true } } });
    await flushPromises();
    store.go('overview');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', ctrlKey: true }));
    expect(store.state.screen).toBe('ask');
    expect(store.state.askPrefill ?? null).toBeNull();

    store.go('file', { fsel: 'src/app.js' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true }));
    expect(store.state.screen).toBe('ask');
    expect(store.state.askPrefill).toMatchObject({ path: 'src/app.js' });
    w.unmount();
  });
});
