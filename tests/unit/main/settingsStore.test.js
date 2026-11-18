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
  DEFAULT_ONLINE_DEPENDENCY_LOOKUPS,
  DEFAULT_SECRET_SCAN,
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

  describe('online dependency lookups (FR-054)', () => {
    it('defaults to on', () => {
      expect(DEFAULT_ONLINE_DEPENDENCY_LOOKUPS).toBe(true);
      const settings = createSettingsStore({ store: memoryStore() });
      expect(settings.getOnlineDependencyLookups()).toBe(true);
    });

    it('stores and returns a boolean', () => {
      const backing = memoryStore();
      const settings = createSettingsStore({ store: backing });
      expect(settings.setOnlineDependencyLookups(false)).toBe(false);
      expect(settings.getOnlineDependencyLookups()).toBe(false);
      expect(backing.data.onlineDependencyLookups).toBe(false);
      expect(settings.setOnlineDependencyLookups(true)).toBe(true);
      expect(settings.getOnlineDependencyLookups()).toBe(true);
    });

    it('rejects a non-boolean and keeps the stored value', () => {
      const settings = createSettingsStore({ store: memoryStore() });
      settings.setOnlineDependencyLookups(false);
      for (const bad of ['false', 0, 1, null, undefined, {}]) {
        expect(() => settings.setOnlineDependencyLookups(bad)).toThrow(TypeError);
      }
      expect(settings.getOnlineDependencyLookups()).toBe(false);
    });

    it('falls back to on when the stored value is corrupt', () => {
      for (const corrupt of ['no', 'false', 0, null, { on: false }, []]) {
        const settings = createSettingsStore({ store: memoryStore({ onlineDependencyLookups: corrupt }) });
        expect(settings.getOnlineDependencyLookups(), JSON.stringify(corrupt)).toBe(true);
      }
    });

    it('persists through electron-store across a reopen (app restart)', async () => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
      try {
        const first = await openSettingsStore({ cwd, name: 'settings-test' });
        expect(first.getOnlineDependencyLookups()).toBe(true);
        first.setOnlineDependencyLookups(false);
        const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
        expect(reopened.getOnlineDependencyLookups()).toBe(false);
        // A hand-edited, corrupt settings file falls back to the default.
        const file = path.join(cwd, 'settings-test.json');
        const json = JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.writeFileSync(file, JSON.stringify({ ...json, onlineDependencyLookups: 'off' }));
        const corrupted = await openSettingsStore({ cwd, name: 'settings-test' });
        expect(corrupted.getOnlineDependencyLookups()).toBe(true);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
  });

  describe('secret scan (FR-060)', () => {
    it('defaults to on', () => {
      expect(DEFAULT_SECRET_SCAN).toBe(true);
      const settings = createSettingsStore({ store: memoryStore() });
      expect(settings.getSecretScan()).toBe(true);
    });

    it('stores and returns a boolean', () => {
      const backing = memoryStore();
      const settings = createSettingsStore({ store: backing });
      expect(settings.setSecretScan(false)).toBe(false);
      expect(settings.getSecretScan()).toBe(false);
      expect(backing.data.secretScan).toBe(false);
      expect(settings.setSecretScan(true)).toBe(true);
      expect(settings.getSecretScan()).toBe(true);
    });

    it('rejects a non-boolean and keeps the stored value', () => {
      const settings = createSettingsStore({ store: memoryStore() });
      settings.setSecretScan(false);
      for (const bad of ['false', 0, 1, null, undefined, {}]) {
        expect(() => settings.setSecretScan(bad)).toThrow(TypeError);
      }
      expect(settings.getSecretScan()).toBe(false);
    });

    it('falls back to on when the stored value is corrupt', () => {
      for (const corrupt of ['no', 'false', 0, null, { on: false }, []]) {
        const settings = createSettingsStore({ store: memoryStore({ secretScan: corrupt }) });
        expect(settings.getSecretScan(), JSON.stringify(corrupt)).toBe(true);
      }
    });

    it('persists through electron-store across a reopen (app restart)', async () => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
      try {
        const first = await openSettingsStore({ cwd, name: 'settings-test' });
        expect(first.getSecretScan()).toBe(true);
        first.setSecretScan(false);
        const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
        expect(reopened.getSecretScan()).toBe(false);
        // Independent of the online lookups switch.
        expect(reopened.getOnlineDependencyLookups()).toBe(true);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    });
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
