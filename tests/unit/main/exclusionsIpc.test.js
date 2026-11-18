// EXCL-004: the SETTINGS_EXCLUSIONS_GET / SETTINGS_EXCLUSIONS_SET handlers
// (epic 15 FR-093, FR-095). Pure of Electron: main injects the exclusions
// store, the open repo and a reader for the last completed run.
import { describe, it, expect, vi } from 'vitest';
import { createExclusionsHandlers } from '../../../src/main/settings/exclusionsIpc.js';
import { createExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';

function memoryStore() {
  const data = new Map();
  return {
    get: (key, fallback) => (data.has(key) ? data.get(key) : fallback),
    set: (key, value) => data.set(key, value),
  };
}

const REPO = { repoId: 'repo-1', path: '/repos/one', headSha: 'a'.repeat(40) };

function setup({ repo = REPO, lastRun = null, saved } = {}) {
  const exclusions = createExclusionsStore({ store: memoryStore() });
  if (saved) exclusions.set(REPO.repoId, saved);
  const startRun = vi.fn();
  const readLastRun = vi.fn(() => lastRun);
  const handlers = createExclusionsHandlers({
    exclusions,
    currentRepo: () => repo,
    readLastRun,
  });
  return { handlers, exclusions, readLastRun, startRun };
}

describe('createExclusionsHandlers', () => {
  it('requires the exclusions store and the injected readers', () => {
    expect(() => createExclusionsHandlers({})).toThrow(TypeError);
    const exclusions = createExclusionsStore({ store: memoryStore() });
    expect(() => createExclusionsHandlers({ exclusions, currentRepo: () => null })).toThrow(TypeError);
  });

  describe('get', () => {
    it('returns null when no repo is open', () => {
      const { handlers, readLastRun } = setup({ repo: null });
      expect(handlers.get()).toBeNull();
      expect(readLastRun).not.toHaveBeenCalled();
    });

    it('returns the saved patterns with applied / excludedFiles null before any completed run', () => {
      const { handlers } = setup({ saved: ['vendor/'] });
      expect(handlers.get()).toEqual({ patterns: ['vendor/'], applied: null, excludedFiles: null, pending: false });
    });

    it('returns the last completed run exclusions and excluded_files, not pending when they match', () => {
      const { handlers, readLastRun } = setup({
        saved: ['*.min.js', 'vendor/'],
        lastRun: { exclusions: ['vendor/', '*.min.js'], excludedFiles: 12 },
      });
      expect(handlers.get()).toEqual({
        patterns: ['*.min.js', 'vendor/'],
        applied: ['vendor/', '*.min.js'],
        excludedFiles: 12,
        pending: false,
      });
      expect(readLastRun).toHaveBeenCalledWith(REPO);
    });

    it('flags pending when the saved patterns differ from those applied', () => {
      const { handlers } = setup({ saved: ['vendor/', 'dist/'], lastRun: { exclusions: ['vendor/'], excludedFiles: 3 } });
      expect(handlers.get()).toMatchObject({ applied: ['vendor/'], excludedFiles: 3, pending: true });
    });

    it('flags pending when exclusions were removed since the last run', () => {
      const { handlers } = setup({ lastRun: { exclusions: ['vendor/'], excludedFiles: 3 } });
      expect(handlers.get()).toEqual({ patterns: [], applied: ['vendor/'], excludedFiles: 3, pending: true });
    });

    it('reads a missing excluded_files count as null', () => {
      const { handlers } = setup({ lastRun: { exclusions: [], excludedFiles: undefined } });
      expect(handlers.get()).toEqual({ patterns: [], applied: [], excludedFiles: null, pending: false });
    });
  });

  describe('set', () => {
    it('refuses when no repo is open', () => {
      const { handlers } = setup({ repo: null });
      expect(handlers.set(['vendor/'])).toEqual({ ok: false, message: expect.stringMatching(/no repository is open/i) });
    });

    it('stores valid patterns normalised and returns them with the pending flag', () => {
      const { handlers, exclusions } = setup({ lastRun: { exclusions: [], excludedFiles: 0 } });
      const result = handlers.set([' .\\vendor\\ ', '*.min.js', 'vendor/']);
      expect(result).toEqual({ ok: true, patterns: ['vendor/', '*.min.js'], pending: true });
      expect(exclusions.get(REPO.repoId)).toEqual(['vendor/', '*.min.js']);
    });

    it('is not pending when the stored list matches the last completed run', () => {
      const { handlers } = setup({ saved: ['dist/'], lastRun: { exclusions: ['vendor/'], excludedFiles: 2 } });
      expect(handlers.set(['vendor/'])).toEqual({ ok: true, patterns: ['vendor/'], pending: false });
    });

    it('is not pending before any completed run', () => {
      const { handlers } = setup();
      expect(handlers.set(['vendor/'])).toEqual({ ok: true, patterns: ['vendor/'], pending: false });
    });

    it('rejects an invalid pattern with a message and stores nothing', () => {
      const { handlers, exclusions } = setup({ saved: ['vendor/'] });
      const result = handlers.set(['dist/', '../outside']);
      expect(result.ok).toBe(false);
      expect(result.message).toMatch(/\.\./);
      expect(exclusions.get(REPO.repoId)).toEqual(['vendor/']);
    });

    it('rejects input that is not an array of patterns', () => {
      const { handlers } = setup();
      for (const bad of [undefined, null, 'vendor/', { a: 1 }, [42]]) {
        const result = handlers.set(bad);
        expect(result).toEqual({ ok: false, message: expect.any(String) });
      }
    });

    it('does not start a run', () => {
      const { handlers, startRun } = setup({ lastRun: { exclusions: [], excludedFiles: 0 } });
      handlers.set(['vendor/']);
      expect(startRun).not.toHaveBeenCalled();
      expect(Object.keys(handlers).sort()).toEqual(['get', 'set']);
    });
  });
});
