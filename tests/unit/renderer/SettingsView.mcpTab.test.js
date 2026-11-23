// @vitest-environment happy-dom
// TOOLS-009 (epic 36 §3.5 / §6, FR-201): Settings > MCP. The third Settings
// tab holds the setup instructions, the AI tool access section (moved from
// General) and the Available tools table from main, with rows marked when
// their scope is off. Also the pure view-model behind the table.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { availableToolRows, toolArgRows } from '../../../src/renderer/lib/toolAccessModel.js';

const TOOLS = [
  {
    name: 'list_hotspots', description: 'Files ranked by a hotspot metric.', scope: 'metrics', rowCap: 200,
    inputSchema: {
      type: 'object',
      properties: {
        metric: { type: 'string', enum: ['churn_x_complexity', 'churn'], description: 'Ranking metric' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Rows to return' },
      },
      required: [],
    },
  },
  {
    name: 'read_file', description: 'A line range of a file.', scope: 'source', rowCap: 400,
    inputSchema: { type: 'object', properties: { path: { type: 'string', maxLength: 1000, description: 'Repo-relative path' } }, required: ['path'] },
  },
  { name: 'describe_schema', description: 'Tables and columns.', scope: 'metrics', rowCap: 500, inputSchema: { type: 'object', properties: {} } },
];

function makeBridge({ enabled = false, scopes = { metrics: true, raw: true, source: true, ai: true }, tools = TOOLS } = {}) {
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
      snippets: vi.fn(async () => null),
      recentCalls: vi.fn(async () => ({ entries: [] })),
      tools: vi.fn(async () => ({ tools: structuredClone(tools) })),
    },
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;

async function mountSettings(stab) {
  useInsightStore().go('settings', stab ? { stab } : undefined);
  wrapper = mount(SettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const toolRow = (name) => wrapper.find(`[data-available-tool][data-tool-name="${name}"]`);

describe('Settings → MCP tab (TOOLS-009)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('adds MCP as the third tab; General no longer has the AI tool access section', async () => {
    makeBridge();
    await mountSettings();
    expect(wrapper.findAll('[role=tab]').map((t) => t.text()).slice(0, 3)).toEqual(['General', 'Prompts', 'MCP']);
    expect(wrapper.find('#settings-panel-general').exists()).toBe(true);
    expect(wrapper.find('[data-tool-access]').exists()).toBe(false);
    await wrapper.find('#settings-tab-mcp').trigger('click');
    await flushPromises();
    expect(useInsightStore().state.stab).toBe('mcp');
    expect(wrapper.find('#settings-tab-mcp').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('#settings-panel-mcp [data-tool-access]').exists()).toBe(true);
  });

  it('shows the numbered setup steps and what to know about the server', async () => {
    makeBridge();
    await mountSettings('mcp');
    const steps = wrapper.findAll('[data-mcp-step]').map((s) => s.text());
    expect(steps).toHaveLength(5);
    expect(steps[0]).toContain('Analyse the repository');
    expect(steps[1]).toContain('Turn on tool access');
    expect(steps[2]).toMatch(/Claude Code, Codex or Cursor/);
    expect(steps[3]).toContain('Restart the agent');
    expect(steps[4]).toContain('list the Insight tools');
    const facts = wrapper.find('[data-mcp-instructions]').text();
    expect(facts).toContain('One server serves one repository');
    expect(facts).toContain('does not need to be running');
    expect(facts).toContain("Tools can only read.");
    expect(facts).toContain('refuses every call');
  });

  it('lists every tool from main with scope, arguments and max rows', async () => {
    const b = makeBridge({ enabled: true });
    await mountSettings('mcp');
    expect(b.toolAccess.tools).toHaveBeenCalledOnce();
    expect(wrapper.findAll('[data-available-tool]')).toHaveLength(3);
    const hot = toolRow('list_hotspots');
    expect(hot.text()).toContain('Files ranked by a hotspot metric.');
    expect(hot.text()).toContain('metrics');
    expect(hot.text()).toContain('churn_x_complexity, churn');
    expect(hot.text()).toContain('1 to 200');
    expect(hot.text()).toContain('200');
    const read = toolRow('read_file');
    expect(read.find('[data-tool-arg-required]').exists()).toBe(true);
    expect(read.text()).toContain('up to 1000 characters');
    expect(toolRow('describe_schema').text()).toContain('None');
    expect(wrapper.find('[data-available-tools-off]').exists()).toBe(false);
  });

  it('says the server offers none of them while tool access is off', async () => {
    makeBridge({ enabled: false });
    await mountSettings('mcp');
    expect(wrapper.find('[data-available-tools-off]').text()).toContain('offers none of these');
  });

  it('marks tools whose scope is off, and follows the scope checkbox', async () => {
    makeBridge({ enabled: true });
    await mountSettings('mcp');
    expect(toolRow('read_file').attributes('data-tool-off')).toBeUndefined();
    const box = wrapper.find('[data-tool-scope="source"]');
    box.element.checked = false;
    await box.trigger('change');
    await flushPromises();
    expect(toolRow('read_file').attributes('data-tool-off')).toBe('true');
    expect(toolRow('read_file').find('[data-tool-scope-off]').text()).toBe('scope off');
    expect(toolRow('list_hotspots').attributes('data-tool-off')).toBeUndefined();
    expect(wrapper.find('[data-available-tools-scope-note]').text()).toContain('1 tool is hidden');
  });

  it('shows an empty state when main has no tool list', async () => {
    makeBridge({ tools: [] });
    await mountSettings('mcp');
    expect(wrapper.find('[data-available-tools-empty]').exists()).toBe(true);
  });
});

describe('Available tools view-model (TOOLS-009)', () => {
  it('turns an input schema into argument rows, required first', () => {
    expect(toolArgRows(TOOLS[0].inputSchema)).toEqual([
      { name: 'metric', type: 'string', required: false, allowed: 'churn_x_complexity, churn', description: 'Ranking metric' },
      { name: 'limit', type: 'integer', required: false, allowed: '1 to 200', description: 'Rows to return' },
    ]);
    const rows = toolArgRows({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'array', items: { type: 'string' } }, c: { type: 'integer', minimum: 0 } }, required: ['c'] });
    expect(rows.map((r) => [r.name, r.type, r.required, r.allowed])).toEqual([
      ['c', 'integer', true, 'at least 0'],
      ['a', 'string', false, ''],
      ['b', 'string[]', false, ''],
    ]);
    expect(toolArgRows(undefined)).toEqual([]);
  });

  it('marks rows off by scope, never metrics, and keeps registry order', () => {
    const rows = availableToolRows(TOOLS, { metrics: false, source: false });
    expect(rows.map((r) => [r.name, r.off])).toEqual([['list_hotspots', false], ['read_file', true], ['describe_schema', false]]);
    expect(rows[1].scopeLabel).toBe('Source code');
    expect(rows[0].maxRows).toBe('200');
    expect(availableToolRows(null)).toEqual([]);
  });
});
