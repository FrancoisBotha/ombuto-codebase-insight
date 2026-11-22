// @vitest-environment happy-dom
// PIPE-005 (epic 32 FR-189, §6): stage switches on the Analysis Pipeline rows.
// Switches only on the six independent stages (two on Dependencies & secrets),
// locks with the registry reason on the rest, Extract blame locked with
// "Needs Extract history" while history is off, "Off in Repository Settings" links (REPSET-005), the
// muted "Applies from the next run" line, and "Off for this repo" (with its
// origin) in a switched-off stage's unit label slot.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import IndexingView from '../../../src/renderer/views/IndexingView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { LOCKED_STAGES, defaultSwitches } from '../../../src/shared/pipeline/stageSwitches.js';
import { stageControls, offForRepoLabel, parseStageSwitches } from '../../../src/renderer/lib/stageSwitchModel.js';
import { runFromStatus } from '../../../src/renderer/lib/indexingModel.js';

const NOW_S = Math.floor(Date.now() / 1000);
const REPO = { path: 'C:\\dev\\harbor-api', repoId: 'id1', name: 'harbor-api', headSha: 'a91f3c2deadbeef', branch: 'main', committedAt: 1, lastAnalysedAt: NOW_S - 3600 };
const ALL = ['extract_files', 'extract_history', 'extract_blame', 'transform', 'deps_secrets', 'load_reporting', 'ai_enrichment', 'embed_code'];
const done = (stage) => ({ stage, status: 'done', startedAt: NOW_S - 100, finishedAt: NOW_S - 90, durationMs: 10_000, rowsWritten: 5, error: null });
const LAST_RUN = {
  runId: 7, commitSha: REPO.headSha, status: 'done', startedAt: NOW_S - 100, finishedAt: NOW_S - 10, durationMs: 90_000, error: null,
  stages: ALL.map(done),
};

let listeners;
let stored;
function makeBridge({ status = LAST_RUN, switches = null, secretScan = true, semanticSearch = true, moduleSummaries = true, repoPrefs = null } = {}) {
  listeners = [];
  stored = switches ? { ...switches } : defaultSwitches();
  return {
    getAppInfo: async () => ({ name: 'insight', version: '1.0.0' }),
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      openDialog: vi.fn(), openPath: vi.fn(), openDropped: vi.fn(), pathForFile: vi.fn(),
      refresh: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null })),
      reanalyse: vi.fn(async () => ({ ok: true, status: 'indexing', repo: REPO, run: null, incremental: true })),
      info: vi.fn(async () => ({ ...REPO, analysedAt: NOW_S - 3600, fileCount: 5, lastRun: null })),
      score: vi.fn(async () => null),
    },
    recents: { list: vi.fn(async () => []), remove: vi.fn() },
    run: {
      status: vi.fn(async () => status),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    settings: {
      analysisStages: vi.fn(async () => ({ ...stored })),
      setAnalysisStages: vi.fn(async (patch) => {
        stored = { ...stored, ...patch };
        if (stored.extract_history === false) stored.extract_blame = false;
        return { ok: true, switches: { ...stored } };
      }),
      secretScan: vi.fn(async () => secretScan),
      semanticSearch: vi.fn(async () => semanticSearch),
      moduleSummaries: vi.fn(async () => moduleSummaries),
      ...(repoPrefs ? { currentRepoPreferences: vi.fn(async () => ({ ...repoPrefs })) } : {}),
    },
    inventory: { summary: vi.fn(async () => null) },
    files: { tree: vi.fn(async () => null), content: vi.fn(async () => null), search: vi.fn(async () => []) },
  };
}
const push = (e) => listeners.forEach((l) => l(e));

let pinia;
async function mountScreen(opts) {
  const bridge = makeBridge(opts);
  window.insight = bridge;
  const repoStore = useRepoStore();
  repoStore.start();
  await repoStore.setOpened({ ok: true, status: 'ready', repo: REPO, run: { runId: 7, status: 'done' } });
  useInsightStore().go('indexing');
  const w = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return { w, bridge, repoStore };
}
const row = (w, id) => w.find(`[data-stage="${id}"]`);
const sw = (w, id) => w.find(`[data-stage-switch="${id}"]`);

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  useRepoStore().stop();
  delete window.insight;
});

describe('stage rows: switches and locks', () => {
  it('shows switches only on the six independent stages, two on Dependencies & secrets', async () => {
    const { w } = await mountScreen();
    const ids = w.findAll('[data-stage-switch]').map((s) => s.attributes('data-stage-switch'));
    expect(ids).toEqual(['extract_history', 'extract_blame', 'dependencies', 'secret_scan', 'ai_enrichment', 'embed_code']);
    const deps = row(w, 'deps_secrets').findAll('[data-stage-switch]').map((s) => s.attributes('data-stage-switch'));
    expect(deps).toEqual(['dependencies', 'secret_scan']);
    for (const id of ['extract_files', 'transform', 'load_reporting']) expect(row(w, id).find('[data-stage-switch]').exists()).toBe(false);
    // Settings toggle style: role=switch with aria-checked, every switch on by default.
    for (const s of w.findAll('[data-stage-switch]')) {
      expect(s.attributes('role')).toBe('switch');
      expect(s.attributes('aria-checked')).toBe('true');
    }
    w.unmount();
  });

  it('sits at the right end of the row, left of the count', async () => {
    const { w } = await mountScreen();
    const right = row(w, 'embed_code').find('[data-stage-right]');
    const kids = right.element.children;
    expect(kids[0].querySelector('[data-stage-switch="embed_code"]')).not.toBeNull();
    expect(right.find('[data-stage-count]').exists()).toBe(true);
    const order = [...right.element.querySelectorAll('[data-stage-switch], [data-stage-count]')].map((e) => (e.hasAttribute('data-stage-count') ? 'count' : 'switch'));
    expect(order).toEqual(['switch', 'count']);
    w.unmount();
  });

  it('locks Extract files, Transform and Load reporting with mdi-lock-outline and the registry reason', async () => {
    const { w } = await mountScreen();
    for (const { stage, reason } of LOCKED_STAGES) {
      const lock = row(w, stage).find('[data-stage-lock]');
      expect(lock.exists()).toBe(true);
      expect(lock.classes()).toContain('mdi-lock-outline');
      expect(lock.attributes('title')).toBe(reason);
    }
    expect(row(w, 'embed_code').find('[data-stage-lock]').exists()).toBe(false);
    w.unmount();
  });
});

describe('Extract blame needs Extract history', () => {
  it('switching Extract history off turns Extract blame off and locks it', async () => {
    const { w, bridge } = await mountScreen();
    await sw(w, 'extract_history').trigger('click');
    await flushPromises();
    expect(bridge.settings.setAnalysisStages).toHaveBeenCalledWith({ extract_history: false });
    expect(sw(w, 'extract_history').attributes('aria-checked')).toBe('false');
    const blame = sw(w, 'extract_blame');
    expect(blame.attributes('aria-checked')).toBe('false');
    expect(blame.attributes('aria-disabled')).toBe('true');
    const lock = row(w, 'extract_blame').find('[data-switch-lock="extract_blame"]');
    expect(lock.exists()).toBe(true);
    expect(lock.classes()).toContain('mdi-lock-outline');
    expect(lock.attributes('title')).toBe('Needs Extract history');
    expect(row(w, 'extract_blame').text()).toContain('Needs Extract history');
    // A locked switch does not save.
    await blame.trigger('click');
    await flushPromises();
    expect(bridge.settings.setAnalysisStages).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('shows blame locked on mount when the stored history switch is off', async () => {
    const { w } = await mountScreen({ switches: { ...defaultSwitches(), extract_history: false, extract_blame: false } });
    expect(sw(w, 'extract_blame').attributes('aria-disabled')).toBe('true');
    expect(row(w, 'extract_blame').find('[data-switch-lock="extract_blame"]').exists()).toBe(true);
    w.unmount();
  });
});

describe('Off in Repository Settings (REPSET-005)', () => {
  it('shows a teal link that opens Repository Settings at the option, and disables the switch', async () => {
    const { w, bridge } = await mountScreen({ semanticSearch: false, secretScan: false, moduleSummaries: false });
    for (const id of ['embed_code', 'secret_scan', 'ai_enrichment']) {
      const link = w.find(`[data-off-in-settings="${id}"]`);
      expect(link.exists()).toBe(true);
      expect(link.text()).toBe('Off in Repository Settings');
      expect(link.attributes('style')).toContain('var(--om-teal)');
      expect(sw(w, id).attributes('aria-disabled')).toBe('true');
    }
    // Dependencies stays switchable beside a disabled Secret scan.
    expect(sw(w, 'dependencies').attributes('aria-disabled')).toBe('false');
    expect(w.find('[data-off-in-settings="dependencies"]').exists()).toBe(false);
    await sw(w, 'embed_code').trigger('click');
    await flushPromises();
    expect(bridge.settings.setAnalysisStages).not.toHaveBeenCalled();
    await w.find('[data-off-in-settings="embed_code"]').trigger('click');
    const store = useInsightStore();
    expect(store.scr).toBe('repo-settings');
    expect(store.state.sfocus).toBe('semantic-search');
    w.unmount();
  });

  it('opens each option at its own Repository Settings row', async () => {
    const { w } = await mountScreen({ semanticSearch: false, secretScan: false, moduleSummaries: false });
    const store = useInsightStore();
    for (const [id, row] of [['secret_scan', 'secret-scan'], ['ai_enrichment', 'module-summaries'], ['embed_code', 'semantic-search']]) {
      await w.find(`[data-off-in-settings="${id}"]`).trigger('click');
      expect(store.scr).toBe('repo-settings');
      expect(store.state.sfocus).toBe(row);
      store.go('indexing');
    }
    w.unmount();
  });

  it('reads the open repo’s own values when main reports them', async () => {
    const { w } = await mountScreen({ semanticSearch: true, secretScan: true, moduleSummaries: true, repoPrefs: { secretScan: false, moduleSummaries: true, semanticSearch: true } });
    expect(w.find('[data-off-in-settings="secret_scan"]').exists()).toBe(true);
    expect(w.find('[data-off-in-settings="ai_enrichment"]').exists()).toBe(false);
    w.unmount();
  });

  it('shows no link while the global settings are on', async () => {
    const { w } = await mountScreen();
    expect(w.find('[data-off-in-settings]').exists()).toBe(false);
    w.unmount();
  });
});

describe('Applies from the next run', () => {
  it('persists the change and shows the muted line beside Re-run until the next run starts', async () => {
    const { w, bridge } = await mountScreen();
    expect(w.find('[data-pending-change]').exists()).toBe(false);
    await sw(w, 'embed_code').trigger('click');
    await flushPromises();
    expect(bridge.settings.setAnalysisStages).toHaveBeenCalledWith({ embed_code: false });
    expect(sw(w, 'embed_code').attributes('aria-checked')).toBe('false');
    const line = w.find('[data-pending-change]');
    expect(line.exists()).toBe(true);
    expect(line.text()).toBe('Applies from the next run');
    expect(line.attributes('style')).toContain('var(--om-text-muted)');
    // Under the header, beside the Re-run button.
    const header = w.find('[data-pipeline-header]');
    expect(header.find('[data-pending-change]').exists()).toBe(true);
    expect(header.find('[data-rerun]').exists()).toBe(true);
    // Still shown after leaving and coming back to the screen.
    w.unmount();
    const w2 = mount(IndexingView, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    expect(w2.find('[data-pending-change]').exists()).toBe(true);
    // The next run starts: the line goes.
    push({ type: WORKER_MSG.RUN_STARTED, runId: 8, repoId: 'id1', commitSha: REPO.headSha, stages: ALL.map((id) => ({ id })) });
    await flushPromises();
    expect(w2.find('[data-pending-change]').exists()).toBe(false);
    w2.unmount();
  });

  it('does not show the line when saving fails', async () => {
    const { w, bridge } = await mountScreen();
    bridge.settings.setAnalysisStages.mockResolvedValueOnce({ ok: false, message: 'No repository is open.' });
    await sw(w, 'embed_code').trigger('click');
    await flushPromises();
    expect(w.find('[data-pending-change]').exists()).toBe(false);
    expect(sw(w, 'embed_code').attributes('aria-checked')).toBe('true');
    w.unmount();
  });
});

describe('Off for this repo', () => {
  const skippedRun = (stageSwitches) => ({
    ...LAST_RUN,
    stageSwitches,
    stages: LAST_RUN.stages.map((s) => (s.stage === 'embed_code' || s.stage === 'deps_secrets'
      ? { ...s, status: 'skipped', rowsWritten: null, error: 'Off for this repo' }
      : s)),
  });

  it('shows "Off for this repo" in the unit label slot', async () => {
    const { w } = await mountScreen({ status: skippedRun({}) });
    expect(row(w, 'embed_code').find('[data-stage-unit]').text()).toBe('Off for this repo');
    w.unmount();
  });

  it('adds "· results from <sha7>" when stage_switches records a fromCommit', async () => {
    const { w } = await mountScreen({ status: skippedRun(JSON.stringify({ dependencies: { state: 'carried', fromCommit: '3f2a91cdeadbeef' }, embed_code: { state: 'off', fromCommit: null } })) });
    expect(row(w, 'deps_secrets').find('[data-stage-unit]').text()).toBe('Off for this repo · results from 3f2a91c');
    expect(row(w, 'embed_code').find('[data-stage-unit]').text()).toBe('Off for this repo');
    w.unmount();
  });
});

describe('stageSwitchModel', () => {
  it('stageControls: locks, switches and the needs relation', () => {
    expect(stageControls('transform', { switches: defaultSwitches() })).toEqual({ lock: LOCKED_STAGES[1].reason, switches: [] });
    const blame = stageControls('extract_blame', { switches: { extract_history: false } }).switches[0];
    expect(blame).toMatchObject({ id: 'extract_blame', on: false, disabled: true, lockReason: 'Needs Extract history' });
    const ai = stageControls('ai_enrichment', { switches: null, globals: { moduleSummaries: false } }).switches[0];
    expect(ai).toMatchObject({ on: true, disabled: true, offInSettings: true, settingsTarget: { sfocus: 'module-summaries' } });
    // Unknown global (null) is not "off".
    expect(stageControls('embed_code', { switches: null, globals: { semanticSearch: null } }).switches[0].offInSettings).toBe(false);
  });

  it('offForRepoLabel and parseStageSwitches', () => {
    expect(offForRepoLabel({ id: 'embed_code', status: 'skipped', message: 'Semantic search is off' })).toBeNull();
    expect(offForRepoLabel({ id: 'ai_enrichment', status: 'skipped', message: 'Off for this repo' }, { ai_enrichment: { state: 'carried', fromCommit: 'abcdef1234' } })).toBe('Off for this repo · results from abcdef1');
    expect(parseStageSwitches('not json')).toEqual({});
    expect(parseStageSwitches('{"a":1}')).toEqual({ a: 1 });
    expect(runFromStatus({ ...LAST_RUN, stageSwitches: '{"embed_code":{"state":"off","fromCommit":null}}' }).stageSwitches).toEqual({ embed_code: { state: 'off', fromCommit: null } });
    expect(runFromStatus(LAST_RUN).stageSwitches).toEqual({});
  });
});
