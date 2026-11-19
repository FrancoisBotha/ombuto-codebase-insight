// CDIAG-007: the preload bridge exposes diagrams:list and diagrams:get as
// narrow functions over their channels.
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

describe('diagrams bridge (CDIAG-007)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('defines the channels', () => {
    expect(IPC.DIAGRAMS_LIST).toBe('diagrams:list');
    expect(IPC.DIAGRAMS_GET).toBe('diagrams:get');
  });

  it('routes list and get to their channels', async () => {
    await api.diagrams.list();
    await api.diagrams.get('erd');
    await api.diagrams.get('class', { kind: 'module', path: 'src/a' });
    await api.diagrams.get('import_neighbourhood', { kind: 'file', path: 'src/a.js' }, { hops: 2 });
    expect(invoke.mock.calls).toEqual([
      [IPC.DIAGRAMS_LIST],
      [IPC.DIAGRAMS_GET, 'erd', null, null],
      [IPC.DIAGRAMS_GET, 'class', { kind: 'module', path: 'src/a' }, null],
      [IPC.DIAGRAMS_GET, 'import_neighbourhood', { kind: 'file', path: 'src/a.js' }, { hops: 2 }],
    ]);
  });
});
