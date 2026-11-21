// PROMPT-001: the preload bridge exposes prompts.list / get / save / reset
// over prompts:list, prompts:get, prompts:save and prompts:reset.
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

describe('prompts bridge (PROMPT-001)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('routes list, get, save and reset to their channels', async () => {
    await api.prompts.list();
    await api.prompts.get('ask.system');
    await api.prompts.save({ id: 'ask.system', parts: { instructions: 'x' } });
    await api.prompts.reset('ask.system');
    expect(invoke.mock.calls).toEqual([
      [IPC.PROMPTS_LIST],
      [IPC.PROMPTS_GET, 'ask.system'],
      [IPC.PROMPTS_SAVE, { id: 'ask.system', parts: { instructions: 'x' } }],
      [IPC.PROMPTS_RESET, 'ask.system'],
    ]);
    expect(IPC.PROMPTS_LIST).toBe('prompts:list');
  });
});
