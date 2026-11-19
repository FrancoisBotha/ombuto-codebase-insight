// @vitest-environment happy-dom
// LCLI-006 (epic 13 FR-082..FR-084): the Local CLI tab of Settings → LLM
// Provider renders the real LocalCliPane (no Prototype banner remains under
// LLM Provider), "Use This Provider" activates the selected CLI through the
// existing provider flow, and the "Sent per request" / "To:" panel follows the
// CLI and its bypass state.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { privacyPanels } from '../../../src/renderer/lib/privacyModel.js';

const CLIS = [
  { id: 'cli:claude', cliId: 'claude', displayName: 'Claude Code', installed: true, path: '/usr/local/bin/claude', version: '2.0.14', signedIn: true, installCommand: 'npm i -g @anthropic-ai/claude-code' },
  { id: 'cli:codex', cliId: 'codex', displayName: 'Codex', installed: true, path: '/opt/homebrew/bin/codex', version: '0.46.0', signedIn: 'unknown', installCommand: 'npm i -g @openai/codex' },
  { id: 'cli:gemini', cliId: 'gemini', displayName: 'Gemini CLI', installed: false, path: null, version: null, signedIn: 'unknown', installCommand: 'npm i -g @google/gemini-cli' },
];
const EMBEDDED = { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'qwen' };
const cliMode = (name, bypass = false) => ({ mode: 'local_cli', label: `Local CLI · ${name}`, remote: true, provider: 'cli:codex', model: name, bypass });

function makeBridge() {
  let listeners = [];
  const state = { activeProvider: 'embedded', mode: EMBEDDED, bypass: false, selected: 'cli:claude' };
  const templates = Object.fromEntries(CLIS.map((c) => [c.id, { args: ['-p'], defaultArgs: ['-p'], isDefault: true, bypassArgs: ['-p'], defaultBypassArgs: ['-p'], bypassIsDefault: true }]));
  const cliView = () => ({ selected: state.selected, active: state.activeProvider.startsWith('cli:'), activeProvider: state.activeProvider, bypass: state.bypass, timeoutMs: 1, templates });
  const emit = (m) => { state.mode = m; listeners.forEach((l) => l(m)); };
  const providerView = () => ({ activeProvider: state.activeProvider, badge: state.mode.label, ollama: { endpoint: 'http://127.0.0.1:11434', model: '' }, cpuOnly: false });
  const b = {
    state,
    emit,
    models: {
      list: vi.fn(async () => ({ modelsDir: '/m', totalMemBytes: 1, activeModelId: 'a', models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => providerView()),
      setSettings: vi.fn(async (patch) => {
        if (patch.activeProvider) {
          state.activeProvider = patch.activeProvider;
          const name = CLIS.find((c) => c.id === patch.activeProvider)?.displayName;
          if (name) emit({ ...cliMode(name, state.bypass), provider: patch.activeProvider });
        }
        return { ok: true, settings: providerView() };
      }),
      runtimeStatus: vi.fn(async () => ({ backend: null })),
      privacyMode: vi.fn(async () => state.mode),
      onPrivacyMode: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    cli: {
      detect: vi.fn(async () => ({ ok: true, clis: structuredClone(CLIS), detectedAt: 1 })),
      settings: vi.fn(async () => cliView()),
      select: vi.fn(async (id) => { state.selected = id; return { ok: true, settings: cliView() }; }),
      setTemplate: vi.fn(async () => ({ ok: true, settings: cliView() })),
      resetTemplate: vi.fn(async () => ({ ok: true, settings: cliView() })),
      bypass: vi.fn(async () => ({ bypass: state.bypass })),
      setBypass: vi.fn(async (enabled) => {
        state.bypass = enabled;
        if (state.mode.mode === 'local_cli') emit({ ...state.mode, bypass: enabled });
        return { ok: true, bypass: enabled };
      }),
      test: vi.fn(async () => ({ ok: true, provider: 'cli:claude', model: 'Claude Code', text: 'OK', durationMs: 900 })),
    },
    settings: {},
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;
async function mountCliTab() {
  const store = useInsightStore();
  store.go('settings');
  store.setState({ ptab: 'cli' });
  wrapper = mount(SettingsView, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}
const sent = () => wrapper.find('[data-sent-panel]');

describe('Settings → Local CLI (LCLI-006)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('renders the real LocalCliPane and no Prototype banner remains under LLM Provider', async () => {
    makeBridge();
    const w = await mountCliTab();
    expect(w.find('[data-local-cli-pane]').exists()).toBe(true);
    expect(w.find('[data-cli-row="cli:claude"]').exists()).toBe(true);
    const html = w.html();
    const banners = [...html.matchAll(/om-prototype-banner/g)].map((m) => m.index);
    // Only the Analysis section's banner remains, below LLM Provider.
    expect(banners).toHaveLength(1);
    expect(banners[0]).toBeGreaterThan(html.indexOf('>Analysis<'));
    // No sample CLI data from the old mock.
    expect(html).not.toContain('~/.local/bin/claude');
  });

  it('"Use This Provider" activates the selected CLI and the panel shows the CLI destination', async () => {
    const b = makeBridge();
    const w = await mountCliTab();
    await w.find('[data-cli-row="cli:codex"]').trigger('click');
    await flushPromises();
    await w.find('[data-use-provider]').trigger('click');
    await flushPromises();
    expect(b.providers.setSettings).toHaveBeenCalledWith({ activeProvider: 'cli:codex' });
    expect(useInsightStore().state.llm).toBe('cli');
    expect(w.text()).toContain('Active: Local CLI · Codex');
    expect(sent().attributes('data-privacy-mode')).toBe('local_cli');
    expect(sent().text()).toMatch(/To: Codex's own provider, under your existing CLI login/);
    expect(sent().text()).toMatch(/after the outbound guard/i);
    expect(sent().attributes('data-bypass')).toBe('false');
  });

  it('does not offer "Use This Provider" for a missing CLI', async () => {
    const b = makeBridge();
    b.state.selected = 'cli:gemini';
    const w = await mountCliTab();
    const use = w.find('[data-use-provider]');
    expect(use.attributes('disabled')).toBeDefined();
    await use.trigger('click');
    await flushPromises();
    expect(b.providers.setSettings).not.toHaveBeenCalled();
  });

  it('the panel reflects the bypass state of the active CLI', async () => {
    const b = makeBridge();
    const w = await mountCliTab();
    await w.find('[data-use-provider]').trigger('click');
    await flushPromises();
    expect(sent().text()).not.toMatch(/bypass/i);
    await w.find('[data-cli-bypass-toggle]').trigger('click');
    await flushPromises();
    expect(b.cli.setBypass).toHaveBeenCalledWith(true);
    expect(sent().attributes('data-bypass')).toBe('true');
    expect(sent().text()).toMatch(/guardrails (are )?bypassed/i);
    expect(sent().text()).toMatch(/read-only tools/i);
    expect(sent().text()).not.toMatch(/after the outbound guard/i);
  });
});

describe('privacyPanels for a local CLI (LCLI-006)', () => {
  it('guarded: the CLI’s own provider, after the outbound guard', () => {
    const p = privacyPanels(cliMode('Claude Code'));
    expect(p.dest).toBe("Claude Code's own provider, under your existing CLI login");
    expect(p.sent.join('\n')).toMatch(/after the outbound guard/);
  });

  it('bypassed: read-only repo access, guard bypassed, every request logged', () => {
    const p = privacyPanels(cliMode('Claude Code', true));
    expect(p.dest).toMatch(/Claude Code's own provider/);
    expect(p.dest).toMatch(/guardrails bypassed/i);
    const text = p.sent.join('\n');
    expect(text).toMatch(/read-only tools/);
    expect(text).toMatch(/logged/);
    expect(text).not.toMatch(/after the outbound guard/);
    expect(p.never.join('\n')).not.toMatch(/full repository/);
  });

  it('the bypass option overrides the mode', () => {
    expect(privacyPanels(cliMode('Codex'), { bypass: true }).dest).toMatch(/bypassed/);
    expect(privacyPanels(cliMode('Codex', true), { bypass: false }).dest).not.toMatch(/bypassed/);
    // Ignored for other modes.
    expect(privacyPanels({ mode: 'openrouter' }, { bypass: true }).dest).toMatch(/openrouter\.ai/);
  });
});
