// TOOLS-009 (epic 36, FR-201): toolAccess:tools gives Settings > MCP every tool
// in the registry, with its scope, row cap and input schema, whatever the
// scopes are set to, so the Available tools table can mark the ones whose
// scope is off.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createToolAccessStore } from '../../../src/main/settings/toolAccessStore.js';
import { createToolAccessHandlers } from '../../../src/main/settings/toolAccessIpc.js';
import { listTools } from '../../../src/main/ai/tools/registry.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function memoryStore(initial = {}) {
  const data = structuredClone(initial);
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

const handlers = (listToolsFn = listTools, initial = {}) =>
  createToolAccessHandlers({ toolAccess: createToolAccessStore({ store: memoryStore(initial) }), listTools: listToolsFn });

describe('toolAccess:tools (TOOLS-009)', () => {
  it('has a channel, a preload entry and a main handler', () => {
    expect(IPC.TOOL_ACCESS_TOOLS).toBe('toolAccess:tools');
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toContain("TOOL_ACCESS_TOOLS: 'toolAccess:tools'");
    expect(preload).toContain('tools: () => ipcRenderer.invoke(IPC.TOOL_ACCESS_TOOLS)');
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toContain('ipcMain.handle(IPC.TOOL_ACCESS_TOOLS, () => toolAccessHandlers.tools())');
  });

  it('returns every registry tool, in registry order, with scope, row cap and input schema', () => {
    const { tools } = handlers().tools();
    const all = listTools(['metrics', 'raw', 'source', 'ai']);
    expect(tools.map((t) => t.name)).toEqual(all.map((t) => t.name));
    expect(tools.length).toBeGreaterThanOrEqual(19);
    for (const t of tools) {
      expect(typeof t.description).toBe('string');
      expect(['metrics', 'raw', 'source', 'ai']).toContain(t.scope);
      expect(t.inputSchema?.type).toBe('object');
      expect(Object.keys(t).sort()).toEqual(['description', 'inputSchema', 'name', 'rowCap', 'scope']);
    }
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_hotspots', 'read_file', 'run_sql', 'list_ai_outputs']));
  });

  it('lists the tools of scopes that are turned off too', () => {
    const { tools } = handlers(listTools, { toolAccess: { enabled: true, scopes: { raw: false, source: false, ai: false } } }).tools();
    expect(tools.some((t) => t.scope === 'source')).toBe(true);
    expect(tools.some((t) => t.scope === 'ai')).toBe(true);
  });

  it('returns an empty list when no registry is injected', () => {
    expect(handlers(null).tools()).toEqual({ tools: [] });
  });
});
