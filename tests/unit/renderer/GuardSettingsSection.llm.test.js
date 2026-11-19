// @vitest-environment happy-dom
// LCLI-007 (epic 13 FR-085, FR-086): Settings → Outbound Guard gains the
// Local-LLM check — a toggle (off by default), its off / warn / redact /
// block action, a note that requests are blocked if the local model is
// unavailable, and the measured check latency after the first run.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import GuardSettingsSection from '../../../src/renderer/components/settings/GuardSettingsSection.vue';

let wrapper;

function makeBridge(llm = {}, latencyMs = null) {
  const state = {
    guard: { actions: { secrets: 'redact', pii: 'warn', denyList: 'block' }, denyTerms: [], denyPaths: [], keepFullSentText: false },
    llm: { llmTierEnabled: false, llmTierAction: 'warn', llmTierProvider: null, llmTierModel: null, llmTierLastLatencyMs: null, ...llm },
  };
  const b = {
    state,
    guard: {
      settings: vi.fn(async () => structuredClone(state.guard)),
      setSettings: vi.fn(async () => ({ ok: true, settings: structuredClone(state.guard) })),
      llmSettings: vi.fn(async () => structuredClone(state.llm)),
      setLlmSettings: vi.fn(async (patch) => {
        state.llm = { ...state.llm, ...patch };
        return { ok: true, settings: structuredClone(state.llm) };
      }),
      llmLatency: vi.fn(async () => ({ latencyMs })),
    },
  };
  window.insight = b;
  return b;
}

async function mountSection() {
  wrapper = mount(GuardSettingsSection, { global: { plugins: [createPinia()] } });
  await flushPromises();
  return wrapper;
}

const llm = () => wrapper.find('[data-llm-guard]');
const toggle = () => wrapper.find('[data-llm-guard-toggle]');

describe('GuardSettingsSection: Local-LLM check (LCLI-007)', () => {
  beforeEach(() => setActivePinia(createPinia()));
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows a "Local-LLM check" toggle, off by default, with the fail-closed note', async () => {
    makeBridge();
    await mountSection();
    expect(llm().exists()).toBe(true);
    expect(llm().text()).toContain('Local-LLM check');
    expect(toggle().attributes('role')).toBe('switch');
    expect(toggle().attributes('aria-checked')).toBe('false');
    expect(wrapper.find('[data-llm-guard-note]').text()).toMatch(/blocked if the local model is unavailable/i);
  });

  it('is off by default even when main has not answered', async () => {
    window.insight = {};
    await mountSection();
    expect(toggle().attributes('aria-checked')).toBe('false');
  });

  it('turns the check on through the data seam', async () => {
    const b = makeBridge();
    await mountSection();
    await toggle().trigger('click');
    await flushPromises();
    expect(b.guard.setLlmSettings).toHaveBeenCalledWith({ llmTierEnabled: true });
    expect(toggle().attributes('aria-checked')).toBe('true');
  });

  it('offers off / warn / redact / block and saves the chosen action', async () => {
    const b = makeBridge({ llmTierEnabled: true, llmTierAction: 'warn' });
    await mountSection();
    const group = wrapper.find('[data-llm-guard-action]');
    expect(group.findAll('button').map((x) => x.attributes('data-action'))).toEqual(['off', 'warn', 'redact', 'block']);
    expect(group.find('[data-action="warn"]').attributes('aria-pressed')).toBe('true');
    await group.find('[data-action="block"]').trigger('click');
    await flushPromises();
    expect(b.guard.setLlmSettings).toHaveBeenCalledWith({ llmTierAction: 'block' });
    expect(wrapper.find('[data-llm-guard-action] [data-action="block"]').attributes('aria-pressed')).toBe('true');
  });

  it('shows no latency before the first run', async () => {
    makeBridge();
    await mountSection();
    expect(wrapper.find('[data-llm-guard-latency]').exists()).toBe(false);
  });

  it('shows the measured check latency after the first run', async () => {
    makeBridge({ llmTierEnabled: true, llmTierLastLatencyMs: 640 }, 812);
    await mountSection();
    expect(wrapper.find('[data-llm-guard-latency]').text()).toBe('Last check took 812 ms');
  });

  it('falls back to the latency in the settings when the latency read has none', async () => {
    makeBridge({ llmTierEnabled: true, llmTierLastLatencyMs: 1500 }, null);
    await mountSection();
    expect(wrapper.find('[data-llm-guard-latency]').text()).toBe('Last check took 1.5 s');
  });

  it('shows a save failure', async () => {
    const b = makeBridge();
    b.guard.setLlmSettings.mockResolvedValueOnce({ ok: false, code: 'bad_request', message: 'Nope.' });
    await mountSection();
    await toggle().trigger('click');
    await flushPromises();
    expect(wrapper.find('[data-llm-guard-error]').text()).toBe('Nope.');
    expect(toggle().attributes('aria-checked')).toBe('false');
  });
});
