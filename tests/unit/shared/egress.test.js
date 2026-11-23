import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadCatalogues, validateCatalogue, catalogueVersion } from '../../../src/shared/egress/catalogue.js';
import { matchCall, matchPackage, matchIdentity } from '../../../src/shared/egress/matcher.js';
import { sanitiseUrl } from '../../../src/shared/egress/sanitiseUrl.js';
import { extractorVersion, EGRESS_CATALOGUE_VERSION } from '../../../src/worker/extractVersion.js';

describe('egress foundation', () => {
  it('loads versioned catalogues for every required language and packages', () => {
    const c = loadCatalogues();
    expect(c.catalogues.map(x => x.catalogue).sort()).toEqual(['csharp', 'go', 'java', 'javascript', 'packages', 'python', 'rust']);
    for (const x of c.catalogues) expect(x.version).toBeGreaterThan(0);
    expect(matchCall({ callee_name: 'fetch' }, { language: 'typescript' })[0].capability).toBe('http');
  });
  it.each([
    ['javascript', 'fetch', null, null, 'http'],
    ['javascript', 'sendBeacon', 'navigator', null, 'http'],
    ['javascript', 'request', 'web', 'node:https', 'http'],
    ['javascript', 'connect', 'n', 'net', 'socket'],
    ['javascript', 'lookup', 'd', 'dns', 'dns'],
    ['javascript', 'openExternal', 'shell', 'electron.shell', 'open_browser'],
    ['javascript', 'checkForUpdates', 'updater', 'electron.autoUpdater', 'update'],
    ['python', 'urlopen', 'u', 'urllib.request', 'http'],
    ['python', 'SMTP', null, 'smtplib', 'email'],
    ['go', 'Get', 'h', 'net/http', 'http'],
    ['go', 'Dial', 'n', 'net', 'socket'],
    ['java', 'send', 'client', 'java.net.http.HttpClient', 'http'],
    ['java', 'openConnection', 'url', 'java.net.URL', 'http'],
    ['csharp', 'GetAsync', 'client', 'System.Net.Http.HttpClient', 'http'],
    ['rust', 'connect', 'TcpStream', 'std::net::TcpStream', 'socket'],
  ])('matches %s %s with binding evidence', (language, callee_name, receiver_text, module, capability) => {
    expect(matchCall({ callee_name, receiver_text }, { language, binding: module ? { module } : null }).map(x => x.capability)).toContain(capability);
  });
  it('rejects lookalikes, wrong modules and shadowed globals; resolves imported aliases', () => {
    for (const call of [{ callee_name: 'get', receiver_text: 'map' }, { callee_name: 'request' }, { callee_name: 'post' }, { callee_name: 'request', receiver_text: 'http' }]) {
      expect(matchCall(call, { language: 'javascript' })).toEqual([]);
    }
    expect(matchCall({ callee_name: 'fetch' }, { language: 'javascript', shadowed: true })).toEqual([]);
    expect(matchCall({ callee_name: 'fetch' }, { language: 'javascript', binding: { module: './local' } })).toEqual([]);
    expect(matchCall({ callee_name: 'load' }, { language: 'javascript', binding: { module: 'https', imported: 'get' } })[0].capability).toBe('http');
  });
  it('requires a literal curl or wget executable for process egress', () => {
    const call = { callee_name: 'exec', receiver_text: 'cp' };
    const context = { language: 'javascript', binding: { module: 'child_process' } };
    for (const value of ['curl https://example.com', '/usr/bin/wget https://example.com']) {
      expect(matchCall(call, { ...context, arguments: [{ kind: 'literal', value }] })[0].capability).toBe('exec_net');
    }
    for (const arg of [{ kind: 'nonliteral', value: 'curl' }, { kind: 'literal', value: 'echo curl' }]) expect(matchCall(call, { ...context, arguments: [arg] })).toEqual([]);
  });
  it('matches exact packages and scopes with service metadata and phone-home flags', () => {
    for (const name of ['@sentry/node', '@segment/analytics-node', 'posthog-node', 'mixpanel', '@datadog/browser-rum', 'newrelic', '@bugsnag/js', 'electron-updater', 'react-ga4']) {
      expect(matchPackage(name)[0]).toMatchObject({ initPhonesHome: true, service: expect.any(String) });
    }
    for (const name of ['axios', 'requests', 'pg', 'amqplib', '@aws-sdk/client-s3', '@azure/identity', '@google-cloud/storage', 'openai', '@anthropic-ai/sdk']) expect(matchPackage(name).length).toBeGreaterThan(0);
    expect(matchPackage('@aws-sdk-evil/client')).toEqual([]);
  });
  it('catalogues identity reads and conditions persistent UUID evidence', () => {
    expect(matchIdentity({ callee_name: 'hostname', receiver_text: 'os' }, { language: 'javascript', binding: { module: 'os' } })).toHaveLength(1);
    expect(matchIdentity({ callee_name: 'userAgent', receiver_text: 'navigator' }, { language: 'javascript' })).toHaveLength(1);
    expect(matchIdentity({ callee_name: 'node', receiver_text: 'platform' }, { language: 'python', binding: { module: 'platform' } })).toHaveLength(1);
  });
  it('validates entries loudly and invalidates extractor caches on any catalogue edit', () => {
    const c = loadCatalogues();
    const original = c.catalogues.find(x => x.catalogue === 'javascript');
    for (const change of [x => x.apis[0].capability = 'invalid', x => delete x.apis[0].matcher, x => x.apis[0].matcher = { kind: 'call', callee: ['get'] }, x => x.apis[0].matcher.typo = true]) {
      const broken = structuredClone(original); change(broken);
      expect(() => validateCatalogue(broken)).toThrow();
    }
    const changed = structuredClone(c.catalogues); changed[0].version++;
    expect(catalogueVersion(changed)).not.toBe(c.version);
    const contentChanged = structuredClone(c.catalogues); contentChanged[0].apis[0].matcher.callee.push('AdditionalNetworkMethod');
    expect(catalogueVersion(contentChanged)).not.toBe(c.version);
    expect(extractorVersion()).toContain(EGRESS_CATALOGUE_VERSION);
    expect(extractorVersion(undefined, 'changed')).not.toBe(extractorVersion());
    const sources = readFileSync(new URL('../../../src/shared/egress/SOURCES.md', import.meta.url), 'utf8');
    for (const cat of c.catalogues) for (const entry of [...(cat.apis ?? []), ...(cat.identities ?? []), ...(cat.packages ?? [])]) expect(sources).toContain(entry.source);
  });
  it('matches every catalogued API and identity with its required evidence', () => {
    for (const cat of loadCatalogues().catalogues) {
      for (const [kind, entries] of [['apis', cat.apis], ['identities', cat.identities]]) {
        for (const entry of entries ?? []) {
          const m = entry.matcher;
          const call = { callee_name: m.callee[0], receiver_text: m.receiver?.[0] ?? null };
          const context = { language: cat.languages[0], binding: m.module ? { module: m.module[0] } : null, persisted: true, arguments: [{ kind: 'literal', value: 'curl https://example.com' }] };
          const match = kind === 'apis' ? matchCall : matchIdentity;
          expect(match(call, context).map(x => x.id), entry.id).toContain(entry.id);
          if (m.module) expect(match(call, { ...context, binding: { module: './local' } }).map(x => x.id)).not.toContain(entry.id);
          if (entry.requiresPersistence) expect(match(call, { ...context, persisted: false })).toEqual([]);
        }
      }
    }
  });
  it('rejects malformed package metadata and literal predicates', () => {
    const c = loadCatalogues().catalogues;
    for (const change of [x => x.packages[0].initPhonesHome = 'true', x => x.packages[0].name = '*', x => delete x.packages[0].service]) {
      const broken = structuredClone(c.find(x => x.catalogue === 'packages')); change(broken);
      expect(() => validateCatalogue(broken)).toThrow();
    }
    const broken = structuredClone(c.find(x => x.catalogue === 'javascript'));
    broken.apis.find(x => x.capability === 'exec_net').matcher.argument.predicate = 'nonliteral';
    expect(() => validateCatalogue(broken)).toThrow();
    expect(matchCall({ callee_name: 'sendBeacon', receiver_text: 'navigator' }, { language: 'javascript', binding: { module: './local' } })).toEqual([]);
  });
  it('removes planted credentials, queries and fragments without retaining the raw URL', () => {
    expect(sanitiseUrl('https://alice:SECRET@example.com:8443/a/b?token=SECRET#SECRET')).toEqual({ url: 'https://example.com:8443/a/b', scheme: 'https', host: 'example.com', port: '8443', path: '/a/b', local: false });
    for (const value of ['bad SECRET', 'javascript:SECRET', 'https://[SECRET']) expect(sanitiseUrl(value)).toBeNull();
  });
  it('preserves an explicitly written default port', () => {
    expect(sanitiseUrl('https://user:secret@example.com:443/a?secret#secret')).toMatchObject({ url: 'https://example.com:443/a', port: '443' });
  });
  it.each(['localhost', 'LOCALHOST.', '127.0.0.1', '127.45.3.2', '[::1]', '[0:0:0:0:0:0:0:1]'])('marks %s local', host => {
    expect(sanitiseUrl(`http://${host}:8080/path?q=secret#secret`).local).toBe(true);
  });
  it.each(['localhost.evil.com', '128.0.0.1', 'example.com'])('does not mark %s local', host => expect(sanitiseUrl(`https://${host}`).local).toBe(false));
});
