// LCLI-003 — the persisted cliBypassGuard setting and the per-CLI bypass
// templates (FR-084).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProviderSettingsStore, openProviderSettingsStore, DEFAULT_CLI_BYPASS_GUARD } from '../../../src/main/settings/providerSettingsStore.js';
import { CLI_PROVIDER_IDS, DEFAULT_CLI_TEMPLATES, DEFAULT_CLI_BYPASS_TEMPLATES, DEFAULT_CLI_TIMEOUT_MS } from '../../../src/main/ai/providers/cli/cliTemplates.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

describe('cliBypassGuard setting', () => {
  it('defaults to false and is stored under cliBypassGuard', () => {
    expect(DEFAULT_CLI_BYPASS_GUARD).toBe(false);
    const mem = memoryStore();
    const settings = createProviderSettingsStore({ store: mem });
    expect(settings.getCliBypassGuard()).toBe(false);
    expect(settings.setCliBypassGuard(true)).toBe(true);
    expect(mem.data.cliBypassGuard).toBe(true);
    expect(createProviderSettingsStore({ store: mem }).getCliBypassGuard()).toBe(true);
  });

  it('only accepts a boolean, and a corrupt value reads as false', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(() => settings.setCliBypassGuard('yes')).toThrow(TypeError);
    expect(settings.getCliBypassGuard()).toBe(false);
    expect(createProviderSettingsStore({ store: memoryStore({ cliBypassGuard: 'true' }) }).getCliBypassGuard()).toBe(false);
  });

  it('persists across reopen with electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-settings-bypass-'));
    try {
      const first = await openProviderSettingsStore({ cwd });
      expect(first.getCliBypassGuard()).toBe(false);
      first.setCliBypassGuard(true);
      const second = await openProviderSettingsStore({ cwd });
      expect(second.getCliBypassGuard()).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('bypass templates in settings', () => {
  it.each(CLI_PROVIDER_IDS)('%s defaults to its read-only bypass template, separate from the no-tools one', (id) => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getCliBypassTemplate(id)).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES[id]]);
    expect(settings.isCliBypassTemplateDefault(id)).toBe(true);
  });

  it('stores a valid read-only template and rejects a write-capable one, keeping the stored value', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    const readOnly = [...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude'], '--allowedTools', 'Read'];
    expect(settings.setCliBypassTemplate('cli:claude', readOnly)).toEqual(readOnly);
    const bad = [...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude']];
    bad[bad.indexOf('--tools') + 1] = 'Read,Edit';
    expect(() => settings.setCliBypassTemplate('cli:claude', bad)).toThrow(TypeError);
    expect(settings.getCliBypassTemplate('cli:claude')).toEqual(readOnly);
    expect(settings.resetCliBypassTemplate('cli:claude')).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude']]);
    expect(settings.isCliBypassTemplateDefault('cli:claude')).toBe(true);
  });

  it('a stored write-capable bypass template reads back as the default', () => {
    const settings = createProviderSettingsStore({ store: memoryStore({ cliBypassTemplates: { 'cli:claude': ['-p', '--tools', 'Bash'] } }) });
    expect(settings.getCliBypassTemplate('cli:claude')).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude']]);
  });

  it('getCliConfig carries the bypass flag and the bypass template', () => {
    const settings = createProviderSettingsStore({ store: memoryStore() });
    expect(settings.getCliConfig('cli:gemini')).toEqual({
      args: [...DEFAULT_CLI_TEMPLATES['cli:gemini']],
      timeoutMs: DEFAULT_CLI_TIMEOUT_MS,
      bypass: false,
      bypassArgs: [...DEFAULT_CLI_BYPASS_TEMPLATES['cli:gemini']],
    });
    settings.setCliBypassGuard(true);
    expect(settings.getCliConfig('cli:gemini').bypass).toBe(true);
  });
});
