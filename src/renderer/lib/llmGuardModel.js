// View-model for the Local-LLM check in Settings → Outbound Guard (epic 13
// FR-085, FR-086, LCLI-007). Pure functions over main's LLM guard tier
// settings (fetchLlmGuardSettings: { llmTierEnabled, llmTierAction,
// llmTierProvider, llmTierModel, llmTierLastLatencyMs }) and the last
// measured check latency (fetchLlmGuardLatency: { latencyMs }).

const ACTIONS = Object.freeze(['off', 'warn', 'redact', 'block']);

/** Mirrors main's defaults (src/main/settings/guardSettingsStore.js): off, action warn. */
export const DEFAULT_LLM_GUARD_SETTINGS = Object.freeze({
  llmTierEnabled: false,
  llmTierAction: 'warn',
  llmTierProvider: null,
  llmTierModel: null,
  llmTierLastLatencyMs: null,
});

/** The note under the toggle: the check fails closed (FR-086). */
export const LLM_GUARD_FAIL_CLOSED_NOTE =
  'Requests are blocked if the local model is unavailable (not downloaded, fails to load, or Ollama is unreachable). Nothing is sent until the check can run.';

const latencyOf = (v) => (Number.isFinite(v) && v >= 0 ? v : null);

/** Main's LLM guard settings with anything missing or invalid replaced by the defaults. */
export function normalizeLlmGuardSettings(s) {
  const d = DEFAULT_LLM_GUARD_SETTINGS;
  return {
    llmTierEnabled: s?.llmTierEnabled === true,
    llmTierAction: ACTIONS.includes(s?.llmTierAction) ? s.llmTierAction : d.llmTierAction,
    llmTierProvider: typeof s?.llmTierProvider === 'string' && s.llmTierProvider ? s.llmTierProvider : null,
    llmTierModel: typeof s?.llmTierModel === 'string' && s.llmTierModel ? s.llmTierModel : null,
    llmTierLastLatencyMs: latencyOf(s?.llmTierLastLatencyMs),
  };
}

/** "Last check took 812 ms" / "Last check took 2.5 s"; '' before the first run. */
export function llmGuardLatencyText(ms) {
  const v = latencyOf(ms);
  if (v === null) return '';
  return v < 1000 ? `Last check took ${Math.round(v)} ms` : `Last check took ${(v / 1000).toFixed(1)} s`;
}
