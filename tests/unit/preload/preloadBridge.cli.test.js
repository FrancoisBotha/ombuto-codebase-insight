// LCLI-005: the preload bridge exposes the local CLI and LLM guard tier calls
// as narrow functions over their channels on the existing window.insight
// bridge (no raw ipcRenderer or Node API reaches the renderer), and main
// registers a handler for each of them.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const MAIN = path.join(ROOT, 'src/main/main.js');

const NEW_CHANNELS = {
  CLI_DETECT: 'cli:detect',
  CLI_SETTINGS_GET: 'cli:settings:get',
  CLI_SELECT: 'cli:select',
  CLI_TEMPLATE_SET: 'cli:template:set',
  CLI_TEMPLATE_RESET: 'cli:template:reset',
  CLI_BYPASS_GET: 'cli:bypass:get',
  CLI_BYPASS_SET: 'cli:bypass:set',
  CLI_TEST: 'cli:test',
  LLM_GUARD_SETTINGS_GET: 'guard:llm:settings:get',
  LLM_GUARD_SETTINGS_SET: 'guard:llm:settings:set',
  LLM_GUARD_LATENCY_GET: 'guard:llm:latency:get',
};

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

describe('local CLI and LLM guard bridge (LCLI-005)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    api = loadPreload();
  });

  it('defines the channels and documents them in the ipcChannels header', () => {
    for (const [key, name] of Object.entries(NEW_CHANNELS)) expect(IPC[key], key).toBe(name);
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of Object.keys(NEW_CHANNELS)) expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
  });

  it('routes the cli calls to their channels, passing arguments only when given', async () => {
    await api.cli.detect();
    await api.cli.detect({ refresh: true });
    await api.cli.settings();
    await api.cli.select('cli:codex');
    await api.cli.setTemplate({ id: 'cli:claude', args: ['-p'], bypass: false });
    await api.cli.resetTemplate({ id: 'cli:claude', bypass: true });
    await api.cli.bypass();
    await api.cli.setBypass(true);
    await api.cli.test();
    await api.cli.test('cli:gemini');
    expect(invoke.mock.calls).toEqual([
      [IPC.CLI_DETECT],
      [IPC.CLI_DETECT, { refresh: true }],
      [IPC.CLI_SETTINGS_GET],
      [IPC.CLI_SELECT, 'cli:codex'],
      [IPC.CLI_TEMPLATE_SET, { id: 'cli:claude', args: ['-p'], bypass: false }],
      [IPC.CLI_TEMPLATE_RESET, { id: 'cli:claude', bypass: true }],
      [IPC.CLI_BYPASS_GET],
      [IPC.CLI_BYPASS_SET, true],
      [IPC.CLI_TEST],
      [IPC.CLI_TEST, 'cli:gemini'],
    ]);
    expect(Object.keys(api.cli).sort()).toEqual(['bypass', 'detect', 'resetTemplate', 'select', 'setBypass', 'setTemplate', 'settings', 'test']);
  });

  it('adds the LLM guard tier calls to the existing guard group', async () => {
    await api.guard.llmSettings();
    await api.guard.setLlmSettings({ llmTierEnabled: true });
    await api.guard.llmLatency();
    expect(invoke.mock.calls).toEqual([
      [IPC.LLM_GUARD_SETTINGS_GET],
      [IPC.LLM_GUARD_SETTINGS_SET, { llmTierEnabled: true }],
      [IPC.LLM_GUARD_LATENCY_GET],
    ]);
    // The epic 11 guard calls are still there.
    expect(typeof api.guard.settings).toBe('function');
    expect(typeof api.guard.respond).toBe('function');
  });

  it('exposes plain functions only: no ipcRenderer, no Node API, nothing that returns the IPC event', async () => {
    expect(api.ipcRenderer).toBeUndefined();
    expect(api.cli.ipcRenderer).toBeUndefined();
    for (const fn of [...Object.values(api.cli), api.guard.llmSettings, api.guard.setLlmSettings, api.guard.llmLatency]) {
      expect(typeof fn).toBe('function');
    }
    await expect(api.cli.settings()).resolves.toBe('result');
  });

  it('main registers each handler on cliHandlers / guardHandlers', () => {
    const text = fs.readFileSync(MAIN, 'utf8');
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n', start));
    };
    for (const key of Object.keys(NEW_CHANNELS).filter((k) => k.startsWith('CLI_'))) expect(handler(key)).toMatch(/cliHandlers\.\w+\(/);
    for (const key of Object.keys(NEW_CHANNELS).filter((k) => k.startsWith('LLM_'))) expect(handler(key)).toMatch(/guardHandlers\.\w+\(/);
    // Activation goes through the existing provider flow, so the badge and privacy mode follow.
    expect(text).toMatch(/setProviderSettings:\s*\(patch\)\s*=>\s*aiHandlers\.setProviderSettings\(patch\)/);
  });
});
