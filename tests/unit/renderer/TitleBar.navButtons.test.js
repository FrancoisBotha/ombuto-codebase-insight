// @vitest-environment happy-dom
// NAV-002 (epic 23 FR-156): Back / Forward arrow buttons in the title bar,
// after the app name, disabled at 35% opacity when there is nowhere to go,
// with a tooltip naming the destination screen and the shortcut.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

let wrapper;
let store;

async function mountTitleBar() {
  const pinia = createPinia();
  setActivePinia(pinia);
  store = useInsightStore();
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

const back = () => wrapper.find('[data-nav-back]');
const fwd = () => wrapper.find('[data-nav-forward]');

describe('Title bar Back / Forward buttons (NAV-002)', () => {
  beforeEach(async () => {
    await mountTitleBar();
    store.clearHistory();
    store.go('hotspots', { sel: 'src/a.js', metric: 'churn' });
    await nextTick();
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
  });

  it('renders arrow buttons right after the app name', () => {
    expect(back().exists()).toBe(true);
    expect(fwd().exists()).toBe(true);
    expect(back().find('.mdi-arrow-left').exists()).toBe(true);
    expect(fwd().find('.mdi-arrow-right').exists()).toBe(true);
    const html = wrapper.html();
    const name = html.indexOf('Codebase Insight');
    expect(name).toBeGreaterThan(-1);
    expect(html.indexOf('data-nav-back')).toBeGreaterThan(name);
    expect(html.indexOf('data-titlebar-repo')).toBeGreaterThan(html.indexOf('data-nav-forward'));
  });

  it('both are disabled at 35% opacity with no history', () => {
    expect(back().attributes('disabled')).toBeDefined();
    expect(fwd().attributes('disabled')).toBeDefined();
    expect(back().element.style.opacity).toBe('0.35');
    expect(fwd().element.style.opacity).toBe('0.35');
  });

  it('enables Back with a tooltip naming the destination', async () => {
    store.go('file', { fsel: 'src/a.js' });
    await nextTick();
    expect(back().attributes('disabled')).toBeUndefined();
    expect(back().element.style.opacity).toBe('1');
    expect(back().attributes('title')).toBe('Back to Hotspots (Alt+←)');
    expect(fwd().attributes('disabled')).toBeDefined();
  });

  it('clicking Back goes back and enables Forward; clicking Forward reverses it', async () => {
    store.go('file', { fsel: 'src/a.js' });
    await nextTick();
    await back().trigger('click');
    expect(store.scr).toBe('hotspots');
    expect(store.state.sel).toBe('src/a.js');
    expect(fwd().attributes('disabled')).toBeUndefined();
    expect(fwd().attributes('title')).toBe('Forward to Files (Alt+→)');
    await fwd().trigger('click');
    expect(store.scr).toBe('file');
  });
});
