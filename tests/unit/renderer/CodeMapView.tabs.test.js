// @vitest-environment happy-dom
// CMAP-005 (epic 26 §3, §6, FR-165, NFR-049): the Code Map tabs.
// - Map: the sandboxed frame (allow-scripts only) on the stored map's frame
//   document, the openFile bridge (only that shape, only tracked paths, only
//   from the frame), and the fallback message when the HTML is missing,
//   oversized or fails to load.
// - Header: repo name, generation time, short commit, CLI · model, dirty chip.
// - Flows, Modules and Report rendered by the app from the validated JSON, with
//   computed values tagged apart from the model's text, model text escaped and
//   paths opening the file view.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import CodeMapView from '../../../src/renderer/views/CodeMapView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { mapRow, TREE, HOSTILE, SHA } from './codemapTabsFixture.js';

const CLAUDE = { id: 'cli:claude', displayName: 'Claude Code', version: '2.1.0' };
const preflight = {
  ok: true, repoId: 'r1', repoName: 'jefffinance', clis: [CLAUDE], defaultProvider: 'cli:claude',
  size: { files: 10, loc: 100 }, commit: { analysed: SHA, head: SHA, differs: false, dirty: false },
  mode: 'full', stale: null, previousMapId: 7, excluded: [], timeoutMs: 1_800_000, running: false,
};

function bridge({ row = mapRow(), failed = null, stale = { ok: true, hasMap: true, isStale: true, stale: { changed: ['src/db'], added: ['src/new'], removed: [] } }, tree = TREE } = {}) {
  window.insight = {
    codemap: {
      preflight: vi.fn(async () => preflight),
      start: vi.fn(async () => ({ ok: true, runId: 1 })),
      cancel: vi.fn(async () => ({ ok: true })),
      status: vi.fn(async () => ({ ok: true, running: false, run: null })),
      latest: vi.fn(async () => ({ ok: true, map: row, failed })),
      stale: vi.fn(async () => stale),
      onEvent: vi.fn(() => () => {}),
    },
    files: { tree: vi.fn(async () => tree) },
  };
}

let wrapper;
async function mountView(tab = 'map') {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.go('codemap', { cmTab: tab });
  wrapper = mount(CodeMapView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await flushPromises();
  return { store };
}
const panel = () => wrapper.find('[role="tabpanel"]');

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
  vi.useRealTimers();
});

describe('Map header (AC4)', () => {
  it('shows repo name, generation time, short commit, CLI · model and the dirty chip', async () => {
    bridge();
    await mountView();
    const h = wrapper.find('[data-cm-header]').text();
    expect(h).toContain('jefffinance');
    expect(h).toContain('2023');
    expect(h).toContain('aaaaaaa');
    expect(h).not.toContain(SHA);
    expect(h).toContain('Claude Code · claude-opus-5-5');
    expect(wrapper.find('[data-cm-dirty]').text()).toBe('dirty');
  });

  it('has no dirty chip for a clean working tree', async () => {
    bridge({ row: mapRow({ worktreeDirty: false }) });
    await mountView();
    expect(wrapper.find('[data-cm-dirty]').exists()).toBe(false);
  });
});

describe('Map tab: the sandboxed frame (AC1, AC5)', () => {
  it('a frame that loads stays shown', async () => {
    bridge();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView('map');
    await wrapper.find('iframe[data-cm-frame]').trigger('load');
    vi.advanceTimersByTime(60_000);
    await flushPromises();
    expect(wrapper.find('iframe[data-cm-frame]').exists()).toBe(true);
  });

  it('loads the stored map frame document in an iframe sandboxed with allow-scripts only', async () => {
    bridge();
    await mountView('map');
    const f = wrapper.find('iframe[data-cm-frame]');
    expect(f.exists()).toBe(true);
    expect(f.attributes('sandbox')).toBe('allow-scripts');
    expect(f.attributes('src')).toBe('codemap-frame://map/7');
    expect(f.attributes('referrerpolicy')).toBe('no-referrer');
    expect(f.attributes('allow')).toBe('');
  });

  it('points to the other tabs when the HTML is missing', async () => {
    bridge({ row: mapRow({ html: null, validation: { ...mapRow().validation, html: { stored: false, reason: 'The reply has no CODEMAP_HTML block. The Map tab cannot show it.' } } }) });
    await mountView('map');
    expect(wrapper.find('iframe').exists()).toBe(false);
    const msg = wrapper.find('[data-cm-map-message]').text();
    expect(msg).toContain('no CODEMAP_HTML block');
    expect(msg).toMatch(/Flows, Modules and Report tabs/);
  });

  it('points to the other tabs when the HTML was over 2 MB', async () => {
    bridge({ row: mapRow({ html: null, validation: { ...mapRow().validation, html: { stored: false, bytes: 3e6, reason: 'The HTML is 2.9 MB, over the 2 MB limit, so it was not stored.' } } }) });
    await mountView('map');
    expect(wrapper.find('[data-cm-map-message]').text()).toContain('over the 2 MB limit');
  });

  it('points to the other tabs when the frame fails to load in time', async () => {
    bridge();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mountView('map');
    expect(wrapper.find('iframe[data-cm-frame]').exists()).toBe(true);
    vi.advanceTimersByTime(20_000);
    await flushPromises();
    expect(wrapper.find('iframe').exists()).toBe(false);
    expect(wrapper.find('[data-cm-map-message]').text()).toMatch(/could not be loaded[\s\S]*Flows, Modules and Report tabs/);
  });
});

describe('Map tab: the openFile bridge (AC3, NFR-049)', () => {
  const post = (data, source) => window.dispatchEvent(new MessageEvent('message', { data, source, origin: 'null' }));
  // happy-dom does not load frames, so the iframe gets a stand-in for its window: messages "from the frame" carry it as source.
  const frameWindow = () => {
    const el = wrapper.find('iframe[data-cm-frame]').element;
    const win = { stand_in: true };
    Object.defineProperty(el, 'contentWindow', { value: win, configurable: true });
    return win;
  };

  it('opens the file view for {type: openFile, path, line} from the frame', async () => {
    bridge();
    const { store } = await mountView('map');
    const frameWin = frameWindow();
    expect(frameWin).toBeTruthy();
    post({ type: 'openFile', path: 'src/users.js', line: 4 }, frameWin);
    await flushPromises();
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/users.js');
    expect(store.state.fhl).toMatchObject({ path: 'src/users.js', startLine: 4 });
  });

  it('ignores other shapes, untracked paths and messages not from the frame', async () => {
    bridge();
    const { store } = await mountView('map');
    const frameWin = frameWindow();
    for (const data of [
      { type: 'navigate', url: 'https://evil.example/' },
      { type: 'openFile', path: '../../etc/passwd' },
      { type: 'openFile', path: 'src/ghost.js' },
      { type: 'openFile', path: 'src/users.js', line: 2, run: 'rm -rf' },
      { type: 'codemap:start' },
      'openFile',
    ]) post(data, frameWin);
    post({ type: 'openFile', path: 'src/users.js' }, window);
    post({ type: 'openFile', path: 'src/users.js' }, null);
    await flushPromises();
    expect(store.scr).toBe('codemap');
    expect(window.insight.codemap.start).not.toHaveBeenCalled();
  });

  it('stops listening when the tab closes', async () => {
    bridge();
    const { store } = await mountView('map');
    const frameWin = frameWindow();
    store.setState({ cmTab: 'flows' });
    await flushPromises();
    post({ type: 'openFile', path: 'src/users.js' }, frameWin);
    await flushPromises();
    expect(store.scr).toBe('codemap');
  });
});

describe('Flows tab (AC6)', () => {
  it('shows name, anchored entry point (kind and label), trigger, narrative, numbered steps and outcome', async () => {
    bridge();
    await mountView('flows');
    const f = wrapper.find('[data-cm-flow="list-users"]');
    expect(f.text()).toContain(`List users ${HOSTILE}`);
    expect(f.html()).not.toContain('<img');
    expect(f.find('[data-cm-flow-entry]').text()).toContain('GET /users');
    expect(f.find('[data-cm-flow-kind]').text()).toBe('HTTP route');
    expect(f.text()).toContain('GET /users');
    expect(f.text()).toContain('A request comes in and the service reads the users.');
    expect(f.text()).toContain('A JSON list of users.');
    const steps = f.findAll('[data-cm-step]');
    expect(steps.map((s) => s.find('[data-cm-step-n]').text())).toEqual(['1', '2', '3']);
    expect(steps[0].text()).toContain('src/routes.js');
    expect(steps[0].text()).toContain('Routes the request');
    expect(steps.map((s) => s.find('[data-cm-move]').attributes('data-cm-move'))).toEqual(['strong', 'weak', 'unverified']);
    expect(steps[2].find('[data-cm-move]').attributes('title')).toMatch(/not found in the static graph/i);
    expect(steps[2].find('[data-cm-move]').attributes('title')).toMatch(/not .*wrong/i);
  });

  it('the entry point opens its handler and an HTTP route also opens its request flow diagram', async () => {
    bridge();
    const { store } = await mountView('flows');
    await wrapper.find('[data-cm-flow="list-users"] [data-cm-flow-entry]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/routes.js');
    expect(store.state.fhl).toMatchObject({ startLine: 12 });
    store.go('codemap', { cmTab: 'flows' });
    await flushPromises();
    await wrapper.find('[data-cm-flow="list-users"] [data-cm-flow-request]').trigger('click');
    expect(store.scr).toBe('diagrams');
    expect(store.state.dgOpen).toMatchObject({ type: 'request_flow', scope: { kind: 'route', path: 'src/routes.js', method: 'GET', route: '/users' } });
  });

  it('flags an unanchored flow and has no entry link', async () => {
    bridge();
    await mountView('flows');
    const f = wrapper.find('[data-cm-flow="nightly"]');
    expect(f.find('[data-cm-flow-unanchored]').exists()).toBe(true);
    expect(f.find('[data-cm-flow-unanchored]').text()).toMatch(/unanchored/i);
    expect(f.find('[data-cm-flow-entry]').exists()).toBe(false);
    expect(f.find('[data-cm-flow-request]').exists()).toBe(false);
  });

  it('a step module path opens the file view', async () => {
    bridge();
    const { store } = await mountView('flows');
    await wrapper.find('[data-cm-flow="list-users"] [data-cm-step] [data-cm-path]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/routes.js');
  });
});

describe('Modules tab (AC6)', () => {
  it('shows the overview and start_here list with paths opening the file view', async () => {
    bridge();
    const { store } = await mountView('modules');
    const o = wrapper.find('[data-cm-overview]');
    expect(o.text()).toContain(`Serves users over HTTP ${HOSTILE}`);
    expect(o.html()).not.toContain('<img');
    const items = wrapper.findAll('[data-cm-start-here] li');
    expect(items.map((i) => i.text())).toEqual([expect.stringContaining('src/routes.js'), expect.stringContaining('src/db')]);
    expect(items[0].text()).toContain('Every request starts here.');
    await items[0].find('[data-cm-path]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/routes.js');
  });

  it('a folder path opens the file view with the folder expanded', async () => {
    bridge();
    const { store } = await mountView('modules');
    await wrapper.findAll('[data-cm-start-here] li')[1].find('[data-cm-path]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.topen).toMatchObject({ src: true, 'src/db': true });
  });

  it('tags model columns AI and computed columns computed', async () => {
    bridge();
    await mountView('modules');
    const tag = (col) => wrapper.find(`[data-cm-col="${col}"] [data-cm-tag]`).attributes('data-cm-tag');
    for (const col of ['type', 'role', 'summary', 'entrypoints', 'tests', 'evidence']) expect(tag(col), col).toBe('ai');
    for (const col of ['reach', 'chokepoints', 'tested']) expect(tag(col), col).toBe('computed');
    expect(wrapper.find('[data-cm-col="reach"]').text()).toMatch(/Flow reach[\s\S]*computed/);
    expect(wrapper.find('[data-cm-col="role"]').text()).toMatch(/Role[\s\S]*AI/);
  });

  it('fills each node row with the model text and the computed columns', async () => {
    bridge();
    await mountView('modules');
    const r = wrapper.find('[data-cm-module="routes"]');
    expect(r.find('[data-cm-cell="type"]').text()).toBe('service');
    expect(r.find('[data-cm-cell="role"]').text()).toBe('HTTP routes');
    expect(r.find('[data-cm-cell="summary"]').text()).toContain(HOSTILE);
    expect(r.html()).not.toContain('<img');
    expect(r.find('[data-cm-cell="entrypoints"]').text()).toContain('src/routes.js:listUsers');
    expect(r.find('[data-cm-cell="tests"]').text()).toContain('src/users.test.js');
    expect(r.find('[data-cm-cell="reach"]').text()).toBe('4');
    expect(r.find('[data-cm-cell="chokepoints"]').text()).toBe('2');
    expect(r.find('[data-cm-cell="tested"]').text()).toBe('100%');
    expect(wrapper.find('[data-cm-module="users"] [data-cm-cell="tested"]').text()).toBe('50%');
    expect(wrapper.find('[data-cm-module="db"] [data-cm-cell="tested"]').text()).toBe('—');
  });

  it('marks unverified evidence', async () => {
    bridge();
    await mountView('modules');
    const ev = wrapper.findAll('[data-cm-module="routes"] [data-cm-evidence]');
    expect(ev.map((e) => e.attributes('data-cm-evidence'))).toEqual(['verified', 'unverified']);
    expect(ev[1].text()).toContain('inventedThing');
    expect(ev[1].text()).toMatch(/unverified/);
  });

  it('module and test paths open the file view', async () => {
    bridge();
    const { store } = await mountView('modules');
    await wrapper.find('[data-cm-module="routes"] [data-cm-cell="tests"] [data-cm-path]').trigger('click');
    expect(store.state.fsel).toBe('src/users.test.js');
  });
});

describe('Report tab (AC6)', () => {
  const section = (k) => wrapper.find(`[data-cm-report-section="${k}"]`);

  it('shows provider, model, duration, commit and working tree state', async () => {
    bridge();
    await mountView('report');
    const s = section('run').text();
    expect(s).toContain('Claude Code');
    expect(s).toContain('claude-opus-5-5');
    expect(s).toContain('12:34');
    expect(s).toContain('aaaaaaa');
    expect(s).toMatch(/Modified/);
    expect(s).toMatch(/Update/);
  });

  it('lists stale modules and, for an update run, the affected flows', async () => {
    bridge();
    await mountView('report');
    expect(section('stale').text()).toContain('src/db');
    expect(section('stale').text()).toContain('src/new');
    expect(section('affected').text()).toContain('List users');
    expect(section('affected').text()).toContain('src/users.js');
  });

  it('lists what validation dropped or marked unverified, with reasons', async () => {
    bridge();
    await mountView('report');
    const d = section('dropped').text();
    expect(d).toContain('ghost');
    expect(d).toContain('not in the analysed commit');
    expect(d).toContain('references a missing node');
    expect(d).toContain('nowhere.md');
    expect(section('unverified').text()).toContain('inventedThing');
    expect(section('unverified').text()).toContain('symbol not found');
  });

  it('lists unanchored flows, unverified step moves, weak and not-in-graph edges', async () => {
    bridge();
    await mountView('report');
    expect(section('unanchored').text()).toContain('nightly');
    expect(section('unanchored').text()).toContain('not one of the computed entry points');
    expect(section('moves').text()).toContain('users → db');
    expect(section('moves').text()).toContain('unverified');
    expect(section('edges').text()).toContain('weak');
    expect(section('edges').text()).toContain('not in graph');
    expect(section('edges').text()).toContain('db → routes');
  });

  it('lists the high-reach entry points no flow covers, with paths opening the file view', async () => {
    bridge();
    const { store } = await mountView('report');
    expect(section('coverage').text()).toContain('insight serve');
    expect(section('coverage').text()).toContain('9');
    await section('coverage').find('[data-cm-path]').trigger('click');
    expect(store.state.fsel).toBe('src/index.js');
    expect(store.state.fhl).toMatchObject({ startLine: 3 });
  });

  it('lists the remaining unknowns', async () => {
    bridge();
    await mountView('report');
    expect(section('unknowns').text()).toContain('users → db');
    expect(section('unknowns').text()).toContain('no verified evidence');
  });

  it('shows the raw output of a failed run as escaped text', async () => {
    const failed = { id: 9, commitSha: SHA, mode: 'full', provider: 'cli:claude', model: 'claude-opus-5-5', createdAt: 1_700_000_100, durationMs: 5000, worktreeDirty: false, status: 'failed', map: {}, html: null, validation: { status: 'failed', code: 'parse_failed', error: 'The reply has no CODEMAP_JSON block.' }, droppedCount: 0, rawOutput: `garbage ${HOSTILE}` };
    bridge({ failed });
    await mountView('report');
    const raw = section('raw');
    expect(raw.text()).toContain(`garbage ${HOSTILE}`);
    expect(raw.html()).not.toContain('<img');
  });
});
