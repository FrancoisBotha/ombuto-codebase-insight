// GUARD-001: the guard settings store persists per-check actions, the
// deny-list (terms and paths) and "Keep full sent text" (default off) in
// electron-store, and validates what it reads and writes.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createGuardSettingsStore,
  openGuardSettingsStore,
  DEFAULT_KEEP_FULL_SENT_TEXT,
  MAX_DENY_ENTRIES,
} from '../../../src/main/settings/guardSettingsStore.js';
import { runGuard } from '../../../src/main/ai/guard/guard.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('guardSettingsStore', () => {
  it('needs a get/set store', () => {
    expect(() => createGuardSettingsStore()).toThrow(TypeError);
    expect(() => createGuardSettingsStore({ store: {} })).toThrow(TypeError);
  });

  it('defaults: secrets=redact, PII=warn, deny-list=block, empty deny-list, keep full text off', () => {
    expect(DEFAULT_KEEP_FULL_SENT_TEXT).toBe(false);
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.getActions()).toEqual({ secrets: 'redact', pii: 'warn', denyList: 'block' });
    expect(s.getDenyTerms()).toEqual([]);
    expect(s.getDenyPaths()).toEqual([]);
    expect(s.getKeepFullSentText()).toBe(false);
    expect(s.getGuardSettings()).toEqual({
      actions: { secrets: 'redact', pii: 'warn', denyList: 'block' },
      denyTerms: [],
      denyPaths: [],
      keepFullSentText: false,
    });
  });

  it('stores a per-check action and rejects unknown checks or actions, keeping the stored value', () => {
    const mem = memoryStore();
    const s = createGuardSettingsStore({ store: mem });
    expect(s.setAction('pii', 'block')).toEqual({ secrets: 'redact', pii: 'block', denyList: 'block' });
    expect(s.setAction('secrets', 'off').secrets).toBe('off');
    for (const [check, action] of [['pii', 'shout'], ['pii', ''], ['nope', 'warn'], ['pii', null]]) {
      expect(() => s.setAction(check, action)).toThrow(TypeError);
    }
    expect(s.getActions()).toEqual({ secrets: 'off', pii: 'block', denyList: 'block' });
  });

  it('setActions replaces several at once and validates them all before storing', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.setActions({ pii: 'redact', denyList: 'warn' })).toEqual({ secrets: 'redact', pii: 'redact', denyList: 'warn' });
    expect(() => s.setActions({ pii: 'off', denyList: 'bad' })).toThrow(TypeError);
    expect(s.getActions().pii).toBe('redact');
  });

  it('falls back per check to the default when the stored actions are corrupt', () => {
    const s = createGuardSettingsStore({
      store: memoryStore({ guardActions: { secrets: 'nonsense', pii: 'off', extra: 'block' } }),
    });
    expect(s.getActions()).toEqual({ secrets: 'redact', pii: 'off', denyList: 'block' });
    const s2 = createGuardSettingsStore({ store: memoryStore({ guardActions: 'block' }) });
    expect(s2.getActions()).toEqual({ secrets: 'redact', pii: 'warn', denyList: 'block' });
  });

  it('stores deny-list terms trimmed and de-duplicated case-insensitively, dropping blanks', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.setDenyTerms(['  NightOwl ', 'nightowl', '', '   ', 'Acme Corp'])).toEqual(['NightOwl', 'Acme Corp']);
    expect(s.getDenyTerms()).toEqual(['NightOwl', 'Acme Corp']);
  });

  it('stores deny-list paths normalised to forward slashes without ./ or a trailing slash', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.setDenyPaths(['internal\\billing\\', './src/secret/', 'src/secret', 'config/*.env'])).toEqual([
      'internal/billing',
      'src/secret',
      'config/*.env',
    ]);
    expect(s.getDenyPaths()).toEqual(['internal/billing', 'src/secret', 'config/*.env']);
  });

  it('rejects non-array or non-string deny-list input and keeps the stored list', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    s.setDenyTerms(['keep']);
    for (const bad of ['keep', null, [1], [{}]]) expect(() => s.setDenyTerms(bad)).toThrow(TypeError);
    expect(() => s.setDenyPaths('src')).toThrow(TypeError);
    expect(() => s.setDenyTerms(['x'.repeat(1001)])).toThrow(TypeError);
    expect(() => s.setDenyTerms(Array.from({ length: MAX_DENY_ENTRIES + 1 }, (_, i) => `t${i}`))).toThrow(TypeError);
    expect(s.getDenyTerms()).toEqual(['keep']);
  });

  it('reads a corrupt stored deny-list as a cleaned list', () => {
    const s = createGuardSettingsStore({
      store: memoryStore({ denyTerms: ['ok', 5, null, ' ok '], denyPaths: 'not-a-list' }),
    });
    expect(s.getDenyTerms()).toEqual(['ok']);
    expect(s.getDenyPaths()).toEqual([]);
  });

  it('stores "Keep full sent text" as a boolean only', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    expect(s.setKeepFullSentText(true)).toBe(true);
    expect(s.getKeepFullSentText()).toBe(true);
    expect(() => s.setKeepFullSentText('yes')).toThrow(TypeError);
    expect(s.getKeepFullSentText()).toBe(true);
    const corrupt = createGuardSettingsStore({ store: memoryStore({ keepFullSentText: 'true' }) });
    expect(corrupt.getKeepFullSentText()).toBe(false);
  });

  it('getGuardSettings feeds runGuard directly', () => {
    const s = createGuardSettingsStore({ store: memoryStore() });
    s.setDenyPaths(['src\\secret']);
    const result = runGuard('see src/secret/keys.js', s.getGuardSettings());
    expect(result.decision).toBe('block');
  });

  it('persists through electron-store across reopen', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-settings-'));
    try {
      const a = await openGuardSettingsStore({ cwd });
      expect(a.getActions()).toEqual({ secrets: 'redact', pii: 'warn', denyList: 'block' });
      a.setAction('pii', 'redact');
      a.setDenyTerms(['ProjectX']);
      a.setDenyPaths(['internal/billing']);
      a.setKeepFullSentText(true);
      const b = await openGuardSettingsStore({ cwd });
      expect(b.getGuardSettings()).toEqual({
        actions: { secrets: 'redact', pii: 'redact', denyList: 'block' },
        denyTerms: ['ProjectX'],
        denyPaths: ['internal/billing'],
        keepFullSentText: true,
      });
      expect(fs.existsSync(path.join(cwd, 'guard-settings.json'))).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});
