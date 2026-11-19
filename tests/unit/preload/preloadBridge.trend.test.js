// TREND-005: the preload bridge exposes the trend queries, the change summary,
// incremental re-analysis, the HEAD-change event and the "Auto re-analyse on
// branch switch" setting as narrow functions over their channels.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const listeners = new Map();
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: {
    invoke,
    send: vi.fn(),
    on: (ch, fn) => listeners.set(fn, ch),
    removeListener: (_ch, fn) => listeners.delete(fn),
  },
  webUtils: { getPathForFile: vi.fn() },
};

function loadPreload() {
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const original = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return electronMock;
    return original.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(PRELOAD)];
    require(PRELOAD);
  } finally {
    Module._load = original;
  }
  return exposed.insight;
}

describe('trend and re-analyse bridge (TREND-005)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    listeners.clear();
    api = loadPreload();
  });

  it('routes the trend queries and the change summary to their channels', async () => {
    await api.trends.health();
    await api.trends.risks();
    await api.trends.complexity();
    await api.trends.complexity({ risingOnly: true, limit: 20 });
    await api.repo.changeSummary();
    await api.repo.changeSummary('repo-1');
    expect(invoke.mock.calls).toEqual([
      [IPC.TREND_HEALTH],
      [IPC.TREND_RISKS],
      [IPC.TREND_COMPLEXITY],
      [IPC.TREND_COMPLEXITY, { risingOnly: true, limit: 20 }],
      [IPC.CHANGE_SUMMARY],
      [IPC.CHANGE_SUMMARY, 'repo-1'],
    ]);
  });

  it('starts an incremental re-analysis and reads / writes the auto re-analyse setting', async () => {
    await api.repo.reanalyse();
    await api.settings.autoReanalyse();
    await api.settings.setAutoReanalyse(true);
    expect(invoke.mock.calls).toEqual([[IPC.REPO_REANALYSE], [IPC.SETTINGS_AUTO_REANALYSE_GET], [IPC.SETTINGS_AUTO_REANALYSE_SET, true]]);
  });

  it('subscribes to HEAD-change events with the payload only, and unsubscribes', () => {
    const cb = vi.fn();
    const off = api.repo.onHeadChanged(cb);
    const [[listener, channel]] = [...listeners.entries()];
    expect(channel).toBe(IPC.HEAD_CHANGED_EVENT);
    listener({ sender: 'ipc-event' }, { changed: true, hasSnapshot: false });
    expect(cb).toHaveBeenCalledWith({ changed: true, hasSnapshot: false });
    off();
    expect(listeners.size).toBe(0);
  });
});
