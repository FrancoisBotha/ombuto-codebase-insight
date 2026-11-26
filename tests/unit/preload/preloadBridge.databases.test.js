// DBTAB-002: the preload bridge exposes databases.deleteData(repoId) and
// databases.forget(repoId) over databases:delete-data and databases:forget.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: { invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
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

describe('databases bridge (DBTAB-002)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('routes deleteData and forget to their channels with the repo id only', async () => {
    const id = 'a'.repeat(32);
    await api.databases.deleteData(id, 'extra');
    await api.databases.forget(id, 'extra');
    expect(invoke.mock.calls).toEqual([
      [IPC.DATABASES_DELETE_DATA, id],
      [IPC.DATABASES_FORGET, id],
    ]);
  });

  it('keeps recents.remove on recents:remove', async () => {
    await api.recents.remove('b'.repeat(32));
    expect(invoke.mock.calls).toEqual([[IPC.RECENTS_REMOVE, 'b'.repeat(32)]]);
  });
});
