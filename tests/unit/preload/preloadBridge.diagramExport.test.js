// CDIAG-011: the preload bridge exposes diagrams:export and diagrams:copy as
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

describe('diagram export bridge (CDIAG-011)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('defines the channels', () => {
    expect(IPC.DIAGRAMS_EXPORT).toBe('diagrams:export');
    expect(IPC.DIAGRAMS_COPY).toBe('diagrams:copy');
  });

  it('routes export and copy to their channels', async () => {
    const req = { format: 'mmd', fileName: 'a.mmd', data: 'x' };
    await api.diagrams.export(req);
    await api.diagrams.copy('flowchart LR\n');
    expect(invoke.mock.calls).toEqual([
      [IPC.DIAGRAMS_EXPORT, req],
      [IPC.DIAGRAMS_COPY, 'flowchart LR\n'],
    ]);
  });
});
