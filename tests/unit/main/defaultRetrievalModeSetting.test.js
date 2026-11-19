// SEMRET-006 (FR-100, FR-104): Settings → Analysis → Semantic search's default
// retrieval mode (lexical | semantic | hybrid), persisted with the other
// analysis settings (electron-store). Unset (null) means "automatic": the
// effective default is then worked out from what is available (see aiIpc).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSettingsStore,
  openSettingsStore,
  RETRIEVAL_MODES,
  DEFAULT_RETRIEVAL_MODE_SETTING,
} from '../../../src/main/settings/settingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('Default retrieval mode setting (SEMRET-006)', () => {
  it('offers lexical, semantic and hybrid and is unset (automatic) by default', () => {
    expect(RETRIEVAL_MODES).toEqual(['lexical', 'semantic', 'hybrid']);
    expect(DEFAULT_RETRIEVAL_MODE_SETTING).toBeNull();
    expect(createSettingsStore({ store: memoryStore() }).getDefaultRetrievalMode()).toBeNull();
  });

  it('stores and returns a mode, clears with null and refuses anything else', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    for (const mode of RETRIEVAL_MODES) {
      expect(settings.setDefaultRetrievalMode(mode)).toBe(mode);
      expect(settings.getDefaultRetrievalMode()).toBe(mode);
      expect(backing.data.defaultRetrievalMode).toBe(mode);
    }
    expect(() => settings.setDefaultRetrievalMode('fuzzy')).toThrow(TypeError);
    expect(settings.getDefaultRetrievalMode()).toBe('hybrid');
    expect(settings.setDefaultRetrievalMode(null)).toBeNull();
    expect(settings.getDefaultRetrievalMode()).toBeNull();
  });

  it('reads a corrupt stored value as unset', () => {
    expect(createSettingsStore({ store: memoryStore({ defaultRetrievalMode: 42 }) }).getDefaultRetrievalMode()).toBeNull();
  });

  it('persists across a reopen', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getDefaultRetrievalMode()).toBeNull();
      first.setDefaultRetrievalMode('semantic');
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getDefaultRetrievalMode()).toBe('semantic');
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'settings-test.json'), 'utf8'));
      expect(json.defaultRetrievalMode).toBe('semantic');
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
