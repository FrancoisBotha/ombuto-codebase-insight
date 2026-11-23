// @vitest-environment happy-dom
// TOOLS-005 (epic 36 §3.5 / §6, FR-201, NFR-070): Settings > MCP > AI
// tool access (on the General tab until TOOLS-009 moved it to MCP). The "Allow AI tools to query this app's data" switch (off by
// default), the four scope checkboxes (metrics fixed on), the read-only note,
// "Connect an external agent" (Claude Code / Codex / Cursor, the command and
// config snippet for the open repo from main, each with Copy) and "Recent
// tool calls" (the last 50 log entries, refreshed on open; empty state when
// none). The preload bridge is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SNIPPETS = {
  repoPath: '/code/jeff',
  repoName: 'jeff',
  serverName: 'insight-jeff',
  agents: [
    { id: 'claude-code', label: 'Claude Code', command: 'claude mcp add insight-jeff -- x', config: '{"mcpServers":{}}', configFile: '.mcp.json', commandLabel: 'Run in a terminal', configLabel: 'Or add to .mcp.json' },
    { id: 'codex', label: 'Codex', command: 'codex mcp add insight-jeff -- x', config: '[mcp_servers.insight-jeff]', configFile: '~/.codex/config.toml', commandLabel: 'Run in a terminal', configLabel: 'Or add to ~/.codex/config.toml' },
    { id: 'cursor', label: 'Cursor', command: 'ELECTRON_RUN_AS_NODE=1 x', config: '{"mcpServers":{"insight-jeff":{}}}', configFile: '.cursor/mcp.json', commandLabel: 'Server command', configLabel: 'Add to .cursor/mcp.json' },
  ],
};

const CALLS = [
  { time: '2026-11-22T09:01:00.000Z', caller: 'mcp', tool: 'list_chokepoints', rows: 14, truncated: false, status: 'ok', durationMs: 31 },
  { time: '2026-11-22T09:00:00.000Z', caller: 'mcp', tool: 'run_sql', rows: 0, truncated: false, status: 'error', durationMs: 5 },
];

function makeBridge({ enabled = false, scopes = { metrics: true, raw: true, source: true, ai: true }, snippets = SNIPPETS, calls = CALLS } = {}) {
  let state = { enabled, scopes: { ...scopes } };
  const b = {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: { onlineLookups: vi.fn(async () => true), secretScan: vi.fn(async () => true) },
    guard: { log: vi.fn(async () => ({ total: 0, offset: 0, limit: 50, hasMore: false, entries: [] })) },
    diagrams: { copy: vi.fn(async () => ({ ok: true })) },
    toolAccess: {
      get: vi.fn(async () => structuredClone(state)),
      set: vi.fn(async (patch) => {
        state = { enabled: patch.enabled ?? state.enabled, scopes: { ...state.scopes, ...(patch.scopes ?? {}) } };
        return { ok: true, ...structuredClone(state) };
      }),
      snippets: vi.fn(async () => snippets),
      recentCalls: vi.fn(async () => ({ entries: calls })),
      tools: vi.fn(async () => ({ tools: [] })),
    },
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;

async function mountSettings() {
  useInsightStore().go('settings', { stab: 'mcp' });
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const section = () => wrapper.find('[data-tool-access]');
const scope = (id) => wrapper.find(`[data-tool-scope="${id}"]`);

describe('Settings → AI tool access (TOOLS-005)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('is on the MCP tab with the switch off, four scopes (metrics fixed on) and the read-only note', async () => {
    makeBridge();
    await mountSettings();
    expect(wrapper.find('#settings-panel-mcp [data-tool-access]').exists()).toBe(true);
    expect(wrapper.find('#settings-panel-general [data-tool-access]').exists()).toBe(false);
    expect(section().text()).toContain('AI tool access');
    const sw = wrapper.find('[data-tool-access-enabled]');
    expect(sw.attributes('aria-label')).toBe("Allow AI tools to query this app's data");
    expect(section().text()).toContain("Allow AI tools to query this app's data");
    expect(sw.attributes('aria-checked')).toBe('false');
    for (const id of ['metrics', 'raw', 'source', 'ai']) expect(scope(id).exists(), id).toBe(true);
    expect(scope('metrics').element.checked).toBe(true);
    expect(scope('metrics').element.disabled).toBe(true);
    expect(scope('source').element.checked).toBe(true);
    expect(wrapper.find('[data-tool-access-note]').text()).toBe("Tools can only read. They can't change your analysis or your repo.");
  });

  it('saves the switch and a scope through toolAccess:set', async () => {
    const b = makeBridge({ scopes: { metrics: true, raw: true, source: false, ai: true } });
    await mountSettings();
    expect(scope('source').element.checked).toBe(false);
    await wrapper.find('[data-tool-access-enabled]').trigger('click');
    await flushPromises();
    expect(b.toolAccess.set).toHaveBeenCalledWith({ enabled: true });
    expect(wrapper.find('[data-tool-access-enabled]').attributes('aria-checked')).toBe('true');
    await scope('raw').setValue(false);
    await flushPromises();
    expect(b.toolAccess.set).toHaveBeenCalledWith({ scopes: { raw: false } });
    expect(scope('raw').element.checked).toBe(false);
  });

  it('shows the Claude Code command and config first; the picker switches agent; Copy copies each', async () => {
    const b = makeBridge();
    await mountSettings();
    expect(b.toolAccess.snippets).toHaveBeenCalled();
    const tabs = wrapper.findAll('[data-agent-tab]');
    expect(tabs.map((t) => t.text())).toEqual(['Claude Code', 'Codex', 'Cursor']);
    expect(wrapper.find('[data-agent-command]').text()).toBe(SNIPPETS.agents[0].command);
    expect(wrapper.find('[data-agent-config]').text()).toBe(SNIPPETS.agents[0].config);
    await wrapper.find('[data-agent-tab="codex"]').trigger('click');
    expect(wrapper.find('[data-agent-command]').text()).toBe(SNIPPETS.agents[1].command);
    expect(wrapper.find('[data-agent-config]').text()).toBe(SNIPPETS.agents[1].config);
    expect(section().text()).toContain('~/.codex/config.toml');
    await wrapper.find('[data-copy="command"]').trigger('click');
    await flushPromises();
    expect(b.diagrams.copy).toHaveBeenLastCalledWith(SNIPPETS.agents[1].command);
    await wrapper.find('[data-copy="config"]').trigger('click');
    await flushPromises();
    expect(b.diagrams.copy).toHaveBeenLastCalledWith(SNIPPETS.agents[1].config);
  });

  it('asks for a repository when none is open', async () => {
    makeBridge({ snippets: null });
    await mountSettings();
    expect(wrapper.find('[data-agent-no-repo]').exists()).toBe(true);
    expect(wrapper.find('[data-agent-command]').exists()).toBe(false);
  });

  it('lists recent tool calls with time, caller, tool, rows, duration and status, loaded on open', async () => {
    const b = makeBridge();
    await mountSettings();
    expect(b.toolAccess.recentCalls).toHaveBeenCalledTimes(1);
    const heads = wrapper.findAll('[data-tool-calls] th').map((t) => t.text());
    expect(heads).toEqual(['Time', 'Caller', 'Tool', 'Rows', 'Duration', 'Status']);
    const rows = wrapper.findAll('[data-tool-call-row]');
    expect(rows).toHaveLength(2);
    const cells = rows[0].findAll('td').map((c) => c.text());
    expect(cells[1]).toBe('mcp');
    expect(cells[2]).toBe('list_chokepoints');
    expect(cells[3]).toBe('14');
    expect(cells[4]).toBe('31 ms');
    expect(cells[5]).toBe('ok');
    expect(cells[0]).toMatch(/^2026-11-22 \d\d:\d\d:\d\d$/);
    expect(rows[1].findAll('td')[5].text()).toBe('error');
    expect(wrapper.find('[data-tool-calls-empty]').exists()).toBe(false);
    // Refresh reloads.
    await wrapper.find('[data-tool-calls-refresh]').trigger('click');
    await flushPromises();
    expect(b.toolAccess.recentCalls).toHaveBeenCalledTimes(2);
  });

  it('shows an empty state when there are no calls', async () => {
    makeBridge({ calls: [] });
    await mountSettings();
    expect(wrapper.find('[data-tool-calls-empty]').exists()).toBe(true);
    expect(wrapper.findAll('[data-tool-call-row]')).toHaveLength(0);
  });

  it('renders with the switch off and no calls when the bridge has no toolAccess', async () => {
    const b = makeBridge();
    delete b.toolAccess;
    await mountSettings();
    expect(wrapper.find('[data-tool-access-enabled]').attributes('aria-checked')).toBe('false');
    expect(scope('metrics').element.checked).toBe(true);
    expect(wrapper.find('[data-tool-calls-empty]').exists()).toBe(true);
  });
});
