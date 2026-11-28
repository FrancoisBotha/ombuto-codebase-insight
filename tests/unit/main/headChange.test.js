// Incremental re-analysis and HEAD-change detection (TREND-005, FR-090,
// FR-091): the opener's reanalyse() and checkHead() against a real fixture
// repository, the focus-driven HEAD-change monitor, and the persisted
// "Auto re-analyse on branch switch" setting (default off).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { createRepoOpener } from '../../../src/main/repo/openRepo.js';
import { createHeadChangeMonitor } from '../../../src/main/repo/headChangeMonitor.js';
import { createRecentsStore } from '../../../src/main/repo/recentsStore.js';
import { createExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';
import {
  createSettingsStore,
  AUTO_REANALYSE_LABEL,
  DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH,
} from '../../../src/main/settings/settingsStore.js';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

function seedCompletedRun(repoPath, userDataPath, headSha, branch = 'main') {
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: () => 0 }],
      startRun: { repoPath, repoId: repoId(repoPath), headSha, branch, exclusions: [] },
    });
  } finally {
    db.close();
  }
}

describe('auto re-analyse on branch switch setting', () => {
  it('is off by default, persists a boolean and rejects anything else', () => {
    expect(DEFAULT_AUTO_REANALYSE_ON_BRANCH_SWITCH).toBe(false);
    expect(AUTO_REANALYSE_LABEL).toBe('Auto re-analyse on branch switch');
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    expect(settings.getAutoReanalyseOnBranchSwitch()).toBe(false);
    expect(settings.setAutoReanalyseOnBranchSwitch(true)).toBe(true);
    expect(createSettingsStore({ store: backing }).getAutoReanalyseOnBranchSwitch()).toBe(true);
    for (const bad of ['yes', 1, null, undefined, {}]) expect(() => settings.setAutoReanalyseOnBranchSwitch(bad)).toThrow(TypeError);
    expect(settings.getAutoReanalyseOnBranchSwitch()).toBe(true);
  });

  it('falls back to off when the stored value is corrupt', () => {
    const settings = createSettingsStore({ store: memoryStore({ autoReanalyseOnBranchSwitch: 'on' }) });
    expect(settings.getAutoReanalyseOnBranchSwitch()).toBe(false);
  });
});

describe('opener reanalyse() and checkHead()', () => {
  let dir;
  let git;
  let userDataPath;
  let started;
  let opener;
  let firstSha;

  beforeAll(async () => {
    dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'insight-head-')));
    git = simpleGit(dir);
    await git.init(['--initial-branch=main']);
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
    await git.add('.');
    await git.commit('one');
    firstSha = (await git.revparse(['HEAD'])).trim();
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    started = [];
    opener = createRepoOpener({
      recents: createRecentsStore({ store: memoryStore() }),
      exclusions: createExclusionsStore({ store: memoryStore() }),
      userDataPath,
      startRun: async (msg) => {
        started.push(msg);
      },
    });
  });
  afterEach(async () => {
    await git.checkout('main');
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  it('reanalyse() without an open repo refuses', async () => {
    expect(await opener.reanalyse()).toMatchObject({ ok: false, reason: 'no-repo' });
  });

  it('reanalyse() starts an incremental run (no rebuild) at the current HEAD, picking up a new HEAD', async () => {
    seedCompletedRun(dir, userDataPath, firstSha);
    expect((await opener.open(dir)).status).toBe('ready');
    await git.checkoutLocalBranch('feature');
    fs.writeFileSync(path.join(dir, 'b.js'), 'const b = 2;\n');
    await git.add('.');
    await git.commit('two');
    const featureSha = (await git.revparse(['HEAD'])).trim();

    const result = await opener.reanalyse();
    expect(result).toMatchObject({ ok: true, status: 'indexing', incremental: true, rebuild: false });
    expect(result.repo).toMatchObject({ headSha: featureSha, branch: 'feature' });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ headSha: featureSha, branch: 'feature', repoPath: dir });
    expect(opener.current().headSha).toBe(featureSha);
    await git.checkout('main');
    await git.deleteLocalBranch('feature', true);
  });

  it('checkHead() reports no change while HEAD is the open commit', async () => {
    seedCompletedRun(dir, userDataPath, firstSha);
    await opener.open(dir);
    expect(await opener.checkHead()).toMatchObject({ changed: false, headSha: firstSha });
  });

  it('checkHead() reports a new HEAD, whether it has a snapshot, and moves the open repo to it', async () => {
    seedCompletedRun(dir, userDataPath, firstSha);
    await opener.open(dir);
    await git.checkoutLocalBranch('topic');
    fs.writeFileSync(path.join(dir, 'c.js'), 'const c = 3;\n');
    await git.add('.');
    await git.commit('three');
    const topicSha = (await git.revparse(['HEAD'])).trim();

    const change = await opener.checkHead();
    expect(change).toMatchObject({
      changed: true,
      repoId: repoId(dir),
      previousSha: firstSha,
      headSha: topicSha,
      branch: 'topic',
      hasSnapshot: false,
    });
    expect(opener.current().headSha).toBe(topicSha);
    expect(started).toEqual([]); // checking never starts a run on its own

    await git.checkout('main');
    expect(await opener.checkHead()).toMatchObject({ changed: true, previousSha: topicSha, headSha: firstSha, branch: 'main', hasSnapshot: true });
    await git.deleteLocalBranch('topic', true);
  });

  it('checkHead() without an open repo is a no-op', async () => {
    expect(await opener.checkHead()).toEqual({ changed: false, reason: 'no-repo' });
  });
});

describe('createHeadChangeMonitor', () => {
  const change = { changed: true, repoId: 'r1', previousSha: 'a'.repeat(40), headSha: 'b'.repeat(40), branch: 'feature', hasSnapshot: false };

  function setup({ check = change, auto = false, running = false } = {}) {
    const opener = { checkHead: vi.fn(async () => check), reanalyse: vi.fn(async () => ({ ok: true, status: 'indexing' })) };
    const settings = { getAutoReanalyseOnBranchSwitch: vi.fn(() => auto) };
    const emit = vi.fn();
    const monitor = createHeadChangeMonitor({ opener, settings, isRunning: () => running, emit });
    return { opener, settings, emit, monitor };
  }

  it('emits a head-changed event saying whether the new HEAD has a snapshot, without analysing when the setting is off', async () => {
    const { opener, emit, monitor } = setup();
    const result = await monitor.check();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toEqual({ ...change, autoReanalyse: false, started: false });
    expect(opener.reanalyse).not.toHaveBeenCalled();
    expect(result.started).toBe(false);
  });

  it('starts an incremental analysis when the setting is on', async () => {
    const { opener, emit, monitor } = setup({ auto: true });
    await monitor.check();
    expect(opener.reanalyse).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toMatchObject({ autoReanalyse: true, started: true, hasSnapshot: false });
  });

  it('does not analyse a HEAD that already has a snapshot, even with the setting on', async () => {
    const { opener, emit, monitor } = setup({ auto: true, check: { ...change, hasSnapshot: true } });
    await monitor.check();
    expect(opener.reanalyse).not.toHaveBeenCalled();
    expect(emit.mock.calls[0][0]).toMatchObject({ hasSnapshot: true, started: false });
  });

  it('emits nothing when HEAD did not change, and skips the check while a run is in flight', async () => {
    const quiet = setup({ check: { changed: false, headSha: 'a'.repeat(40) } });
    await quiet.monitor.check();
    expect(quiet.emit).not.toHaveBeenCalled();

    const busy = setup({ running: true, auto: true });
    expect(await busy.monitor.check()).toMatchObject({ changed: false, reason: 'busy' });
    expect(busy.opener.checkHead).not.toHaveBeenCalled();
    expect(busy.emit).not.toHaveBeenCalled();
  });

  it('coalesces overlapping focus checks into one', async () => {
    const { opener, monitor } = setup();
    await Promise.all([monitor.check(), monitor.check(), monitor.check()]);
    expect(opener.checkHead).toHaveBeenCalledTimes(1);
  });

  it('never throws: a git failure resolves to no change', async () => {
    const { opener, emit, monitor } = setup();
    opener.checkHead.mockRejectedValueOnce(new Error('git exploded'));
    expect(await monitor.check()).toMatchObject({ changed: false, reason: 'error' });
    expect(emit).not.toHaveBeenCalled();
  });
});
