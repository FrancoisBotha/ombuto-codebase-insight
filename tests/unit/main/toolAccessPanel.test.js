// TOOLS-005 (epic 36 §3.5 / §6, FR-201, NFR-070): the main side of Settings >
// AI tool access. The on/off switch (toolAccess.enabled, off by default) and
// the scopes over toolAccess:get / toolAccess:set, the external agent setup
// snippets for the open repo (paths resolved by main) over
// toolAccess:snippets, and the last 50 calls of userData/tool-calls.jsonl over
// toolAccess:recentCalls.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createToolAccessStore } from '../../../src/main/settings/toolAccessStore.js';
import { createToolAccessHandlers } from '../../../src/main/settings/toolAccessIpc.js';
import { buildAgentSnippets, AGENT_IDS, mcpServerName } from '../../../src/main/settings/toolAccessSnippets.js';
import { createCallLog, readRecentCalls, RECENT_CALLS_LIMIT, CALL_LOG_FILE, CALL_LOG_ROTATED_FILE } from '../../../src/mcp/callLog.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function memoryStore(initial = {}) {
  const data = structuredClone(initial);
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

const WIN = {
  platform: 'win32',
  electronPath: 'C:\\app\\node_modules\\electron\\dist\\electron.exe',
  serverPath: 'C:\\app\\src\\mcp\\server.js',
  userDataPath: 'C:\\Users\\me\\AppData\\Roaming\\ombuto-codebase-insight',
  repoPath: 'C:\\code\\Jeff Finance',
  repoName: 'Jeff Finance',
};

const POSIX = {
  platform: 'linux',
  electronPath: '/opt/app/node_modules/electron/dist/electron',
  serverPath: '/opt/app/src/mcp/server.js',
  userDataPath: "/home/me/.config/ombuto-codebase-insight",
  repoPath: "/home/me/code/jeff's",
  repoName: "jeff's",
};

describe('tool access store: the on/off switch', () => {
  it('is off by default and setEnabled saves it next to the scopes', () => {
    const backing = memoryStore({ toolAccess: { scopes: { raw: false, source: true, ai: true } } });
    const s = createToolAccessStore({ store: backing });
    expect(s.isEnabled()).toBe(false);
    expect(s.setEnabled(true)).toBe(true);
    expect(s.isEnabled()).toBe(true);
    expect(backing.data.toolAccess).toEqual({ enabled: true, scopes: { raw: false, source: true, ai: true } });
    expect(() => s.setEnabled('yes')).toThrow(TypeError);
    expect(s.isEnabled()).toBe(true);
  });
});

describe('toolAccess:get / toolAccess:set', () => {
  it('get returns the switch (off) and the scopes', () => {
    const h = createToolAccessHandlers({ toolAccess: createToolAccessStore({ store: memoryStore() }) });
    expect(h.get()).toEqual({ enabled: false, scopes: { metrics: true, raw: true, source: true, ai: true } });
  });

  it('set saves the switch and a scopes patch together', () => {
    const toolAccess = createToolAccessStore({ store: memoryStore() });
    const h = createToolAccessHandlers({ toolAccess });
    expect(h.set({ enabled: true, scopes: { source: false } })).toEqual({
      ok: true,
      enabled: true,
      scopes: { metrics: true, raw: true, source: false, ai: true },
    });
    expect(toolAccess.isEnabled()).toBe(true);
    expect(toolAccess.enabledScopes()).toEqual(['metrics', 'raw', 'ai']);
    expect(h.set({ enabled: false })).toMatchObject({ ok: true, enabled: false });
  });

  it('set answers a message for a bad patch and saves nothing', () => {
    const backing = memoryStore();
    const h = createToolAccessHandlers({ toolAccess: createToolAccessStore({ store: backing }) });
    for (const bad of [null, 'on', { enabled: 'yes' }, { scopes: { metrics: false } }, { scopes: { files: true } }, { enabled: true, scopes: { raw: 1 } }, { other: true }]) {
      const res = h.set(bad);
      expect(res.ok, JSON.stringify(bad)).toBe(false);
      expect(typeof res.message).toBe('string');
    }
    expect(backing.data).toEqual({});
  });
});

describe('external agent snippets', () => {
  it('names one server per repo', () => {
    expect(mcpServerName('Jeff Finance')).toBe('insight-jeff-finance');
    expect(mcpServerName("jeff's")).toBe('insight-jeff-s');
    expect(mcpServerName('')).toBe('insight');
  });

  it('has Claude Code, Codex and Cursor, in that order', () => {
    expect(AGENT_IDS).toEqual(['claude-code', 'codex', 'cursor']);
    const s = buildAgentSnippets(WIN);
    expect(s.agents.map((a) => [a.id, a.label])).toEqual([['claude-code', 'Claude Code'], ['codex', 'Codex'], ['cursor', 'Cursor']]);
    expect(s.serverName).toBe('insight-jeff-finance');
    expect(s.repoPath).toBe(WIN.repoPath);
    for (const a of s.agents) {
      expect(a.command.length, a.id).toBeGreaterThan(0);
      expect(a.config.length, a.id).toBeGreaterThan(0);
      expect(a.configFile.length, a.id).toBeGreaterThan(0);
    }
  });

  it('Claude Code: claude mcp add with the env and the resolved paths; .mcp.json config', () => {
    const a = buildAgentSnippets(WIN).agents[0];
    expect(a.command).toBe(
      'claude mcp add insight-jeff-finance --env ELECTRON_RUN_AS_NODE=1 -- "C:\\app\\node_modules\\electron\\dist\\electron.exe" "C:\\app\\src\\mcp\\server.js" --repo "C:\\code\\Jeff Finance" --user-data "C:\\Users\\me\\AppData\\Roaming\\ombuto-codebase-insight"',
    );
    expect(JSON.parse(a.config)).toEqual({
      mcpServers: {
        'insight-jeff-finance': {
          command: WIN.electronPath,
          args: [WIN.serverPath, '--repo', WIN.repoPath, '--user-data', WIN.userDataPath],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      },
    });
    expect(a.configFile).toBe('.mcp.json');
  });

  it('Codex: codex mcp add; config.toml with escaped strings', () => {
    const a = buildAgentSnippets(WIN).agents[1];
    expect(a.command).toBe(
      'codex mcp add insight-jeff-finance --env ELECTRON_RUN_AS_NODE=1 -- "C:\\app\\node_modules\\electron\\dist\\electron.exe" "C:\\app\\src\\mcp\\server.js" --repo "C:\\code\\Jeff Finance" --user-data "C:\\Users\\me\\AppData\\Roaming\\ombuto-codebase-insight"',
    );
    expect(a.config).toBe(
      [
        '[mcp_servers.insight-jeff-finance]',
        'command = "C:\\\\app\\\\node_modules\\\\electron\\\\dist\\\\electron.exe"',
        'args = ["C:\\\\app\\\\src\\\\mcp\\\\server.js", "--repo", "C:\\\\code\\\\Jeff Finance", "--user-data", "C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\ombuto-codebase-insight"]',
        'env = { ELECTRON_RUN_AS_NODE = "1" }',
      ].join('\n'),
    );
    expect(a.configFile).toBe('~/.codex/config.toml');
  });

  it('Cursor: the server command line; .cursor/mcp.json config', () => {
    const a = buildAgentSnippets(WIN).agents[2];
    expect(a.command).toBe(
      '$env:ELECTRON_RUN_AS_NODE=1; & "C:\\app\\node_modules\\electron\\dist\\electron.exe" "C:\\app\\src\\mcp\\server.js" --repo "C:\\code\\Jeff Finance" --user-data "C:\\Users\\me\\AppData\\Roaming\\ombuto-codebase-insight"',
    );
    expect(JSON.parse(a.config).mcpServers['insight-jeff-finance'].args).toEqual([WIN.serverPath, '--repo', WIN.repoPath, '--user-data', WIN.userDataPath]);
    expect(a.configFile).toBe('.cursor/mcp.json');
  });

  it('quotes POSIX paths with single quotes', () => {
    const [claude, , cursor] = buildAgentSnippets(POSIX).agents;
    expect(claude.command).toBe(
      "claude mcp add insight-jeff-s --env ELECTRON_RUN_AS_NODE=1 -- '/opt/app/node_modules/electron/dist/electron' '/opt/app/src/mcp/server.js' --repo '/home/me/code/jeff'\\''s' --user-data '/home/me/.config/ombuto-codebase-insight'",
    );
    expect(cursor.command.startsWith("ELECTRON_RUN_AS_NODE=1 '/opt/app/node_modules/electron/dist/electron' ")).toBe(true);
  });

  it('toolAccess:snippets is null with no repo open, else the snippets for the open repo', () => {
    let repo = null;
    const h = createToolAccessHandlers({
      toolAccess: createToolAccessStore({ store: memoryStore() }),
      currentRepo: () => repo,
      paths: () => ({ platform: WIN.platform, electronPath: WIN.electronPath, serverPath: WIN.serverPath, userDataPath: WIN.userDataPath }),
    });
    expect(h.snippets()).toBeNull();
    repo = { path: WIN.repoPath, repoId: 'r1', name: 'Jeff Finance' };
    expect(h.snippets()).toEqual(buildAgentSnippets(WIN));
  });
});

describe('recent tool calls', () => {
  let dir;
  afterEach(() => dir && fs.rmSync(dir, { recursive: true, force: true }));
  const tmp = () => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-recent-calls-')));

  it('is empty when there is no log', () => {
    expect(readRecentCalls({ userDataPath: tmp() })).toEqual([]);
  });

  it('returns the last 50 entries newest first, without arguments, skipping bad lines', () => {
    expect(RECENT_CALLS_LIMIT).toBe(50);
    tmp();
    let t = Date.UTC(2026, 10, 22, 9, 0, 0);
    const log = createCallLog({ userDataPath: dir, now: () => new Date((t += 1000)) });
    for (let i = 0; i < 60; i++) log.append({ tool: `tool_${i}`, args: { secret: 'x' }, rows: i, truncated: i % 2 === 0, status: 'ok', durationMs: i * 2 });
    fs.appendFileSync(path.join(dir, CALL_LOG_FILE), 'not json\n\n');
    const calls = readRecentCalls({ userDataPath: dir });
    expect(calls).toHaveLength(50);
    expect(calls[0]).toEqual({ time: new Date(Date.UTC(2026, 10, 22, 9, 1, 0)).toISOString(), caller: 'mcp', tool: 'tool_59', rows: 59, truncated: false, status: 'ok', durationMs: 118 });
    expect(calls[49].tool).toBe('tool_10');
    expect(JSON.stringify(calls)).not.toContain('secret');
  });

  it('tops up from the rotated file', () => {
    tmp();
    fs.writeFileSync(path.join(dir, CALL_LOG_ROTATED_FILE), `${JSON.stringify({ time: 't1', caller: 'mcp', tool: 'old', rows: 1, truncated: false, status: 'ok', duration_ms: 3 })}\n`);
    fs.writeFileSync(path.join(dir, CALL_LOG_FILE), `${JSON.stringify({ time: 't2', caller: 'mcp', tool: 'new', rows: 2, truncated: true, status: 'error', duration_ms: 4 })}\n`);
    expect(readRecentCalls({ userDataPath: dir }).map((c) => c.tool)).toEqual(['new', 'old']);
  });

  it('toolAccess:recentCalls reads the userData log', () => {
    tmp();
    createCallLog({ userDataPath: dir }).append({ tool: 'list_hotspots', args: {}, rows: 5, truncated: false, status: 'ok', durationMs: 12 });
    const h = createToolAccessHandlers({ toolAccess: createToolAccessStore({ store: memoryStore() }), userDataPath: () => dir });
    const res = h.recentCalls();
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0]).toMatchObject({ tool: 'list_hotspots', rows: 5, status: 'ok', durationMs: 12, caller: 'mcp' });
  });
});

describe('channels, preload and main', () => {
  it('has the four toolAccess channels, documented in the header and bridged by the preload', () => {
    expect(IPC.TOOL_ACCESS_GET).toBe('toolAccess:get');
    expect(IPC.TOOL_ACCESS_SET).toBe('toolAccess:set');
    expect(IPC.TOOL_ACCESS_SNIPPETS).toBe('toolAccess:snippets');
    expect(IPC.TOOL_ACCESS_RECENT_CALLS).toBe('toolAccess:recentCalls');
    const channels = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = channels.slice(0, channels.indexOf('export const IPC'));
    for (const k of ['TOOL_ACCESS_GET', 'TOOL_ACCESS_SET', 'TOOL_ACCESS_SNIPPETS', 'TOOL_ACCESS_RECENT_CALLS']) expect(header).toMatch(new RegExp(`^//\\s+${k}\\b`, 'm'));
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toMatch(/toolAccess:\s*\{[\s\S]*get:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.TOOL_ACCESS_GET\)/);
    expect(preload).toMatch(/set:\s*\(patch\)\s*=>\s*ipcRenderer\.invoke\(IPC\.TOOL_ACCESS_SET, patch\)/);
    expect(preload).toMatch(/snippets:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.TOOL_ACCESS_SNIPPETS\)/);
    expect(preload).toMatch(/recentCalls:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.TOOL_ACCESS_RECENT_CALLS\)/);
  });

  it('main registers the four channels', () => {
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    for (const k of ['TOOL_ACCESS_GET', 'TOOL_ACCESS_SET', 'TOOL_ACCESS_SNIPPETS', 'TOOL_ACCESS_RECENT_CALLS']) expect(main).toMatch(new RegExp(`ipcMain\\.handle\\(IPC\\.${k}\\b`));
  });
});
