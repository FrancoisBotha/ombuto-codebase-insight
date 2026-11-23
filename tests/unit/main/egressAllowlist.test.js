import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createEgressAllowlistStore, isExpectedDestination } from '../../../src/main/settings/egressAllowlistStore.js';
import { createEgressAllowlistHandlers } from '../../../src/main/settings/egressAllowlistIpc.js';

describe('egress expected services and IPC', () => {
  it('persists per-repo typed entries, deduplicates, and matches only exact hosts or wildcard subdomains and exact env names', () => {
    const data = {};
    const backing = { get: (k, d) => data[k] ?? d, set: (k, v) => { data[k] = v; } };
    const store = createEgressAllowlistStore({ store: backing });
    store.add('a', { kind: 'host', value: ' *.Sentry.IO ' });
    store.add('a', { kind: 'host', value: '*.sentry.io' });
    store.add('a', { kind: 'env', value: 'UPDATE_URL' });
    expect(createEgressAllowlistStore({ store: backing }).get('a')).toHaveLength(2);
    expect(store.get('b')).toEqual([]);
    for (const host of ['a.sentry.io', 'a.b.sentry.io']) expect(isExpectedDestination({ host }, store.get('a'))).toBe(true);
    for (const host of ['sentry.io', 'evilsentry.io', 'sentry.io.evil']) expect(isExpectedDestination({ host }, store.get('a'))).toBe(false);
    expect(isExpectedDestination({ envNames: ['UPDATE_URL'] }, store.get('a'))).toBe(true);
    expect(isExpectedDestination({ envNames: ['update_url'] }, store.get('a'))).toBe(false);
    for (const value of ['https://host/path', '*', 'bad*host', 'host?token']) expect(() => store.add('a', { kind: 'host', value })).toThrow();
    expect(() => store.add('a', { kind: 'env', value: 'KEY=secret' })).toThrow();
    store.remove('a', { kind: 'host', value: '*.sentry.io' });
    expect(store.get('a')).toEqual([{ kind: 'env', value: 'UPDATE_URL' }]);
    const source = fs.readFileSync(new URL('../../../src/main/settings/egressAllowlistStore.js', import.meta.url), 'utf8');
    expect(source).toContain("import('electron-store')");
    expect(source).not.toContain('insight.db');
  });
  it('guards missing repositories and scopes mutations to the active repository', () => {
    const data = {};
    const store = createEgressAllowlistStore({ store: { get: (k, d) => data[k] ?? d, set: (k, v) => { data[k] = v; } } });
    let repo = null;
    const handlers = createEgressAllowlistHandlers({ allowlist: store, currentRepo: () => repo });
    expect(handlers.get()).toBeNull();
    expect(handlers.add({ kind: 'host', value: 'a.com' }).ok).toBe(false);
    repo = { repoId: 'a' };
    expect(handlers.add({ kind: 'host', value: 'a.com' }).ok).toBe(true);
    expect(handlers.get()).toEqual([{ kind: 'host', value: 'a.com' }]);
    expect(handlers.remove({ kind: 'host', value: 'a.com' })).toEqual({ ok: true, entries: [] });
  });
  it('routes every query and allowlist operation through preload and registers main handlers', async () => {
    let api;
    const invoke = vi.fn();
    vm.runInNewContext(fs.readFileSync(new URL('../../../src/preload/preload.cjs', import.meta.url), 'utf8'), {
      require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } }, ipcRenderer: { invoke } }),
    });
    const main = fs.readFileSync(new URL('../../../src/main/main.js', import.meta.url), 'utf8');
    for (const [method, key, arg] of [['stats', 'STATS'], ['destinations', 'DESTINATIONS', { flagged: true }], ['destination', 'DESTINATION', 'sentry.io'], ['packages', 'PACKAGES'], ['declared', 'DECLARED'], ['allowlist', 'ALLOWLIST_GET'], ['addExpected', 'ALLOWLIST_ADD', { kind: 'host', value: 'sentry.io' }], ['removeExpected', 'ALLOWLIST_REMOVE', { kind: 'host', value: 'sentry.io' }]]) {
      expect(typeof IPC[`EGRESS_${key}`]).toBe('string');
      await api.egress[method](...(arg === undefined ? [] : [arg]));
      expect(invoke).toHaveBeenLastCalledWith(IPC[`EGRESS_${key}`], ...(arg === undefined ? [] : [arg]));
      expect(main).toContain(`ipcMain.handle(IPC.EGRESS_${key},`);
    }
  });
});
