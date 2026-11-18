// Per-repo analysis exclusions persisted in main with electron-store (FR-093).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExclusionsStore, openExclusionsStore } from '../../../src/main/settings/exclusionsStore.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('exclusionsStore', () => {
  it('requires a get/set store', () => {
    expect(() => createExclusionsStore({})).toThrow(TypeError);
    expect(() => createExclusionsStore()).toThrow(TypeError);
  });

  it('returns [] for a repo with no entry', () => {
    const exclusions = createExclusionsStore({ store: memoryStore() });
    expect(exclusions.get('repo-1')).toEqual([]);
  });

  it('returns [] when the stored value is corrupt', () => {
    expect(createExclusionsStore({ store: memoryStore({ exclusions: 'nope' }) }).get('r')).toEqual([]);
    expect(createExclusionsStore({ store: memoryStore({ exclusions: { r: 'a/' } }) }).get('r')).toEqual([]);
    expect(createExclusionsStore({ store: memoryStore({ exclusions: { r: null } }) }).get('r')).toEqual([]);
  });

  it('drops corrupt entries inside a stored list', () => {
    const store = memoryStore({ exclusions: { r: ['a/', 5, '../x', 'a/', 'b/'] } });
    expect(createExclusionsStore({ store }).get('r')).toEqual(['a/', 'b/']);
  });

  it('set normalises, de-duplicates, stores and returns the list', () => {
    const backing = memoryStore();
    const exclusions = createExclusionsStore({ store: backing });
    const saved = exclusions.set('repo-1', [' .ombutocode\\ ', './.ombutocode/', '*.min.js']);
    expect(saved).toEqual(['.ombutocode/', '*.min.js']);
    expect(exclusions.get('repo-1')).toEqual(['.ombutocode/', '*.min.js']);
    expect(backing.data.exclusions).toEqual({ 'repo-1': ['.ombutocode/', '*.min.js'] });
  });

  it('keeps each repo separate', () => {
    const exclusions = createExclusionsStore({ store: memoryStore() });
    exclusions.set('a', ['x/']);
    exclusions.set('b', ['y/']);
    expect(exclusions.get('a')).toEqual(['x/']);
    expect(exclusions.get('b')).toEqual(['y/']);
  });

  it('set throws a TypeError naming the first invalid pattern and stores nothing', () => {
    const backing = memoryStore();
    const exclusions = createExclusionsStore({ store: backing });
    exclusions.set('r', ['keep/']);
    expect(() => exclusions.set('r', ['ok/', '../up', 'C:\\abs'])).toThrow(TypeError);
    expect(() => exclusions.set('r', ['ok/', '../up', 'C:\\abs'])).toThrow(/\.\.\/up/);
    expect(exclusions.get('r')).toEqual(['keep/']);
  });

  it('set rejects a bad repoId or a non-array list', () => {
    const exclusions = createExclusionsStore({ store: memoryStore() });
    expect(() => exclusions.set('', ['a/'])).toThrow(TypeError);
    expect(() => exclusions.set('r', 'a/')).toThrow(TypeError);
  });

  it('set with an empty list stores []', () => {
    const exclusions = createExclusionsStore({ store: memoryStore() });
    exclusions.set('r', ['a/']);
    expect(exclusions.set('r', [])).toEqual([]);
    expect(exclusions.get('r')).toEqual([]);
  });

  it('remove deletes the entry and leaves others', () => {
    const backing = memoryStore();
    const exclusions = createExclusionsStore({ store: backing });
    exclusions.set('a', ['x/']);
    exclusions.set('b', ['y/']);
    exclusions.remove('a');
    expect(exclusions.get('a')).toEqual([]);
    expect(exclusions.get('b')).toEqual(['y/']);
    expect('a' in backing.data.exclusions).toBe(false);
    expect(() => exclusions.remove('missing')).not.toThrow();
  });

  it('persists across reopen with the real electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-excl-'));
    try {
      const first = await openExclusionsStore({ cwd });
      first.set('repo-1', ['.ombutocode/']);
      const second = await openExclusionsStore({ cwd });
      expect(second.get('repo-1')).toEqual(['.ombutocode/']);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
