// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import ComplexityView from '../../../src/renderer/views/ComplexityView.vue';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import HistoryView from '../../../src/renderer/views/HistoryView.vue';
import ArchitectureView from '../../../src/renderer/views/ArchitectureView.vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import AskView from '../../../src/renderer/views/AskView.vue';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import ReportView from '../../../src/renderer/views/ReportView.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import WelcomeView from '../../../src/renderer/views/WelcomeView.vue';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';
import FileView from '../../../src/renderer/views/FileView.vue';

const BANNER = '.om-prototype-banner';
const TEXT = 'Prototype — this screen shows sample data, not your repository';

function mountView(component) {
  return mount(component, {
    global: {
      plugins: [createPinia()],
      directives: { hover: {} },
      stubs: { Teleport: true, CodeView: true },
    },
  });
}

const WITH_BANNER = [
  ['Report', ReportView],
];

const WITHOUT_BANNER = [
  ['Diagrams (CDIAG-009)', DiagramsView], ['Ask (ASK-009)', AskView], ['Architecture · Module Graph', ArchitectureView], ['Welcome', WelcomeView], ['Indexing', IndexingView], ['Inventory', InventoryView], ['File', FileView],
  ['Complexity', ComplexityView], ['Hotspots', HotspotsView], ['History', HistoryView],
  ['Overview', OverviewView], ['Quality', QualityView], ['Deps', DepsView],
];

describe('Prototype banner placement', () => {
  afterEach(() => {
    delete window.insight;
  });

  describe.each(WITH_BANNER)('%s view', (_name, component) => {
    it('shows exactly one prototype banner with the notice text', () => {
      const wrapper = mountView(component);
      const banners = wrapper.findAll(BANNER);
      expect(banners).toHaveLength(1);
      expect(banners[0].text()).toBe(TEXT);
      wrapper.unmount();
    });
  });

  describe.each(WITHOUT_BANNER)('%s view', (_name, component) => {
    it('shows no prototype banner', () => {
      const wrapper = mountView(component);
      expect(wrapper.findAll(BANNER)).toHaveLength(0);
      wrapper.unmount();
    });
  });

  it('Architecture keeps the banner on C4 · Containers only (epic 6)', async () => {
    const pinia = createPinia();
    const wrapper = mount(ArchitectureView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    useInsightStore(pinia).setState({ arch: 'c4' });
    await nextTick();
    const banners = wrapper.findAll(BANNER);
    expect(banners).toHaveLength(1);
    expect(banners[0].text()).toBe(TEXT);
    wrapper.unmount();
  });

  // Epic 14 (TREND-007): the Analysis card lost its banner, so Settings has
  // none on any LLM Provider tab. Epic 17 (CDIAG-009) removed it from
  // Diagrams. Only Share Report and Architecture C4 keep the Prototype banner.
  it.each(['embedded', 'ollama', 'openrouter', 'cloud', 'cli'])('Settings shows no Prototype banner on the %s tab (TREND-007)', async (ptab) => {
    const pinia = createPinia();
    useInsightStore(pinia).setState({ ptab });
    const wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await nextTick();
    expect(wrapper.findAll(BANNER)).toHaveLength(0);
    wrapper.unmount();
  });
});
