// SEMRET-004 (FR-101): the "Semantic search" setting that turns the optional
// Embed code stage on, persisted with the other analysis settings
// (electron-store), off by default and when corrupt.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createSettingsStore,
  openSettingsStore,
  DEFAULT_SEMANTIC_SEARCH,
  SEMANTIC_SEARCH_LABEL,
} from '../../../src/main/settings/settingsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('Semantic search setting', () => {
  it("is labelled 'Semantic search' and defaults to off", () => {
    expect(SEMANTIC_SEARCH_LABEL).toBe('Semantic search');
    expect(DEFAULT_SEMANTIC_SEARCH).toBe(false);
    expect(createSettingsStore({ store: memoryStore() }).getSemanticSearch()).toBe(false);
  });

  it('stores and returns a boolean and refuses anything else', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    expect(settings.setSemanticSearch(true)).toBe(true);
    expect(settings.getSemanticSearch()).toBe(true);
    expect(backing.data.semanticSearch).toBe(true);
    expect(() => settings.setSemanticSearch('yes')).toThrow(TypeError);
    expect(settings.getSemanticSearch()).toBe(true);
  });

  it('falls back to off when the stored value is corrupt', () => {
    expect(createSettingsStore({ store: memoryStore({ semanticSearch: 'on' }) }).getSemanticSearch()).toBe(false);
  });

  it('persists across a reopen', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getSemanticSearch()).toBe(false);
      first.setSemanticSearch(true);
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getSemanticSearch()).toBe(true);
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'settings-test.json'), 'utf8'));
      expect(json.semanticSearch).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
