// @vitest-environment happy-dom
// HELP-006 (epic 21 FR-144, FR-145): the help panel shell. A "?" button in the
// title bar, F1, Ctrl/Cmd+/ and the command palette "Help" entry toggle it; it
// sits beside the screen (pushing it, never overlapping), is 340 px by default
// and resizes by drag within 280–560 px; its open state and width persist in
// main's app settings; it follows the current screen; and its About tab
// renders the screen's help plus "Metrics on this screen" from the glossary.
// MetricTip's "More in help" opens it on About at that metric.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import App from '../../../src/renderer/App.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { palItems } from '../../../src/renderer/lib/palette.js';
import { requestOpenHelp } from '../../../src/renderer/lib/helpEvents.js';
import { metricsForScreen } from '../../../src/shared/help/glossary.js';

const VIEW_STUBS = Object.fromEntries(
  ['Welcome', 'Indexing', 'Overview', 'Inventory', 'Architecture', 'Complexity', 'Quality', 'Deps', 'Hotspots', 'History', 'Ask', 'Diagrams', 'File', 'Report', 'Settings'].map(
    (n) => [n + 'View', { template: `<div data-view="${n}"></div>` }],
  ),
);

let pinia;
let wrapper;
let settings;

function bridge(stored = { open: false, width: 340 }) {
  settings = {
    helpPanel: vi.fn(async () => ({ ...stored })),
    setHelpPanel: vi.fn(async (patch) => ({ ...stored, ...patch })),
  };
  // No providers bridge: no AI provider configured.
  return { getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }), settings };
}

async function mountApp(stored) {
  window.insight = bridge(stored);
  wrapper = mount(App, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} }, stubs: VIEW_STUBS } });
  await flushPromises();
  return wrapper;
}

const panel = () => wrapper.find('[data-help-panel]');
const button = () => wrapper.find('[data-help-toggle]');
const key = (init) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('Help panel (HELP-006)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
    vi.restoreAllMocks();
  });

  describe('toggle', () => {
    it('has a "?" button left of the provider badge that toggles the panel and is highlighted while open', async () => {
      await mountApp();
      expect(button().exists()).toBe(true);
      const html = wrapper.find('.app-drag').html();
      expect(html.indexOf('data-help-toggle')).toBeLessThan(html.indexOf('data-privacy-badge'));
      expect(panel().exists()).toBe(false);
      expect(button().attributes('aria-pressed')).toBe('false');

      await button().trigger('click');
      expect(panel().exists()).toBe(true);
      expect(button().attributes('aria-pressed')).toBe('true');
      expect(button().attributes('data-active')).toBe('true');

      await button().trigger('click');
      expect(panel().exists()).toBe(false);
      expect(button().attributes('aria-pressed')).toBe('false');
    });

    it('the command palette has a "Help" entry that toggles the panel', async () => {
      await mountApp();
      const store = useInsightStore();
      store.setState({ pal: true, q: '', pi: 0 });
      const help = palItems(store).find((i) => i.label === 'Help');
      expect(help).toBeTruthy();
      help.run();
      await nextTick();
      expect(panel().exists()).toBe(true);
      expect(store.state.pal).toBe(false);
      palItems(store).find((i) => i.label === 'Help').run();
      await nextTick();
      expect(panel().exists()).toBe(false);
    });
  });

  describe('shortcuts', () => {
    it('F1 toggles the panel', async () => {
      await mountApp();
      key({ key: 'F1' });
      await nextTick();
      expect(panel().exists()).toBe(true);
      key({ key: 'F1' });
      await nextTick();
      expect(panel().exists()).toBe(false);
    });

    it('Ctrl+/ and Cmd+/ toggle the panel', async () => {
      await mountApp();
      key({ key: '/', ctrlKey: true });
      await nextTick();
      expect(panel().exists()).toBe(true);
      key({ key: '/', metaKey: true });
      await nextTick();
      expect(panel().exists()).toBe(false);
    });

    it('a plain "/" does not toggle it', async () => {
      await mountApp();
      key({ key: '/' });
      await nextTick();
      expect(panel().exists()).toBe(false);
    });
  });

  describe('layout and persistence', () => {
    it('restores the open state and width saved in app settings', async () => {
      await mountApp({ open: true, width: 420 });
      expect(settings.helpPanel).toHaveBeenCalled();
      expect(panel().exists()).toBe(true);
      expect(panel().attributes('style')).toMatch(/width:\s*420px/);
    });

    it('defaults to 340 px and pushes the screen content (a flex sibling, not an overlay)', async () => {
      await mountApp();
      await button().trigger('click');
      const el = panel().element;
      expect(el.style.width).toBe('340px');
      expect(el.style.position).not.toBe('absolute');
      expect(el.style.position).not.toBe('fixed');
      expect(el.style.flexShrink).toBe('0');
      expect(el.parentElement.querySelector('[data-screen-content]')).toBeTruthy();
    });

    it('saves the open state when toggled', async () => {
      await mountApp();
      await button().trigger('click');
      expect(settings.setHelpPanel).toHaveBeenLastCalledWith({ open: true });
      key({ key: 'F1' });
      await nextTick();
      expect(settings.setHelpPanel).toHaveBeenLastCalledWith({ open: false });
    });

    it('resizes by dragging its left edge, clamped to 280–560 px, and saves the width on release', async () => {
      await mountApp({ open: true, width: 340 });
      const handle = wrapper.find('[data-help-resize]');
      expect(handle.exists()).toBe(true);
      handle.element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 1000 }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 900 }));
      await nextTick();
      expect(panel().element.style.width).toBe('440px');
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 100 }));
      await nextTick();
      expect(panel().element.style.width).toBe('560px');
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 1500 }));
      await nextTick();
      expect(panel().element.style.width).toBe('280px');
      expect(settings.setHelpPanel).not.toHaveBeenCalled();
      window.dispatchEvent(new MouseEvent('mouseup', { clientX: 1500 }));
      await flushPromises();
      expect(settings.setHelpPanel).toHaveBeenCalledWith({ width: 280 });
    });
  });

  describe('screen following and the About tab', () => {
    it('has two tabs, About this screen and Ask about this screen', async () => {
      await mountApp({ open: true, width: 340 });
      const tabs = wrapper.findAll('[data-help-tab]');
      expect(tabs.map((t) => t.attributes('data-help-tab'))).toEqual(['about', 'ask']);
      expect(tabs[0].text()).toContain('About this screen');
      expect(tabs[1].text()).toContain('Ask about this screen');
      expect(tabs[0].attributes('aria-selected')).toBe('true');
    });

    it('works on Welcome with no repo and no AI provider', async () => {
      await mountApp({ open: true, width: 340 });
      expect(wrapper.find('[data-help-title]').text()).toBe('Welcome');
      expect(wrapper.find('[data-help-section="What this screen shows"]').exists()).toBe(true);
      await wrapper.find('[data-help-tab="ask"]').trigger('click');
      expect(wrapper.find('[data-help-ask]').exists()).toBe(true);
    });

    it('follows the current screen and lists its metrics from the glossary', async () => {
      await mountApp({ open: true, width: 340 });
      const store = useInsightStore();
      store.go('hotspots');
      await nextTick();
      expect(wrapper.find('[data-help-title]').text()).toBe('Hotspots');
      const sections = wrapper.findAll('[data-help-section]').map((s) => s.attributes('data-help-section'));
      expect(sections).toEqual(['What this screen shows', 'How to read it', 'Metrics on this screen', 'What to do next', 'Common questions']);
      const ids = wrapper.findAll('[data-help-metric]').map((m) => m.attributes('data-help-metric'));
      expect(ids).toEqual(metricsForScreen('hotspots').map((m) => m.id));
      expect(wrapper.find('[data-help-metric="churn"]').text()).toContain(metricsForScreen('hotspots').find((m) => m.id === 'churn').name);

      // A screen with no glossary metrics (Settings has had some since epic 36).
      expect(metricsForScreen('ask')).toEqual([]);
      store.go('ask');
      await nextTick();
      expect(wrapper.find('[data-help-title]').text()).toBe('Ask the Codebase');
      expect(wrapper.findAll('[data-help-metric]')).toHaveLength(0);
      expect(wrapper.find('[data-help-no-metrics]').exists()).toBe(true);
    });
  });

  describe('deep link from MetricTip', () => {
    it('"More in help" opens the panel on the About tab scrolled to that metric', async () => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      await mountApp();
      const store = useInsightStore();
      store.go('overview');
      await nextTick();
      expect(panel().exists()).toBe(false);

      requestOpenHelp('subscore_ownership');
      await flushPromises();
      expect(panel().exists()).toBe(true);
      expect(wrapper.find('[data-help-tab="about"]').attributes('aria-selected')).toBe('true');
      const target = wrapper.find('[data-help-metric="subscore_ownership"]');
      expect(target.exists()).toBe(true);
      expect(target.attributes('data-focused')).toBe('true');
      expect(scroll).toHaveBeenCalled();
      expect(scroll.mock.contexts.at(-1)).toBe(target.element);
      expect(settings.setHelpPanel).toHaveBeenLastCalledWith({ open: true });
    });

    it('switches from the Ask tab back to About, and shows a metric that is not on this screen', async () => {
      Element.prototype.scrollIntoView = vi.fn();
      await mountApp({ open: true, width: 340 });
      await wrapper.find('[data-help-tab="ask"]').trigger('click');
      requestOpenHelp('churn');
      await flushPromises();
      expect(wrapper.find('[data-help-tab="about"]').attributes('aria-selected')).toBe('true');
      expect(wrapper.find('[data-help-metric="churn"]').exists()).toBe(true);
    });
  });
});
