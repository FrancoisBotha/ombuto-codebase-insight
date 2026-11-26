// Expected services live in main's user-data store, keyed by repository.
// Entries are { kind: 'host' | 'env', value: string }; no environment values.
import { isIP } from 'node:net';

const KEY = 'egressAllowlist';
function normalise(entry) {
  if (!entry || typeof entry.value !== 'string') throw new TypeError('Expected a host pattern or environment variable name');
  let value = entry.value.trim();
  if (entry.kind === 'env') {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new TypeError('Invalid environment variable name');
  } else if (entry.kind === 'host') {
    value = value.toLowerCase().replace(/\.$/, '');
    const host = value.startsWith('*.') ? value.slice(2) : value;
    const ip = isIP(host.replace(/^\[|\]$/g, ''));
    if (!host || host.length > 253 || (value.startsWith('*.') && ip) ||
        (!ip && !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) {
      throw new TypeError('Invalid host pattern; use a host or *.domain');
    }
  } else throw new TypeError('Expected kind host or env');
  return { kind: entry.kind, value };
}
const same = (a, b) => a.kind === b.kind && a.value === b.value;

export function isExpectedDestination({ host, envNames = [] }, entries = []) {
  const hostname = host?.toLowerCase().replace(/\.$/, '');
  return entries.some(entry => entry.kind === 'env' ? envNames.includes(entry.value) :
    entry.kind === 'host' && hostname && (entry.value.startsWith('*.')
      ? hostname.endsWith(entry.value.slice(1)) && hostname.length > entry.value.length - 1
      : hostname === entry.value));
}

export function createEgressAllowlistStore({ store } = {}) {
  if (!store?.get || !store?.set) throw new TypeError('Expected a get/set store');
  const read = () => {
    const value = store.get(KEY, {});
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
  };
  const get = repoId => {
    const all = read();
    const rows = Object.hasOwn(all, repoId) && Array.isArray(all[repoId]) ? all[repoId] : [];
    const valid = [];
    for (const row of rows) {
      try { const entry = normalise(row); if (!valid.some(e => same(e, entry))) valid.push(entry); } catch { /* Ignore corrupt saved entries. */ }
    }
    return valid;
  };
  const change = (repoId, input, remove) => {
    if (typeof repoId !== 'string' || !repoId) throw new TypeError('A repoId is required');
    const entry = normalise(input);
    const entries = get(repoId).filter(e => !same(e, entry));
    if (!remove) entries.push(entry);
    const all = read();
    if (entries.length) Object.defineProperty(all, repoId, { value: entries, enumerable: true, configurable: true, writable: true });
    else delete all[repoId];
    store.set(KEY, all);
    return entries.map(e => ({ ...e }));
  };
  // remove(repoId, entry) removes one entry; remove(repoId) alone deletes the
  // repo's whole list (Forget repository, epic 37).
  const removeAll = repoId => {
    const all = read();
    if (!Object.hasOwn(all, repoId)) return [];
    delete all[repoId];
    store.set(KEY, all);
    return [];
  };
  return {
    get,
    add: (repoId, entry) => change(repoId, entry, false),
    remove: (repoId, ...entry) => (entry.length === 0 ? removeAll(repoId) : change(repoId, entry[0], true)),
  };
}

export async function openEgressAllowlistStore({ cwd, name = 'egress-allowlist' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  return createEgressAllowlistStore({ store: new ElectronStore({ name, ...(cwd ? { cwd } : {}), defaults: { [KEY]: {} } }) });
}
