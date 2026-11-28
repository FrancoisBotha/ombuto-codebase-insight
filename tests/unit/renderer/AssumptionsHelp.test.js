// @vitest-environment happy-dom
// XLAP-029 (epic 41 §3.7a, FR-219): the Assumptions & scoring help screen.
//   AC1  the help panel renders the register grouped by area, a card per
//        health sub-score and per Code Quality part, and the scoring-method
//        history;
//   AC2  Code Quality, Overview and each Overview score bar link to it
//        (requestOpenAssumptions → helpStore.openAssumptions).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import HelpPanel from '../../../src/renderer/components/help/HelpPanel.vue';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useHelpStore } from '../../../src/renderer/stores/helpStore.js';
import { OPEN_ASSUMPTIONS_EVENT, requestOpenAssumptions } from '../../../src/renderer/lib/helpEvents.js';
import { assumptionsHelp, registerEntries } from '../../../src/shared/help/assumptionsHelp.js';
import * as healthScore from '../../../src/shared/report/healthScore.js';

const SHA = 'c0ffee1'.padEnd(40, '0');

let wrapper;
let events;
const onAssumptions = (e) => events.push(e.detail);

beforeEach(() => {
  setActivePinia(createPinia());
  events = [];
  window.addEventListener(OPEN_ASSUMPTIONS_EVENT, onAssumptions);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  window.removeEventListener(OPEN_ASSUMPTIONS_EVENT, onAssumptions);
  delete window.insight;
  delete Element.prototype.scrollIntoView;
});

const panelBridge = () => {
  window.insight = { settings: { helpPanel: vi.fn(async () => ({ open: false, width: 340 })), setHelpPanel: vi.fn(async (p) => p) } };
};

describe('Assumptions & scoring help screen (AC1)', () => {
  it('renders every sub-score, every quality part, the history and the whole register grouped by area', async () => {
    panelBridge();
    useInsightStore().go('overview');
    const help = useHelpStore();
    help.openAssumptions();
    wrapper = mount(HelpPanel, { attachTo: document.body, global: { stubs: { HelpChat: true } } });
    await flushPromises();
    expect(wrapper.get('[data-help-title]').text()).toBe('Assumptions & scoring');
    const cards = wrapper.findAll('[data-assumptions-card]').map((c) => c.attributes('data-assumptions-card'));
    for (const k of Object.keys(healthScore.WEIGHTS)) expect(cards).toContain(`health.${k}`);
    for (const k of Object.keys(healthScore.QUALITY_PARTS)) expect(cards).toContain(`quality.${k}`);
    const tests = wrapper.get('[data-assumptions-card="quality.tests"]');
    for (const f of ['weight', 'limit', 'formula', 'counts', 'notCounted', 'inputs']) expect(tests.find(`[data-field="${f}"]`).exists(), f).toBe(true);
    expect(wrapper.get('[data-assumptions-history]').text()).toContain(healthScore.WEIGHTS_VERSION);
    const areas = wrapper.findAll('[data-assumptions-area]').map((a) => a.attributes('data-assumptions-area'));
    expect(areas).toEqual(assumptionsHelp().areas.map((a) => a.area));
    expect(wrapper.findAll('[data-assumption-id]').length).toBe(registerEntries().length);
  });

  it('goes back to the screen help, and follows the screen', async () => {
    panelBridge();
    const store = useInsightStore();
    store.go('quality');
    const help = useHelpStore();
    help.openAssumptions('quality.tests');
    wrapper = mount(HelpPanel, { attachTo: document.body, global: { stubs: { HelpChat: true } } });
    await flushPromises();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(wrapper.get('[data-assumptions-card="quality.tests"]').attributes('data-focused')).toBe('true');
    await wrapper.get('[data-assumptions-back]').trigger('click');
    expect(wrapper.get('[data-help-title]').text()).toBe('Code Quality');
    help.openAssumptions();
    await flushPromises();
    store.go('overview');
    await flushPromises();
    expect(help.topic).toBeNull();
    expect(wrapper.get('[data-help-title]').text()).toBe('Overview');
  });

  it('opens from the window event and from the screen help', async () => {
    panelBridge();
    useInsightStore().go('quality');
    const help = useHelpStore();
    requestOpenAssumptions('quality.antipatterns');
    expect(events).toEqual([{ anchor: 'quality.antipatterns' }]);
    help.openAssumptions(events[0].anchor);
    expect(help.open).toBe(true);
    expect(help.tab).toBe('about');
    expect(help.topic).toBe('assumptions');
    expect(help.assumptionsFocus).toMatchObject({ id: 'quality.antipatterns' });
    help.closeAssumptions();
    wrapper = mount(HelpPanel, { attachTo: document.body, global: { stubs: { HelpChat: true } } });
    await flushPromises();
    await wrapper.get('[data-help-assumptions-link]').trigger('click');
    expect(wrapper.get('[data-help-title]').text()).toBe('Assumptions & scoring');
  });
});

function overviewBridge() {
  window.insight = {
    explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
    overview: {
      summary: vi.fn(async () => ({
        commitSha: SHA, available: true, generatedAt: 1, healthScore: 66, tone: { tone: 'yellow', label: 'FAIR' }, weightsVersion: 'provisional-8', provisional: true,
        summary: { files: 2, loc: 100, languages: [], contributors: 1, activeContributors: 1, commits: 3, firstCommitAt: 1, ageDays: 40 },
        subscores: [
          { key: 'complexity', label: 'Complexity', status: 'analysed', score: 80, tone: 'green', detail: {} },
          { key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow', detail: { parts: { duplication: 90, dead_code: 80, antipatterns: 75, docs_todo: 100, tests: 50 }, part_weights: {} } },
          { key: 'secrets', label: 'Secrets', status: 'not_analysed', score: null, tone: 'neutral', detail: {} },
        ],
      })),
      risks: vi.fn(async () => ({ commitSha: SHA, risks: [] })),
      topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
    },
    trends: {
      health: vi.fn(async () => ({ commitSha: SHA, hasTrend: false })),
      risks: vi.fn(async () => ({ commitSha: SHA, hasTrend: false })),
    },
    run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
  };
}

describe('links to Assumptions & scoring (AC2)', () => {
  it('Overview links to it from the health score and from each score bar', async () => {
    overviewBridge();
    const pinia = createPinia();
    setActivePinia(pinia);
    wrapper = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    await wrapper.get('[data-test="ov-assumptions-link"]').trigger('click');
    expect(events.at(-1)).toEqual({ anchor: 'health' });
    const bars = wrapper.findAll('[data-test="ov-subscore-assumptions"]');
    expect(bars.map((b) => b.attributes('data-anchor'))).toEqual(['health.complexity', 'health.quality', 'health.secrets']);
    const before = useInsightStore().scr;
    await bars[1].trigger('click');
    expect(events.at(-1)).toEqual({ anchor: 'health.quality' });
    expect(useInsightStore().scr).toBe(before); // the bar's own link does not also open the sub-score's screen
  });

  it('Code Quality links to it', async () => {
    window.insight = {};
    const pinia = createPinia();
    setActivePinia(pinia);
    wrapper = mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    await wrapper.get('[data-test="q-assumptions-link"]').trigger('click');
    expect(events.at(-1)).toEqual({ anchor: 'quality' });
  });
});
