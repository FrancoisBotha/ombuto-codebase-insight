// TOOLS-002 (epic 36 §3.4, FR-199): the AI tool access scopes, stored in
// main's electron-store under toolAccess.scopes (raw, source and ai; each on
// by default; metrics is always on), read and saved over their own IPC
// channels and the preload bridge (used by the Settings panel, TOOLS-005).
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { TOOL_SCOPES, TOGGLEABLE_TOOL_SCOPES, DEFAULT_TOOL_SCOPES } from '../../../src/shared/settings/toolScopes.js';
import { createToolAccessStore, openToolAccessStore } from '../../../src/main/settings/toolAccessStore.js';
import { createToolAccessHandlers } from '../../../src/main/settings/toolAccessIpc.js';
import { SCOPES } from '../../../src/main/ai/tools/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function memoryStore(initial = {}) {
  const data = structuredClone(initial);
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('tool scopes constants', () => {
  it('are the registry scopes; raw, source and ai can be turned off, each on by default', () => {
    expect(TOOL_SCOPES).toEqual(['metrics', 'raw', 'source', 'ai']);
    expect(SCOPES).toEqual(TOOL_SCOPES);
    expect(TOGGLEABLE_TOOL_SCOPES).toEqual(['raw', 'source', 'ai']);
    expect(DEFAULT_TOOL_SCOPES).toEqual({ metrics: true, raw: true, source: true, ai: true });
  });
});

describe('tool access store', () => {
  it('needs a get/set store', () => {
    expect(() => createToolAccessStore({})).toThrow(TypeError);
  });

  it('defaults every scope on, writing nothing', () => {
    const backing = memoryStore();
    const s = createToolAccessStore({ store: backing });
    expect(s.getScopes()).toEqual({ metrics: true, raw: true, source: true, ai: true });
    expect(s.enabledScopes()).toEqual(['metrics', 'raw', 'source', 'ai']);
    expect(backing.data).toEqual({});
  });

  it('stores a patch under toolAccess.scopes and keeps other toolAccess keys', () => {
    const backing = memoryStore({ toolAccess: { enabled: true } });
    const s = createToolAccessStore({ store: backing });
    expect(s.setScopes({ source: false })).toEqual({ metrics: true, raw: true, source: false, ai: true });
    expect(backing.data.toolAccess).toEqual({ enabled: true, scopes: { raw: true, source: false, ai: true } });
    s.setScopes({ ai: false });
    expect(s.enabledScopes()).toEqual(['metrics', 'raw']);
  });

  it('metrics is always on, whatever is stored', () => {
    const s = createToolAccessStore({ store: memoryStore({ toolAccess: { scopes: { metrics: false, raw: 'no', ai: false } } }) });
    expect(s.getScopes()).toEqual({ metrics: true, raw: true, source: true, ai: false });
    expect(() => s.setScopes({ metrics: false })).toThrow(TypeError);
    expect(s.setScopes({ metrics: true })).toEqual({ metrics: true, raw: true, source: true, ai: false });
  });

  it('rejects unknown scopes and non-boolean values, storing nothing', () => {
    const backing = memoryStore();
    const s = createToolAccessStore({ store: backing });
    expect(() => s.setScopes({ files: false })).toThrow(TypeError);
    expect(() => s.setScopes({ raw: 'off' })).toThrow(TypeError);
    expect(() => s.setScopes(null)).toThrow(TypeError);
    expect(backing.data).toEqual({});
  });

  describe('electron-store', () => {
    let dir;
    afterEach(() => dir && fs.rmSync(dir, { recursive: true, force: true }));

    it('persists toolAccess.scopes across opens', async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-tool-access-'));
      const a = await openToolAccessStore({ cwd: dir });
      a.setScopes({ raw: false });
      const b = await openToolAccessStore({ cwd: dir });
      expect(b.getScopes()).toEqual({ metrics: true, raw: false, source: true, ai: true });
      const file = JSON.parse(fs.readFileSync(path.join(dir, 'tool-access.json'), 'utf8'));
      expect(file.toolAccess.scopes).toEqual({ raw: false, source: true, ai: true });
    });
  });
});

describe('tool access IPC handlers', () => {
  it('get returns the scopes; set saves a patch', () => {
    const toolAccess = createToolAccessStore({ store: memoryStore() });
    const h = createToolAccessHandlers({ toolAccess });
    expect(h.getScopes()).toEqual({ metrics: true, raw: true, source: true, ai: true });
    expect(h.setScopes({ ai: false })).toEqual({ ok: true, scopes: { metrics: true, raw: true, source: true, ai: false } });
    expect(toolAccess.enabledScopes()).toEqual(['metrics', 'raw', 'source']);
  });

  it('set answers a message for a bad patch, saving nothing', () => {
    const toolAccess = createToolAccessStore({ store: memoryStore() });
    const h = createToolAccessHandlers({ toolAccess });
    const res = h.setScopes({ metrics: false });
    expect(res.ok).toBe(false);
    expect(typeof res.message).toBe('string');
    expect(h.getScopes().metrics).toBe(true);
  });

  it('needs the store', () => {
    expect(() => createToolAccessHandlers({})).toThrow(TypeError);
  });

  it('has its own channels, documented in the header, bridged by the preload', () => {
    expect(IPC.SETTINGS_TOOL_SCOPES_GET).toBe('settings:tool-scopes:get');
    expect(IPC.SETTINGS_TOOL_SCOPES_SET).toBe('settings:tool-scopes:set');
    const channels = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = channels.slice(0, channels.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_TOOL_SCOPES_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_TOOL_SCOPES_SET\b/m);
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toContain("SETTINGS_TOOL_SCOPES_GET: 'settings:tool-scopes:get'");
    expect(preload).toContain("SETTINGS_TOOL_SCOPES_SET: 'settings:tool-scopes:set'");
    expect(preload).toMatch(/toolScopes:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_TOOL_SCOPES_GET\)/);
    expect(preload).toMatch(/setToolScopes:\s*\(patch\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_TOOL_SCOPES_SET, patch\)/);
  });

  it('main registers both channels and passes the stored scopes to the tools', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_TOOL_SCOPES_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_TOOL_SCOPES_SET/);
    expect(main).toMatch(/createScopedTools\(\{\s*scopes:\s*\(\)\s*=>\s*toolAccess[^}]*enabledScopes\(\)/);
  });
});
