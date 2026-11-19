// LCLI-007 (epic 13 FR-085, UI note): the view-model behind the Local-LLM
// check in Settings → Outbound Guard — off by default, an off / warn /
// redact / block action, and the measured check latency after the first run.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LLM_GUARD_SETTINGS, normalizeLlmGuardSettings, llmGuardLatencyText, LLM_GUARD_FAIL_CLOSED_NOTE,
} from '../../../src/renderer/lib/llmGuardModel.js';

describe('llmGuardModel (LCLI-007)', () => {
  it('is off by default with no latency', () => {
    expect(DEFAULT_LLM_GUARD_SETTINGS.llmTierEnabled).toBe(false);
    const s = normalizeLlmGuardSettings(null);
    expect(s.llmTierEnabled).toBe(false);
    expect(['off', 'warn', 'redact', 'block']).toContain(s.llmTierAction);
    expect(s.llmTierLastLatencyMs).toBeNull();
  });

  it('keeps valid values from main and drops invalid ones', () => {
    expect(normalizeLlmGuardSettings({ llmTierEnabled: true, llmTierAction: 'block', llmTierLastLatencyMs: 812 }))
      .toMatchObject({ llmTierEnabled: true, llmTierAction: 'block', llmTierLastLatencyMs: 812 });
    expect(normalizeLlmGuardSettings({ llmTierEnabled: 'yes', llmTierAction: 'nuke', llmTierLastLatencyMs: -4 }))
      .toMatchObject({ llmTierEnabled: false, llmTierAction: DEFAULT_LLM_GUARD_SETTINGS.llmTierAction, llmTierLastLatencyMs: null });
  });

  it('formats the measured latency after the first run', () => {
    expect(llmGuardLatencyText(null)).toBe('');
    expect(llmGuardLatencyText(undefined)).toBe('');
    expect(llmGuardLatencyText(812)).toBe('Last check took 812 ms');
    expect(llmGuardLatencyText(812.6)).toBe('Last check took 813 ms');
    expect(llmGuardLatencyText(2450)).toBe('Last check took 2.5 s');
  });

  it('says requests are blocked when the local model is unavailable', () => {
    expect(LLM_GUARD_FAIL_CLOSED_NOTE).toMatch(/blocked/i);
    expect(LLM_GUARD_FAIL_CLOSED_NOTE).toMatch(/local model/i);
    expect(LLM_GUARD_FAIL_CLOSED_NOTE).toMatch(/unavailable/i);
  });
});
