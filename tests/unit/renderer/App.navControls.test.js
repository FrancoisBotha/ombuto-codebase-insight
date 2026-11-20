// @vitest-environment happy-dom
// NAV-002 (epic 23 FR-156): App.vue's Back / Forward shortcuts (Alt+Left /
// Alt+Right, Cmd+[ / Cmd+] on macOS), mouse buttons 4/5 and the main-process
// app-command forwarded through the preload bridge, with the panel-close rule
// and the "not while typing" rule.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import App from '../../../src/renderer/App.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const VIEW_STUBS = Object.fromEntries(
  ['Welcome', 'Indexing', 'Overview', 'Inventory', 'Architecture', 'Complexity', 'Quality', 'Deps', 'Hotspots', 'History', 'Ask', 'Diagrams', 'File', 'Report', 'Settings']
    .map((n) => [n + 'View', true]),
);

let wrapper;
let store;
let navCommand;
let unsubscribed;

async function mountApp() {
  navCommand = null;
  unsubscribed = false;
  window.insight = {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    nav: { onCommand: (cb) => { navCommand = cb; return () => { unsubscribed = true; }; } },
  };
  const pinia = createPinia();
  setActivePinia(pinia);
  store = useInsightStore();
  wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { ...VIEW_STUBS, HelpPanel: true, RepoSettingsPanel: true } },
  });
  await flushPromises();
  // Hotspots (file selected) -> file view -> Architecture.
  store.clearHistory();
  store.go('hotspots', { sel: 'src/a.js', metric: 'churn' });
  store.go('file', { fsel: 'src/a.js', ftab: 'code' });
  store.go('architecture');
  await nextTick();
}

function press(k, mods = {}, target = window) {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
  target.dispatchEvent(e);
  return e;
}

function mouse(button) {
  const e = new MouseEvent('mouseup', { button, bubbles: true, cancelable: true });
  window.dispatchEvent(e);
  return e;
}

describe('App.vue Back / Forward controls (NAV-002)', () => {
  beforeEach(mountApp);
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
    document.body.innerHTML = '';
  });

  it('Alt+Left goes back twice to Hotspots with the same file and metric; Alt+Right goes forward', async () => {
    const e = press('ArrowLeft', { altKey: true });
    expect(e.defaultPrevented).toBe(true);
    expect(store.scr).toBe('file');
    press('ArrowLeft', { altKey: true });
    expect(store.scr).toBe('hotspots');
    expect(store.state.sel).toBe('src/a.js');
    expect(store.state.metric).toBe('churn');
    press('ArrowRight', { altKey: true });
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/a.js');
  });

  it('Cmd+[ / Cmd+] navigate on macOS', async () => {
    const platform = Object.getOwnPropertyDescriptor(navigator, 'platform');
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    try {
      press('[', { metaKey: true });
      expect(store.scr).toBe('file');
      press(']', { metaKey: true });
      expect(store.scr).toBe('architecture');
    } finally {
      if (platform) Object.defineProperty(navigator, 'platform', platform);
      else delete navigator.platform;
    }
  });

  it('ignores the shortcuts while typing in a text input or textarea', () => {
    const input = document.createElement('input');
    const area = document.createElement('textarea');
    document.body.append(input, area);
    press('ArrowLeft', { altKey: true }, input);
    expect(store.scr).toBe('architecture');
    press('ArrowLeft', { altKey: true }, area);
    expect(store.scr).toBe('architecture');
  });

  it('mouse buttons 4 / 5 go back / forward', () => {
    const e = mouse(3);
    expect(e.defaultPrevented).toBe(true);
    expect(store.scr).toBe('file');
    mouse(4);
    expect(store.scr).toBe('architecture');
    mouse(0);
    expect(store.scr).toBe('architecture');
  });

  it('follows the app-command forwarded by main through the preload bridge', () => {
    expect(typeof navCommand).toBe('function');
    navCommand('back');
    expect(store.scr).toBe('file');
    navCommand('forward');
    expect(store.scr).toBe('architecture');
  });

  it('a single Windows mouse press (mouse event + app-command) navigates once', () => {
    mouse(3);
    navCommand('back');
    expect(store.scr).toBe('file');
    expect(store.canBack).toBe(true);
  });

  it('unsubscribes from the bridge on unmount', () => {
    wrapper.unmount();
    wrapper = null;
    expect(unsubscribed).toBe(true);
  });

  it.each([
    ['Repository Settings', { rset: true }, 'rset'],
    ['the export menu', { exportOpen: true }, 'exportOpen'],
  ])('Back closes %s instead of navigating', (_name, open, flag) => {
    store.setState(open);
    press('ArrowLeft', { altKey: true });
    expect(store.state[flag]).toBe(false);
    expect(store.scr).toBe('architecture');
    store.setState(open);
    mouse(3);
    expect(store.state[flag]).toBe(false);
    expect(store.scr).toBe('architecture');
  });

  it('Back closes the command palette (its search input focused) instead of navigating', async () => {
    store.setState({ pal: true, q: '', pi: 0 });
    await nextTick();
    const input = document.querySelector('input');
    expect(input).toBeTruthy();
    press('ArrowLeft', { altKey: true }, input);
    expect(store.state.pal).toBe(false);
    expect(store.scr).toBe('architecture');
    store.setState({ pal: true });
    navCommand('back');
    expect(store.state.pal).toBe(false);
    expect(store.scr).toBe('architecture');
  });
});
