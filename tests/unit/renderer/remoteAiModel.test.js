// GUARD-006 (epic 11 FR-068, FR-069, FR-072): view-model helpers for the
// Settings → OpenRouter / Direct API panes and the Outbound Guard section.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_GUARD_SETTINGS, GUARD_ACTIONS, normalizeGuardSettings, addListItem, removeListItem,
  formatModelPrice, formatContextLength, filterOpenRouterModels, tabForActiveProvider, activeProviderForTab,
} from '../../../src/renderer/lib/remoteAiModel.js';

const MODELS = [
  { id: 'b/zeta', name: 'Zeta', contextLength: 8000, pricing: { promptPerMillion: 1, completionPerMillion: 2 } },
  { id: 'a/alpha:free', name: 'Alpha', contextLength: 128000, pricing: { promptPerMillion: 0, completionPerMillion: 0 } },
  { id: 'c/mid', name: 'Mid', contextLength: null, pricing: { promptPerMillion: null, completionPerMillion: null } },
];

describe('remoteAiModel', () => {
  it('guard defaults are redact / warn / block with the four actions', () => {
    expect(DEFAULT_GUARD_SETTINGS.actions).toEqual({ secrets: 'redact', pii: 'warn', denyList: 'block' });
    expect(GUARD_ACTIONS).toEqual(['off', 'warn', 'redact', 'block']);
  });

  it('normalizeGuardSettings falls back to the defaults for missing or bad fields', () => {
    expect(normalizeGuardSettings(null)).toEqual(DEFAULT_GUARD_SETTINGS);
    expect(normalizeGuardSettings({ actions: { pii: 'block', secrets: 'nope' }, denyTerms: ['x', 3], keepFullSentText: true })).toEqual({
      actions: { secrets: 'redact', pii: 'block', denyList: 'block' }, denyTerms: ['x'], denyPaths: [], keepFullSentText: true,
    });
  });

  it('addListItem trims, skips blanks and duplicates; removeListItem removes', () => {
    expect(addListItem(['a'], '  b ')).toEqual(['a', 'b']);
    expect(addListItem(['a'], '   ')).toBeNull();
    expect(addListItem(['a'], 'a')).toBeNull();
    expect(removeListItem(['a', 'b'], 'a')).toEqual(['b']);
  });

  it('formats prices per million tokens and context lengths', () => {
    expect(formatModelPrice(MODELS[0])).toBe('$1.00 / $2.00');
    expect(formatModelPrice(MODELS[1])).toBe('Free');
    expect(formatModelPrice(MODELS[2])).toBe('—');
    expect(formatContextLength(128000)).toBe('128K');
    expect(formatContextLength(1048576)).toBe('1M');
    expect(formatContextLength(null)).toBe('');
  });

  it('filters by search and free, and sorts by name, price or context', () => {
    expect(filterOpenRouterModels(MODELS, { query: 'ALP' }).map((m) => m.id)).toEqual(['a/alpha:free']);
    expect(filterOpenRouterModels(MODELS, { filter: 'free' }).map((m) => m.id)).toEqual(['a/alpha:free']);
    expect(filterOpenRouterModels(MODELS, { sort: 'name' }).map((m) => m.id)).toEqual(['a/alpha:free', 'c/mid', 'b/zeta']);
    expect(filterOpenRouterModels(MODELS, { sort: 'price' }).map((m) => m.id)).toEqual(['a/alpha:free', 'b/zeta', 'c/mid']);
    expect(filterOpenRouterModels(MODELS, { sort: 'context' }).map((m) => m.id)).toEqual(['a/alpha:free', 'b/zeta', 'c/mid']);
  });

  it('maps main’s active provider to a Settings tab and back', () => {
    expect(tabForActiveProvider('openrouter')).toBe('openrouter');
    expect(tabForActiveProvider('direct')).toBe('cloud');
    expect(tabForActiveProvider('ollama')).toBe('local');
    expect(tabForActiveProvider('embedded')).toBe('local');
    expect(activeProviderForTab('openrouter')).toBe('openrouter');
    expect(activeProviderForTab('cloud')).toBe('direct');
    expect(activeProviderForTab('cli')).toBeNull();
  });
});
