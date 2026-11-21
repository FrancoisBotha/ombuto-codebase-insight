// DEPHL-004 (epic 8 FR-050, NFR-013, NFR-014): the OSV.dev batch advisory
// client. Sends querybatch requests carrying only ecosystem, package name and
// version, fetches each new advisory's details, normalises severity to
// low | moderate | high | critical and keeps the affected ranges. Every
// network call goes to a stubbed fetch.
import { describe, it, expect, vi } from 'vitest';
import { createHttpClient, LOOKUP_USER_AGENT } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupRegistries } from '../../../../src/worker/deps/lookups/registries/index.js';
import { REGISTRY_PACKAGES, EXPECTED_REGISTRY_URLS, fakeRegistryFetch } from '../../../fixtures/registries/registryFixtures.js';
import {
  lookupAdvisories,
  normaliseSeverity,
  cvss3BaseScore,
  OSV_QUERYBATCH_URL,
  OSV_VULN_URL,
  OSV_ECOSYSTEMS,
} from '../../../../src/worker/deps/lookups/osvClient.js';

const CRITICAL_VECTOR = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'; // 9.8
const MODERATE_VECTOR = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:L/I:L/A:N'; // 5.4

const VULNS = {
  'GHSA-crit-0001': {
    id: 'GHSA-crit-0001',
    summary: 'Prototype pollution in lodash',
    published: '2021-02-15T00:00:00Z',
    severity: [{ type: 'CVSS_V3', score: CRITICAL_VECTOR }],
    database_specific: { severity: 'CRITICAL' },
    affected: [
      {
        package: { ecosystem: 'npm', name: 'lodash' },
        ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
      },
      { package: { ecosystem: 'npm', name: 'lodash-es' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] },
    ],
  },
  'GHSA-mod-0002': {
    id: 'GHSA-mod-0002',
    summary: 'ReDoS in lodash',
    published: '2020-07-01T00:00:00Z',
    database_specific: { severity: 'MODERATE' },
    affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '4.0.0' }, { fixed: '4.17.21' }] }] }],
  },
  'PYSEC-2023-1': {
    id: 'PYSEC-2023-1',
    details: 'Requests leaks Proxy-Authorization headers',
    published: '2023-05-22T20:15:09Z',
    severity: [{ type: 'CVSS_V3', score: MODERATE_VECTOR }],
    affected: [{ package: { ecosystem: 'PyPI', name: 'requests' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.3.0' }, { fixed: '2.31.0' }] }] }],
  },
};

// Which advisory ids OSV returns for each "ecosystem|name|version".
const MATCHES = {
  'npm|lodash|4.17.20': ['GHSA-crit-0001', 'GHSA-mod-0002'],
  'PyPI|requests|2.28.0': ['PYSEC-2023-1'],
};

/** A stub OSV.dev: records every call and answers querybatch and vulns/{id}. */
function fakeOsv({ failQuery = null, failVuln = null } = {}) {
  const calls = [];
  const fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ?? null });
    if (String(url) === OSV_QUERYBATCH_URL) {
      if (failQuery) return failQuery();
      const { queries } = JSON.parse(init.body);
      const results = queries.map((q) => {
        const ids = MATCHES[`${q.package.ecosystem}|${q.package.name}|${q.version}`] ?? [];
        return ids.length ? { vulns: ids.map((id) => ({ id, modified: '2024-01-01T00:00:00Z' })) } : {};
      });
      return new Response(JSON.stringify({ results }), { status: 200 });
    }
    const id = decodeURIComponent(String(url).slice(OSV_VULN_URL.length));
    if (failVuln && failVuln(id)) return new Response('boom', { status: 500 });
    if (!VULNS[id]) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(VULNS[id]), { status: 200 });
  });
  return { fetch, calls, http: createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 1_000 }) };
}

// Packages as the stage hands them over, with extra local fields that must
// never leave the machine.
const PACKAGES = [
  { ecosystem: 'npm', package: 'lodash', version: '4.17.20', lockfilePath: 'web/package-lock.json', blobSha: 'f'.repeat(40) },
  { ecosystem: 'npm', package: 'left-pad', version: '1.3.0', lockfilePath: 'web/package-lock.json', repoPath: 'C:/secret/repo' },
  { ecosystem: 'pypi', package: 'requests', version: '2.28.0', isDirect: true },
  { ecosystem: 'crates', package: 'serde', version: '1.0.193' },
];

describe('OSV.dev batch advisory client', () => {
  it('maps the stage ecosystems to OSV ecosystem names', () => {
    expect(OSV_ECOSYSTEMS).toMatchObject({ npm: 'npm', pypi: 'PyPI', maven: 'Maven', nuget: 'NuGet', go: 'Go', crates: 'crates.io', rubygems: 'RubyGems' });
  });

  it('NFR-013: every outbound request URL and payload carries only ecosystem, package name and version', async () => {
    const osv = fakeOsv();
    await lookupAdvisories(PACKAGES, { http: osv.http });
    expect(osv.calls.length).toBeGreaterThan(0);

    const returnedIds = new Set(Object.values(MATCHES).flat());
    let batches = 0;
    for (const call of osv.calls) {
      const url = new URL(call.url);
      expect(url.protocol).toBe('https:');
      expect(url.host).toBe('api.osv.dev');
      expect(url.search).toBe('');
      expect(url.hash).toBe('');
      expect(url.username + url.password).toBe('');
      if (call.url === OSV_QUERYBATCH_URL) {
        batches++;
        expect(call.method).toBe('POST');
        const payload = JSON.parse(call.body);
        expect(Object.keys(payload)).toEqual(['queries']);
        for (const q of payload.queries) {
          expect(Object.keys(q).sort()).toEqual(['package', 'version']);
          expect(Object.keys(q.package).sort()).toEqual(['ecosystem', 'name']);
          expect(typeof q.version).toBe('string');
        }
        expect(call.body).not.toMatch(/lockfile|blob|repo|secret|package-lock|isDirect|ffff/i);
      } else {
        // Advisory details: the URL holds only an advisory id OSV itself returned.
        expect(call.method).toBe('GET');
        expect(call.body).toBeNull();
        expect(call.url.startsWith(OSV_VULN_URL)).toBe(true);
        expect(returnedIds.has(decodeURIComponent(call.url.slice(OSV_VULN_URL.length)))).toBe(true);
      }
    }
    expect(batches).toBe(1);
    const sent = JSON.parse(osv.calls[0].body).queries;
    expect(sent).toEqual([
      { package: { ecosystem: 'npm', name: 'lodash' }, version: '4.17.20' },
      { package: { ecosystem: 'npm', name: 'left-pad' }, version: '1.3.0' },
      { package: { ecosystem: 'PyPI', name: 'requests' }, version: '2.28.0' },
      { package: { ecosystem: 'crates.io', name: 'serde' }, version: '1.0.193' },
    ]);
  });

  it('returns per-version advisory ids and one advisory per id with normalised severity and affected ranges', async () => {
    const osv = fakeOsv();
    const out = await lookupAdvisories(PACKAGES, { http: osv.http });
    expect(out.failed).toEqual([]);
    expect(out.errors).toEqual([]);
    const byKey = Object.fromEntries(out.results.map((r) => [`${r.ecosystem}|${r.package}|${r.version}`, r.advisoryIds]));
    expect(byKey).toEqual({
      'npm|lodash|4.17.20': ['GHSA-crit-0001', 'GHSA-mod-0002'],
      'npm|left-pad|1.3.0': [],
      'pypi|requests|2.28.0': ['PYSEC-2023-1'],
      'crates|serde|1.0.193': [],
    });

    const adv = Object.fromEntries(out.advisories.map((a) => [a.id, a]));
    expect(Object.keys(adv).sort()).toEqual(['GHSA-crit-0001', 'GHSA-mod-0002', 'PYSEC-2023-1']);
    expect(adv['GHSA-crit-0001']).toMatchObject({ ecosystem: 'npm', package: 'lodash', severity: 'critical', cvssScore: 9.8, summary: 'Prototype pollution in lodash' });
    expect(adv['GHSA-crit-0001'].publishedAt).toBe(Date.parse('2021-02-15T00:00:00Z') / 1000);
    // Affected ranges for the queried package only, as JSON-safe data.
    expect(adv['GHSA-crit-0001'].affected).toEqual([
      { package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] },
    ]);
    expect(adv['GHSA-mod-0002']).toMatchObject({ severity: 'moderate', cvssScore: null });
    expect(adv['PYSEC-2023-1']).toMatchObject({ ecosystem: 'pypi', package: 'requests', severity: 'moderate', cvssScore: 5.4 });
    expect(adv['PYSEC-2023-1'].summary).toMatch(/Proxy-Authorization/);
  });

  it('does not re-fetch details for advisory ids it already has', async () => {
    const osv = fakeOsv();
    const out = await lookupAdvisories(PACKAGES, { http: osv.http, knownAdvisoryIds: ['GHSA-crit-0001', 'GHSA-mod-0002'] });
    const detailUrls = osv.calls.filter((c) => c.url !== OSV_QUERYBATCH_URL).map((c) => c.url);
    expect(detailUrls).toEqual([`${OSV_VULN_URL}PYSEC-2023-1`]);
    expect(out.advisories.map((a) => a.id)).toEqual(['PYSEC-2023-1']);
    expect(out.results.find((r) => r.package === 'lodash').advisoryIds).toEqual(['GHSA-crit-0001', 'GHSA-mod-0002']);
  });

  it('splits large inputs into batches of batchSize', async () => {
    const osv = fakeOsv();
    const many = Array.from({ length: 5 }, (_, i) => ({ ecosystem: 'npm', package: `p${i}`, version: '1.0.0' }));
    const out = await lookupAdvisories(many, { http: osv.http, batchSize: 2 });
    const batches = osv.calls.filter((c) => c.url === OSV_QUERYBATCH_URL).map((c) => JSON.parse(c.body).queries.length);
    expect(batches).toEqual([2, 2, 1]);
    expect(out.results).toHaveLength(5);
  });

  it('NFR-014: a network failure never throws; every package is reported failed with the reason', async () => {
    const osv = fakeOsv({
      failQuery: () => {
        throw new TypeError('fetch failed');
      },
    });
    const out = await lookupAdvisories(PACKAGES, { http: osv.http });
    expect(out.results).toEqual([]);
    expect(out.failed.map((p) => p.package).sort()).toEqual(['left-pad', 'lodash', 'requests', 'serde']);
    expect(out.failed[0]).toEqual({ ecosystem: 'npm', package: 'lodash', version: '4.17.20' });
    expect(out.errors.join(' ')).toMatch(/network|fetch failed/i);
  });

  it('NFR-014: a non-2xx querybatch response marks that batch failed with the status', async () => {
    const osv = fakeOsv({ failQuery: () => new Response('busy', { status: 429 }) });
    const out = await lookupAdvisories(PACKAGES, { http: osv.http });
    expect(out.failed).toHaveLength(4);
    expect(out.errors.join(' ')).toContain('429');
  });

  it('NFR-014: a timeout is reported as a timeout', async () => {
    const fetch = vi.fn((url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))));
    const http = createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 15 });
    const out = await lookupAdvisories(PACKAGES, { http });
    expect(out.failed).toHaveLength(4);
    expect(out.errors.join(' ')).toMatch(/timed out/i);
  });

  it('a failed advisory-details request leaves only the packages that need it unchecked', async () => {
    const osv = fakeOsv({ failVuln: (id) => id === 'PYSEC-2023-1' });
    const out = await lookupAdvisories(PACKAGES, { http: osv.http });
    expect(out.failed).toEqual([{ ecosystem: 'pypi', package: 'requests', version: '2.28.0' }]);
    expect(out.results.map((r) => r.package).sort()).toEqual(['left-pad', 'lodash', 'serde']);
    expect(out.advisories.map((a) => a.id).sort()).toEqual(['GHSA-crit-0001', 'GHSA-mod-0002']);
    expect(out.errors.join(' ')).toContain('500');
  });

  it('skips packages from ecosystems OSV does not know without sending them', async () => {
    const osv = fakeOsv();
    const out = await lookupAdvisories([{ ecosystem: 'mystery', package: 'x', version: '1' }], { http: osv.http });
    expect(osv.fetch).not.toHaveBeenCalled();
    expect(out.failed).toEqual([{ ecosystem: 'mystery', package: 'x', version: '1' }]);
  });
});

describe('severity normalisation', () => {
  it('computes CVSS v3 base scores', () => {
    expect(cvss3BaseScore(CRITICAL_VECTOR)).toBe(9.8);
    expect(cvss3BaseScore(MODERATE_VECTOR)).toBe(5.4);
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H')).toBe(10);
    expect(cvss3BaseScore('CVSS:3.0/AV:L/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N')).toBe(1.8);
    expect(cvss3BaseScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N')).toBe(0);
    expect(cvss3BaseScore('not a vector')).toBeNull();
  });

  it('maps every OSV severity form to low | moderate | high | critical', () => {
    expect(normaliseSeverity({ severity: [{ type: 'CVSS_V3', score: CRITICAL_VECTOR }] })).toEqual({ severity: 'critical', cvssScore: 9.8 });
    expect(normaliseSeverity({ severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:H/A:N' }] }).severity).toBe('high');
    expect(normaliseSeverity({ severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:L/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N' }] }).severity).toBe('low');
    expect(normaliseSeverity({ database_specific: { severity: 'MODERATE' } })).toEqual({ severity: 'moderate', cvssScore: null });
    expect(normaliseSeverity({ database_specific: { severity: 'Medium' } }).severity).toBe('moderate');
    expect(normaliseSeverity({ database_specific: { severity: 'IMPORTANT' } }).severity).toBe('high');
    expect(normaliseSeverity({ affected: [{ ecosystem_specific: { severity: 'LOW' } }] }).severity).toBe('low');
    expect(normaliseSeverity({ severity: [{ type: 'CVSS_V4', score: '7.5' }] })).toEqual({ severity: 'high', cvssScore: 7.5 });
    expect(normaliseSeverity({})).toEqual({ severity: null, cvssScore: null });
    expect(normaliseSeverity({ database_specific: { severity: 'bogus' } })).toEqual({ severity: null, cvssScore: null });
  });
});

// DEPHL-005: the same NFR-013 payload check, extended to every registry
// request the six registry clients make (npm, PyPI, Maven Central, NuGet, Go
// proxy, crates.io), all against mocked responses.
describe('NFR-013: registry request payloads', () => {
  const REGISTRY_HOSTS = ['registry.npmjs.org', 'pypi.org', 'repo1.maven.org', 'api.nuget.org', 'proxy.golang.org', 'crates.io'];

  it('every registry request is a bare GET whose URL carries only the package name and version', async () => {
    const reg = fakeRegistryFetch();
    const out = await lookupRegistries(REGISTRY_PACKAGES, {
      createHttp: () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: 1_000 }),
    });
    expect(out.failed).toEqual([]);

    // Exactly the expected requests: one or more per registry, nothing else.
    expect(reg.calls.map((c) => c.url).sort()).toEqual([...EXPECTED_REGISTRY_URLS].sort());
    expect(new Set(reg.calls.map((c) => new URL(c.url).host))).toEqual(new Set(REGISTRY_HOSTS));

    // Every word in a request path is fixed API vocabulary, part of a
    // package's own name, or a version: locked, or one the registry itself
    // returned (the latest, a NuGet page bound).
    const words = (s) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const allowed = new Set(
      words('api v1 crates pypi json maven2 v3 registration5-gz-semver2 index page maven-metadata.xml @latest @v pom mod info'),
    );
    for (const p of REGISTRY_PACKAGES) for (const w of words(`${p.package} ${p.version}`)) allowed.add(w);
    for (const p of out.packages) for (const w of words(p.latestVersion ?? '')) allowed.add(w);
    // The Go proxy's case-escaping splits BurntSushi into !burnt!sushi.
    allowed.add('burnt').add('sushi');

    for (const call of reg.calls) {
      const url = new URL(call.url);
      expect(url.protocol).toBe('https:');
      expect(REGISTRY_HOSTS).toContain(url.host);
      expect(url.search).toBe('');
      expect(url.hash).toBe('');
      expect(url.username + url.password).toBe('');
      expect(call.method).toBe('GET');
      expect(call.body).toBeNull();
      expect([...call.headers.keys()].sort()).toEqual(['accept', 'user-agent']);
      expect(call.headers.get('user-agent')).toBe(LOOKUP_USER_AGENT);
      expect(call.url).not.toMatch(/lockfile|blob|repo|secret|package-lock|isDirect|ffff/i);
      for (const w of words(decodeURIComponent(url.pathname))) {
        expect(allowed.has(w), `unexpected "${w}" in ${call.url}`).toBe(true);
      }
    }
  });
});
