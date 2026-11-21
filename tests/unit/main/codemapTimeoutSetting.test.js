// CMAP-002 (epic 26 FR-163): the code map run has its own timeout in the
// provider settings, 5 to 60 minutes, default 30.
import { describe, it, expect } from 'vitest';
import {
  createProviderSettingsStore,
  DEFAULT_CODEMAP_TIMEOUT_MS,
  MIN_CODEMAP_TIMEOUT_MS,
  MAX_CODEMAP_TIMEOUT_MS,
} from '../../../src/main/settings/providerSettingsStore.js';

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { get: (k, d) => (data.has(k) ? data.get(k) : d), set: (k, v) => data.set(k, v), data };
}

describe('codemapTimeoutMs (AC4)', () => {
  it('defaults to 30 minutes within 5 to 60 minutes', () => {
    expect(DEFAULT_CODEMAP_TIMEOUT_MS).toBe(30 * 60_000);
    expect(MIN_CODEMAP_TIMEOUT_MS).toBe(5 * 60_000);
    expect(MAX_CODEMAP_TIMEOUT_MS).toBe(60 * 60_000);
    expect(createProviderSettingsStore({ store: memoryStore() }).getCodemapTimeoutMs()).toBe(30 * 60_000);
  });

  it('stores a value in range and refuses anything else, keeping the stored value', () => {
    const store = memoryStore();
    const s = createProviderSettingsStore({ store });
    expect(s.setCodemapTimeoutMs(10 * 60_000)).toBe(10 * 60_000);
    expect(store.data.get('codemapTimeoutMs')).toBe(10 * 60_000);
    for (const bad of [4 * 60_000, 61 * 60_000, 1.5, '600000', null]) expect(() => s.setCodemapTimeoutMs(bad), String(bad)).toThrow(TypeError);
    expect(s.getCodemapTimeoutMs()).toBe(10 * 60_000);
  });

  it('falls back to the default for a corrupt stored value, and is separate from the CLI timeout', () => {
    const s = createProviderSettingsStore({ store: memoryStore({ codemapTimeoutMs: 'x', cliTimeoutMs: 60_000 }) });
    expect(s.getCodemapTimeoutMs()).toBe(DEFAULT_CODEMAP_TIMEOUT_MS);
    expect(s.getCliTimeoutMs()).toBe(60_000);
  });
});
