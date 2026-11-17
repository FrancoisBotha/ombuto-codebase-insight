// App settings persisted in main with electron-store (FR-014): the Complexity
// thresholds preset (10/20 or 15/30) survives an app restart.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSettingsStore,
  openSettingsStore,
  THRESHOLD_PRESETS,
  DEFAULT_THRESHOLD_PRESET,
} from '../../../src/main/settings/settingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('settingsStore', () => {
  it('offers the two threshold presets, defaulting to 10/20', () => {
    expect(THRESHOLD_PRESETS).toEqual(['10/20', '15/30']);
    expect(DEFAULT_THRESHOLD_PRESET).toBe('10/20');
    const settings = createSettingsStore({ store: memoryStore() });
    expect(settings.getComplexityThresholds()).toBe('10/20');
  });

  it('stores and returns a valid preset', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    expect(settings.setComplexityThresholds('15/30')).toBe('15/30');
    expect(settings.getComplexityThresholds()).toBe('15/30');
    expect(Object.values(backing.data)).toContain('15/30');
  });

  it('rejects anything other than a known preset and keeps the stored value', () => {
    const settings = createSettingsStore({ store: memoryStore() });
    settings.setComplexityThresholds('15/30');
    for (const bad of ['12/24', '', null, 15, { warn: 1 }]) {
      expect(() => settings.setComplexityThresholds(bad)).toThrow(TypeError);
    }
    expect(settings.getComplexityThresholds()).toBe('15/30');
  });

  it('falls back to the default when the stored value is corrupt', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    for (const k of Object.keys(backing.data)) delete backing.data[k];
    backing.set('complexityThresholds', 'garbage');
    expect(settings.getComplexityThresholds()).toBe('10/20');
  });

  it('requires a get/set store', () => {
    expect(() => createSettingsStore({})).toThrow(TypeError);
  });

  it('openSettingsStore persists through electron-store across a reopen (app restart)', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getComplexityThresholds()).toBe('10/20');
      first.setComplexityThresholds('15/30');
      expect(fs.existsSync(path.join(cwd, 'settings-test.json'))).toBe(true);
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getComplexityThresholds()).toBe('15/30');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
