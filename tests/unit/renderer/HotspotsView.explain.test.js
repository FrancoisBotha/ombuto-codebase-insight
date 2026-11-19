// @vitest-environment happy-dom
// AIEXP-004 (epic 12 FR-076, FR-081, NFR-021): Explain This Hotspot in the
// Hotspots inspector. The button and ⌘E / Ctrl+E request an explanation of
// the selected file; the AI block runs idle → loading → result with the 💡
// suggestion line and provider, model, commit and date; a stored explanation
// shows on reselect; Regenerate replaces it; guard / cancel / provider
// failures show inline; report_hotspot.reason and the metric cells stay
// outside the AI block.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'c0ffee1234'.padEnd(40, '0');
const AT = Math.floor(Date.UTC(2026, 10, 18, 12) / 1000);
const REASON = 'High churn (30 commits) on high complexity (80)';

const FILES = [
  { rank: 1, path: 'src/core/engine.js', loc: 900, complexitySum: 80, churnCommits: 30, codeAgeDays: 3, fixCommits: 9, reason: REASON },
  { rank: 2, path: 'src/ui/panel.js', loc: 300, complexitySum: 10, churnCommits: 5, codeAgeDays: 200, fixCommits: 0, reason: 'Moderate churn' },
].map((f) => ({
  ...f, modulePath: f.path.split('/').slice(0, -1).join('/'), language: 'javascript', lines: f.loc,
  metrics: { churn_x_complexity: f.churnCommits * f.complexitySum },
}));

const explanation = (path, over = {}) => ({
  kind: 'hotspot', target: path,
  bodyMd: `${path} is risky because it changes often.\n\n💡 Suggestion: Add tests around the main loop.`,
  provider: 'anthropic', model: 'claude-sonnet-5-5', commitSha: SHA, createdAt: AT, guardLogId: 4, cached: false, ...over,
});

function bridge(explanations = {}) {
  window.insight = {
    hotspots: {
      summary: vi.fn(async (o) => ({
        commitSha: SHA, metric: o?.metric, historyAvailable: true, headCommittedAt: AT, fixKeywords: ['fix'], files: FILES,
      })),
      fileTimeline: vi.fn(async () => null),
    },
    explanations: {
      get: vi.fn(async () => ({ ok: true, explanation: null })),
      generate: vi.fn(async (req) => ({ ok: true, explanation: explanation(req.target) })),
      ...explanations,
    },
  };
  return window.insight;
}

function mountView() {
  const pinia = createPinia();
  const wrapper = mount(HotspotsView, {
    attachTo: document.body,
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  return { wrapper, store: useInsightStore(pinia) };
}

const block = (w) => w.find('[data-test="hs-explain"]');
const explainBtn = (w) => w.find('[data-test="hs-explain-btn"]');

afterEach(() => {
  delete window.insight;
  document.body.innerHTML = '';
});

describe('Explain This Hotspot', () => {
  it('has an Explain This Hotspot button that runs idle → loading → result (AC1, AC2, AC3)', async () => {
    let finish;
    const api = bridge({
      generate: vi.fn((req) => new Promise((r) => { finish = () => r({ ok: true, explanation: explanation(req.target) }); })),
    });
    const { wrapper } = mountView();
    await flushPromises();
    expect(explainBtn(wrapper).exists()).toBe(true);
    expect(explainBtn(wrapper).text()).toContain('Explain This Hotspot');
    expect(explainBtn(wrapper).attributes('disabled')).toBeUndefined();
    expect(block(wrapper).text()).not.toMatch(/Not analysed yet|Not available yet/);

    await explainBtn(wrapper).trigger('click');
    await flushPromises();
    expect(api.explanations.generate).toHaveBeenCalledWith({ kind: 'hotspot', target: 'src/core/engine.js', regenerate: false });
    expect(block(wrapper).find('[data-test="hs-explain-loading"]').exists()).toBe(true);

    finish();
    await flushPromises();
    const result = block(wrapper).find('[data-test="hs-explain-result"]');
    expect(result.exists()).toBe(true);
    expect(result.text()).toContain('src/core/engine.js is risky because it changes often.');
    expect(result.find('[data-test="hs-explain-suggestion"]').text()).toContain('Add tests around the main loop.');
    expect(result.find('.mdi-lightbulb-on-outline').exists()).toBe(true);
    const meta = result.find('[data-test="hs-explain-meta"]').text();
    expect(result.text()).toMatch(/\bAI\b/);
    expect(meta).toContain('Anthropic');
    expect(meta).toContain('claude-sonnet-5-5');
    expect(meta).toContain('c0ffee1');
    expect(meta).toContain('2026-11-18');
    wrapper.unmount();
  });

  it('⌘E and Ctrl+E explain the selected hotspot (AC1)', async () => {
    const api = bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    store.setState({ sel: 'src/ui/panel.js' });
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true }));
    await flushPromises();
    expect(api.explanations.generate).toHaveBeenLastCalledWith({ kind: 'hotspot', target: 'src/ui/panel.js', regenerate: false });
    expect(block(wrapper).find('[data-test="hs-explain-result"]').text()).toContain('src/ui/panel.js is risky');

    store.setState({ sel: 'src/core/engine.js' });
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', metaKey: true, bubbles: true }));
    await flushPromises();
    expect(api.explanations.generate).toHaveBeenLastCalledWith({ kind: 'hotspot', target: 'src/core/engine.js', regenerate: false });
    wrapper.unmount();
  });

  it('an explain request from the command palette (explain: request) runs for the selected file', async () => {
    const api = bridge();
    const pinia = createPinia();
    useInsightStore(pinia).setState({ sel: 'src/ui/panel.js', explain: 'request' });
    const wrapper = mount(HotspotsView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(api.explanations.generate).toHaveBeenCalledWith({ kind: 'hotspot', target: 'src/ui/panel.js', regenerate: false });
    wrapper.unmount();
  });

  it('shows a stored explanation straight away and offers Regenerate, which replaces it (AC4)', async () => {
    const api = bridge({
      get: vi.fn(async (req) => ({ ok: true, explanation: req.target === 'src/core/engine.js' ? explanation(req.target, { cached: true }) : null })),
      generate: vi.fn(async (req) => ({
        ok: true, explanation: explanation(req.target, { bodyMd: 'Fresh take.\n💡 Suggestion: Split it.' }),
      })),
    });
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(api.explanations.get).toHaveBeenCalledWith({ kind: 'hotspot', target: 'src/core/engine.js' });
    expect(block(wrapper).find('[data-test="hs-explain-result"]').exists()).toBe(true);
    expect(api.explanations.generate).not.toHaveBeenCalled();

    await block(wrapper).find('[data-test="hs-explain-regenerate"]').trigger('click');
    await flushPromises();
    expect(api.explanations.generate).toHaveBeenCalledWith({ kind: 'hotspot', target: 'src/core/engine.js', regenerate: true });
    expect(block(wrapper).text()).toContain('Fresh take.');
    expect(block(wrapper).text()).not.toContain('is risky because');

    // Reselect: away and back shows the replaced explanation at once.
    store.setState({ sel: 'src/ui/panel.js' });
    await flushPromises();
    expect(explainBtn(wrapper).exists()).toBe(true);
    store.setState({ sel: 'src/core/engine.js' });
    await wrapper.vm.$nextTick();
    expect(block(wrapper).text()).toContain('Fresh take.');
    wrapper.unmount();
  });

  it('keeps report_hotspot.reason and the metric cells outside the AI block (AC5)', async () => {
    bridge({
      generate: vi.fn(async (req) => ({ ok: true, explanation: explanation(req.target, { bodyMd: 'AI says otherwise.\n💡 Suggestion: x' }) })),
    });
    const { wrapper } = mountView();
    await flushPromises();
    const reason = wrapper.find('[data-test="hs-reason"]');
    expect(reason.exists()).toBe(true);
    expect(reason.text()).toContain(REASON);
    await explainBtn(wrapper).trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-test="hs-reason"]').text()).toContain(REASON);
    expect(wrapper.find('[data-test="hs-reason"]').text()).not.toContain('AI says otherwise');
    expect(block(wrapper).find('[data-test="hs-reason"]').exists()).toBe(false);
    expect(block(wrapper).findAll('[data-test="hs-cell"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="hs-cell"][data-key="Complexity"]').text()).toContain('80');
    wrapper.unmount();
  });

  it.each([
    ['guard_blocked', 'The outbound guard blocked the request.', /blocked by the outbound guard/i],
    ['cancelled', 'Cancelled. Nothing was sent.', /cancelled/i],
    ['provider_failed', 'HTTP 503 from the provider', /HTTP 503 from the provider/],
  ])('shows an inline message in the AI block on %s (AC6)', async (code, message, pattern) => {
    bridge({ generate: vi.fn(async () => ({ ok: false, code, message, guardLogId: null })) });
    const { wrapper } = mountView();
    await flushPromises();
    await explainBtn(wrapper).trigger('click');
    await flushPromises();
    const err = block(wrapper).find('[data-test="hs-explain-error"]');
    expect(err.exists()).toBe(true);
    expect(err.text()).toMatch(pattern);
    expect(explainBtn(wrapper).exists()).toBe(true);
    wrapper.unmount();
  });
});
