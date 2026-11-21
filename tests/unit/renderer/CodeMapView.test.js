// @vitest-environment happy-dom
// CMAP-004 (epic 26 FR-161, FR-162, FR-163, FR-166): the Code Map screen. The
// empty and unsupported states, the CLI picker, the warnings dialog on every
// run, progress with cancel (surviving navigation), the stale banner with
// Update map, and a failed run linking to the Report tab.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import CodeMapView from '../../../src/renderer/views/CodeMapView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useCodemapStore } from '../../../src/renderer/stores/codemapStore.js';

const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const CLAUDE = { id: 'cli:claude', displayName: 'Claude Code', version: '2.1.0' };
const GEMINI = { id: 'cli:gemini', displayName: 'Gemini CLI', version: '0.9.0' };

const preflightOf = (over = {}) => ({
  ok: true,
  repoId: 'r1',
  repoName: 'jefffinance',
  clis: [CLAUDE, GEMINI],
  defaultProvider: 'cli:claude',
  size: { files: 1240, loc: 98765 },
  commit: { analysed: SHA, head: SHA, differs: false, dirty: false },
  mode: 'full',
  stale: null,
  previousMapId: null,
  excluded: ['.ombutocode/'],
  timeoutMs: 30 * 60_000,
  running: false,
  ...over,
});

const MAP = {
  id: 7, commitSha: SHA, mode: 'full', provider: 'cli:claude', model: 'claude-sonnet', createdAt: 1_700_000_000,
  durationMs: 600_000, worktreeDirty: false, status: 'ok', html: null, droppedCount: 0, validation: {},
  map: { overview: { what_it_does: 'Tracks household spending.', start_here: [] }, nodes: [{ id: 'api', path: 'src/api' }], edges: [], flows: [{ id: 'f1', name: 'Add expense' }] },
};

const running = (over = {}) => ({
  runId: 1, repoId: 'r1', provider: 'cli:claude', model: 'Claude Code', mode: 'full', state: 'running',
  startedAt: 1, elapsedMs: 65_000, filesRead: 12, toolCalls: 15, streamed: true,
  recentActions: ['Read src/main/ai/askGraph.js', 'Grep "ipcMain"', 'Glob src/**/*.js'], ...over,
});

let listeners = [];
function bridge({ preflight = preflightOf(), status = { ok: true, running: false, run: null }, latest = { ok: true, map: null, failed: null }, stale = { ok: true, hasMap: false, isStale: false, stale: null } } = {}) {
  listeners = [];
  const api = {
    preflight: vi.fn(async () => preflight),
    start: vi.fn(async (req) => ({ ok: true, runId: 1, provider: req?.provider, mode: req?.mode ?? 'full', startedAt: 1, guardLogId: 3 })),
    cancel: vi.fn(async () => ({ ok: true })),
    status: vi.fn(async () => status),
    latest: vi.fn(async () => latest),
    stale: vi.fn(async () => stale),
    onEvent: vi.fn((cb) => {
      listeners.push(cb);
      return () => { listeners = listeners.filter((l) => l !== cb); };
    }),
  };
  window.insight = { codemap: api };
  return api;
}
const emit = (e) => listeners.forEach((l) => l(e));

let wrapper;
let pinia;
async function mountView({ fresh = true } = {}) {
  if (fresh) pinia = createPinia();
  const store = useInsightStore(pinia);
  if (fresh) store.go('codemap');
  wrapper = mount(CodeMapView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return { wrapper, store };
}

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('Code Map screen: empty and unsupported states (FR-161)', () => {
  it('shows the empty state with Generate code map and the reassurance line', async () => {
    bridge();
    await mountView();
    const empty = wrapper.find('[data-cm-empty]');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain("Generate an agent-built map of this codebase's main modules and flows.");
    expect(empty.text()).toContain("Uses a local CLI that reads your code directly. You'll see what that means before anything runs.");
    expect(wrapper.find('[data-cm-generate]').text()).toContain('Generate code map');
  });

  it('with no supported CLI installed, explains the requirement and links to Settings → Local CLI', async () => {
    bridge({ preflight: preflightOf({ clis: [], defaultProvider: null }) });
    const { store } = await mountView();
    const none = wrapper.find('[data-cm-no-cli]');
    expect(none.exists()).toBe(true);
    expect(none.text()).toMatch(/Claude Code or Gemini CLI/);
    expect(none.text()).toMatch(/Codex can.t read files in this mode/);
    expect(wrapper.find('[data-cm-generate]').exists()).toBe(false);
    await wrapper.find('[data-cm-settings-link]').trigger('click');
    expect(store.scr).toBe('settings');
    expect(store.state.ptab).toBe('cli');
    expect(store.state.stab).toBe('general');
  });

  it('says so when the commit has not been analysed', async () => {
    bridge({ preflight: { ok: false, code: 'no_analysis', message: 'This commit has not been analysed yet.' } });
    await mountView();
    expect(wrapper.find('[data-cm-unavailable]').text()).toContain('This commit has not been analysed yet.');
    expect(wrapper.find('[data-cm-generate]').exists()).toBe(false);
  });
});

describe('Code Map screen: CLI picker', () => {
  it('lists the installed supported CLIs and defaults to the active provider', async () => {
    bridge({ preflight: preflightOf({ defaultProvider: 'cli:gemini' }) });
    await mountView();
    const select = wrapper.find('[data-cm-cli]');
    const options = select.findAll('option');
    expect(options.map((o) => o.text())).toEqual(['Claude Code', 'Gemini CLI']);
    expect(select.element.value).toBe('cli:gemini');
  });

  it('starts the run with the picked CLI', async () => {
    const api = bridge();
    await mountView();
    await wrapper.find('[data-cm-cli]').setValue('cli:gemini');
    await wrapper.find('[data-cm-generate]').trigger('click');
    await wrapper.find('[data-cm-confirm]').trigger('click');
    await flushPromises();
    expect(api.start).toHaveBeenCalledWith({ provider: 'cli:gemini', mode: 'full' });
  });
});

describe('Code Map screen: warnings dialog (FR-162)', () => {
  it('shows the three warnings, CLI and model, and the timeout before anything runs', async () => {
    const api = bridge();
    await mountView();
    await wrapper.find('[data-cm-generate]').trigger('click');
    const dlg = wrapper.find('[data-cm-dialog]');
    expect(dlg.exists()).toBe(true);
    expect(api.start).not.toHaveBeenCalled();
    const read = dlg.find('[data-cm-row="read"]');
    expect(read.text()).toMatch(/outbound guard does not check/i);
    expect(read.find('.mdi-folder-eye-outline').exists()).toBe(true);
    expect(read.attributes('style')).toMatch(/yellow/);
    expect(dlg.find('[data-cm-row="context"]').text()).toContain('≈ 1,240 files: a large run');
    expect(dlg.find('[data-cm-row="context"]').text()).toContain('98,765 lines of code');
    expect(dlg.find('[data-cm-row="context"] .mdi-gauge-full').exists()).toBe(true);
    expect(dlg.find('[data-cm-row="time"]').text()).toMatch(/5 to 30 minutes/);
    expect(dlg.find('[data-cm-row="time"] .mdi-timer-sand').exists()).toBe(true);
    expect(dlg.find('[data-cm-cli-model]').text()).toContain('Claude Code');
    expect(dlg.find('[data-cm-timeout]').text()).toContain('30 minutes');
    expect(dlg.find('[data-cm-worktree]').exists()).toBe(false);
    expect(dlg.text()).not.toMatch(/don.t ask again/i);
    expect(dlg.find('input[type="checkbox"]').exists()).toBe(false);
    expect(dlg.find('[data-cm-confirm]').text()).toBe('Generate code map');
    expect(dlg.find('[data-cm-dialog-cancel]').text()).toBe('Cancel');
  });

  it('runs nothing when cancelled, and shows again on the next run', async () => {
    const api = bridge();
    await mountView();
    await wrapper.find('[data-cm-generate]').trigger('click');
    await wrapper.find('[data-cm-dialog-cancel]').trigger('click');
    expect(wrapper.find('[data-cm-dialog]').exists()).toBe(false);
    expect(api.start).not.toHaveBeenCalled();
    await wrapper.find('[data-cm-generate]').trigger('click');
    expect(wrapper.find('[data-cm-dialog]').exists()).toBe(true);
    await wrapper.find('[data-cm-confirm]').trigger('click');
    await flushPromises();
    expect(api.start).toHaveBeenCalledTimes(1);
    emit({ type: 'done', run: running({ state: 'done' }) });
    await flushPromises();
    await wrapper.find('[data-cm-generate]').trigger('click');
    expect(wrapper.find('[data-cm-dialog]').exists()).toBe(true);
  });

  it('re-reads the preflight each time it opens', async () => {
    const api = bridge();
    await mountView();
    const before = api.preflight.mock.calls.length;
    await wrapper.find('[data-cm-generate]').trigger('click');
    await flushPromises();
    expect(api.preflight.mock.calls.length).toBe(before + 1);
  });

  it('warns when HEAD differs from the analysed commit or the tree is dirty', async () => {
    bridge({ preflight: preflightOf({ commit: { analysed: SHA, head: HEAD, differs: true, dirty: true } }) });
    await mountView();
    await wrapper.find('[data-cm-generate]').trigger('click');
    await flushPromises();
    const w = wrapper.find('[data-cm-worktree]');
    expect(w.exists()).toBe(true);
    expect(w.text()).toMatch(/uncommitted changes/i);
    expect(w.text()).toMatch(/bbbbbbb/);
    expect(w.text()).toMatch(/re-analys/i);
  });
});

describe('Code Map screen: progress and cancel (FR-163)', () => {
  it('shows elapsed time, files read and recent tool actions, and Cancel stops the run', async () => {
    const api = bridge({ status: { ok: true, running: true, run: running() } });
    await mountView();
    const p = wrapper.find('[data-cm-progress]');
    expect(p.exists()).toBe(true);
    expect(p.find('[data-cm-elapsed]').text()).toContain('1:05');
    expect(p.find('[data-cm-files-read]').text()).toContain('12');
    expect(p.findAll('[data-cm-actions] li').map((l) => l.text())).toContain('Read src/main/ai/askGraph.js');
    expect(wrapper.find('[data-cm-empty]').exists()).toBe(false);
    await p.find('[data-cm-cancel]').trigger('click');
    await flushPromises();
    expect(api.cancel).toHaveBeenCalledTimes(1);
  });

  it('follows progress events', async () => {
    bridge({ status: { ok: true, running: true, run: running() } });
    await mountView();
    emit({ type: 'progress', run: running({ elapsedMs: 125_000, filesRead: 40, recentActions: ['Read src/x.js'] }) });
    await flushPromises();
    expect(wrapper.find('[data-cm-elapsed]').text()).toContain('2:05');
    expect(wrapper.find('[data-cm-files-read]').text()).toContain('40');
    expect(wrapper.find('[data-cm-actions]').text()).toContain('Read src/x.js');
  });

  it('shows elapsed time only for Gemini CLI', async () => {
    bridge({ status: { ok: true, running: true, run: running({ provider: 'cli:gemini', model: 'Gemini CLI', streamed: false, filesRead: 0, recentActions: [] }) } });
    await mountView();
    expect(wrapper.find('[data-cm-elapsed]').exists()).toBe(true);
    expect(wrapper.find('[data-cm-files-read]').exists()).toBe(false);
    expect(wrapper.find('[data-cm-actions]').exists()).toBe(false);
  });

  it('survives navigating away and back', async () => {
    bridge();
    const { store } = await mountView();
    await wrapper.find('[data-cm-generate]').trigger('click');
    await wrapper.find('[data-cm-confirm]').trigger('click');
    await flushPromises();
    emit({ type: 'started', run: running({ elapsedMs: 0 }) });
    await flushPromises();
    expect(wrapper.find('[data-cm-progress]').exists()).toBe(true);
    wrapper.unmount();
    store.go('overview');
    // events keep arriving while another screen is shown
    emit({ type: 'progress', run: running({ elapsedMs: 200_000, filesRead: 77 }) });
    // main no longer answers the status (e.g. it is slow): the store still has the run
    window.insight.codemap.status = vi.fn(async () => ({ ok: true, running: true, run: running({ elapsedMs: 200_000, filesRead: 77 }) }));
    store.go('codemap');
    await mountView({ fresh: false });
    expect(wrapper.find('[data-cm-progress]').exists()).toBe(true);
    expect(wrapper.find('[data-cm-files-read]').text()).toContain('77');
    expect(useCodemapStore(pinia).running).toBe(true);
  });
});

describe('Code Map screen: stale banner (FR-166)', () => {
  it('lists the changed, added and removed modules, and Update map opens the dialog in update mode', async () => {
    const stale = { changed: ['src/api'], added: ['src/jobs'], removed: ['src/legacy'] };
    const api = bridge({
      preflight: preflightOf({ mode: 'update', stale, previousMapId: 7 }),
      latest: { ok: true, map: MAP, failed: null },
      stale: { ok: true, hasMap: true, mapId: 7, mapCommit: SHA, currentCommit: HEAD, isStale: true, stale },
    });
    await mountView();
    const banner = wrapper.find('[data-cm-stale]');
    expect(banner.exists()).toBe(true);
    expect(banner.find('[data-cm-stale-changed]').text()).toContain('src/api');
    expect(banner.find('[data-cm-stale-added]').text()).toContain('src/jobs');
    expect(banner.find('[data-cm-stale-removed]').text()).toContain('src/legacy');
    await banner.find('[data-cm-update]').trigger('click');
    await flushPromises();
    const dlg = wrapper.find('[data-cm-dialog]');
    expect(dlg.exists()).toBe(true);
    expect(dlg.find('[data-cm-row="context"]').text()).toMatch(/reads only the changed modules/i);
    await dlg.find('[data-cm-confirm]').trigger('click');
    await flushPromises();
    expect(api.start).toHaveBeenCalledWith({ provider: 'cli:claude', mode: 'update' });
  });

  it('shows no banner when the map is current', async () => {
    bridge({ latest: { ok: true, map: MAP, failed: null }, stale: { ok: true, hasMap: true, isStale: false, stale: { changed: [], added: [], removed: [] } } });
    await mountView();
    expect(wrapper.find('[data-cm-stale]').exists()).toBe(false);
    expect(wrapper.find('[data-cm-empty]').exists()).toBe(false);
    expect(wrapper.find('[data-cm-header]').text()).toContain('jefffinance');
  });
});

describe('Code Map screen: a failed run', () => {
  it('shows the error and links to the Report tab', async () => {
    bridge({ status: { ok: true, running: false, run: running({ state: 'failed', code: 'parse_failed', error: 'CODEMAP_JSON block missing' }) } });
    const { store } = await mountView();
    const f = wrapper.find('[data-cm-failed]');
    expect(f.exists()).toBe(true);
    expect(f.text()).toContain('CODEMAP_JSON block missing');
    await f.find('[data-cm-report-link]').trigger('click');
    expect(store.state.cmTab).toBe('report');
    expect(wrapper.find('[data-cm-tab-panel="report"]').text()).toContain('CODEMAP_JSON block missing');
  });

  it('shows a stored failed run from codemap:latest the same way', async () => {
    bridge({ latest: { ok: true, map: null, failed: { ...MAP, id: 8, status: 'failed', map: null, rawOutput: 'garbage', validation: { status: 'failed', code: 'schema_failed', error: 'nodes must be a list' } } } });
    await mountView();
    expect(wrapper.find('[data-cm-failed]').text()).toContain('nodes must be a list');
  });

  it('shows the start failure (for example busy)', async () => {
    const api = bridge();
    api.start.mockResolvedValueOnce({ ok: false, code: 'busy', message: 'A code map run is already going for this repository.' });
    await mountView();
    await wrapper.find('[data-cm-generate]').trigger('click');
    await wrapper.find('[data-cm-confirm]').trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-cm-failed]').text()).toContain('already going');
  });
});
