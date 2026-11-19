// Settings → Analysis history range (TREND-002, epic 14 FR-092): persisted in
// the settings store, defaulting to full history, and turned into the months
// the pipeline windows history by.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSettingsStore,
  openSettingsStore,
  HISTORY_RANGES,
  DEFAULT_HISTORY_RANGE,
  historyRangeMonths,
} from '../../../src/main/settings/settingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('history range setting (FR-092)', () => {
  it('offers all / 24 / 12 / 6 / 3 months, defaulting to full history', () => {
    expect(HISTORY_RANGES).toEqual(['all', '24', '12', '6', '3']);
    expect(DEFAULT_HISTORY_RANGE).toBe('all');
    expect(createSettingsStore({ store: memoryStore() }).getHistoryRange()).toBe('all');
  });

  it('stores a valid range and rejects anything else, keeping the stored value', () => {
    const settings = createSettingsStore({ store: memoryStore() });
    expect(settings.setHistoryRange('6')).toBe('6');
    expect(settings.getHistoryRange()).toBe('6');
    for (const bad of ['5', '', null, 6, 'ALL', {}]) expect(() => settings.setHistoryRange(bad)).toThrow(TypeError);
    expect(settings.getHistoryRange()).toBe('6');
  });

  it('falls back to full history when the stored value is corrupt', () => {
    const backing = memoryStore({ historyRange: 'forever' });
    expect(createSettingsStore({ store: backing }).getHistoryRange()).toBe('all');
  });

  it('maps a range to months for the pipeline (null = full history)', () => {
    expect(historyRangeMonths('all')).toBeNull();
    expect(historyRangeMonths('24')).toBe(24);
    expect(historyRangeMonths('3')).toBe(3);
    expect(historyRangeMonths('garbage')).toBeNull();
    const settings = createSettingsStore({ store: memoryStore() });
    settings.setHistoryRange('12');
    expect(settings.getHistoryMonths()).toBe(12);
  });

  it('survives a restart through electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getHistoryRange()).toBe('all');
      first.setHistoryRange('24');
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getHistoryRange()).toBe('24');
      expect(reopened.getHistoryMonths()).toBe(24);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
