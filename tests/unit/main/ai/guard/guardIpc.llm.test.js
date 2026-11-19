// LCLI-005: the IPC handlers for the local-LLM guard tier settings (epic 13
// FR-085, FR-086): on/off, the action, the optional local provider and model
// override, and the last measured check latency. Validated first; nothing is
// saved unless the whole patch is valid; failures are structured.
import { describe, it, expect } from 'vitest';
import { createGuardHandlers } from '../../../../../src/main/ai/guard/guardIpc.js';
import { createGuardSettingsStore } from '../../../../../src/main/settings/guardSettingsStore.js';
import { memoryStore } from './guardedSendHarness.js';

function setup() {
  const store = memoryStore();
  const guardSettings = createGuardSettingsStore({ store });
  const handlers = createGuardHandlers({ guardSettings, readDb: () => null });
  return { handlers, guardSettings, store };
}

describe('LLM guard tier settings IPC (LCLI-005)', () => {
  it('returns the tier settings with their defaults (off)', () => {
    const { handlers } = setup();
    expect(handlers.getLlmGuardSettings()).toEqual({
      llmTierEnabled: false,
      llmTierAction: 'warn',
      llmTierProvider: null,
      llmTierModel: null,
      llmTierLastLatencyMs: null,
    });
  });

  it('saves a valid patch and returns the new settings', () => {
    const { handlers, guardSettings } = setup();
    const r = handlers.setLlmGuardSettings({ llmTierEnabled: true, llmTierAction: 'block', llmTierProvider: 'ollama', llmTierModel: ' qwen2.5:3b ' });
    expect(r).toEqual({
      ok: true,
      settings: { llmTierEnabled: true, llmTierAction: 'block', llmTierProvider: 'ollama', llmTierModel: 'qwen2.5:3b', llmTierLastLatencyMs: null },
    });
    expect(guardSettings.getLlmTierSettings().llmTierEnabled).toBe(true);
    expect(handlers.setLlmGuardSettings({ llmTierProvider: null, llmTierModel: '' }).settings).toMatchObject({ llmTierProvider: null, llmTierModel: null });
  });

  it('refuses bad input with a structured error and saves nothing', () => {
    const { handlers, store } = setup();
    handlers.setLlmGuardSettings({ llmTierEnabled: true });
    const before = JSON.stringify(store.data);
    for (const bad of [
      null,
      'on',
      [],
      { llmTierEnabled: 'yes' },
      { llmTierAction: 'shout' },
      { llmTierProvider: 'openrouter' },
      { llmTierModel: 42 },
      { llmTierModel: 'x'.repeat(201) },
      { llmTierEnabled: false, llmTierAction: 'nope' },
      { llmTierLastLatencyMs: 5 },
      { surprise: true },
    ]) {
      const r = handlers.setLlmGuardSettings(bad);
      expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, code: 'bad_request' });
      expect(typeof r.message).toBe('string');
    }
    expect(JSON.stringify(store.data)).toBe(before);
  });

  it('returns the last measured guard latency, null before the first check', () => {
    const { handlers, guardSettings } = setup();
    expect(handlers.getLlmGuardLatency()).toEqual({ latencyMs: null });
    guardSettings.setLlmTierLastLatencyMs(812.4);
    expect(handlers.getLlmGuardLatency()).toEqual({ latencyMs: 812 });
  });
});
