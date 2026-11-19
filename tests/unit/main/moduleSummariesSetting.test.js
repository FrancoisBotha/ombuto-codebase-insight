// AIEXP-002 (FR-079): the "Module summaries (LLM)" analysis setting, persisted
// with the other analysis settings (electron-store), off by default and when
// corrupt.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSettingsStore,
  openSettingsStore,
  DEFAULT_MODULE_SUMMARIES,
  MODULE_SUMMARIES_LABEL,
} from '../../../src/main/settings/settingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('Module summaries (LLM) setting', () => {
  it("is labelled 'Module summaries (LLM)' and defaults to off", () => {
    expect(MODULE_SUMMARIES_LABEL).toBe('Module summaries (LLM)');
    expect(DEFAULT_MODULE_SUMMARIES).toBe(false);
    expect(createSettingsStore({ store: memoryStore() }).getModuleSummaries()).toBe(false);
  });

  it('stores and returns a boolean and refuses anything else', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    expect(settings.setModuleSummaries(true)).toBe(true);
    expect(settings.getModuleSummaries()).toBe(true);
    expect(backing.data.moduleSummaries).toBe(true);
    expect(() => settings.setModuleSummaries('yes')).toThrow(TypeError);
    expect(settings.getModuleSummaries()).toBe(true);
  });

  it('falls back to off when the stored value is corrupt', () => {
    expect(createSettingsStore({ store: memoryStore({ moduleSummaries: 'on' }) }).getModuleSummaries()).toBe(false);
  });

  it('persists across a reopen alongside the other analysis settings', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getModuleSummaries()).toBe(false);
      first.setModuleSummaries(true);
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getModuleSummaries()).toBe(true);
      expect(reopened.getSecretScan()).toBe(true);
      expect(reopened.getOnlineDependencyLookups()).toBe(true);
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'settings-test.json'), 'utf8'));
      expect(json.moduleSummaries).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
