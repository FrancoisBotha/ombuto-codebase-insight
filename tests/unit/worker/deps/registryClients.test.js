// DEPHL-005 (epic 8 FR-051, NFR-013, NFR-014): registry clients for npm,
// PyPI, Maven Central, NuGet, the Go module proxy and crates.io. Each client
// reads the latest version of a package and, per locked version, its licence,
// deprecation flag/message and publish date. Every client goes through the
// DEPHL-004 HTTP helper; every response comes from the mocked fixtures in
// tests/fixtures/registries/registryFixtures.js (no network access).
import { describe, it, expect } from 'vitest';
import { createHttpClient } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupRegistries, REGISTRIES } from '../../../../src/worker/deps/lookups/registries/index.js';
import { escapeGoPath } from '../../../../src/worker/deps/lookups/registries/goProxy.js';
import { REGISTRY_PACKAGES, fakeRegistryFetch } from '../../../fixtures/registries/registryFixtures.js';

const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

function setup(options = {}) {
  const reg = fakeRegistryFetch(options);
  const createHttp = () => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: options.timeoutMs ?? 1_000 });
  return { ...reg, createHttp };
}

async function lookup(ecosystem, options = {}) {
  const s = setup(options);
  const packages = REGISTRY_PACKAGES.filter((p) => p.ecosystem === ecosystem);
  const out = await lookupRegistries(packages, { createHttp: s.createHttp });
  const latest = Object.fromEntries(out.packages.map((p) => [p.package, p.latestVersion]));
  const versions = Object.fromEntries(out.versions.map((v) => [`${v.package}@${v.version}`, v]));
  return { ...s, out, latest, versions };
}

describe('registry clients', () => {
  it('covers all seven ecosystems with a named registry each (rubygems: rubygemsLookups.test.js)', () => {
    expect(Object.keys(REGISTRIES).sort()).toEqual(['crates', 'go', 'maven', 'npm', 'nuget', 'pypi', 'rubygems']);
    for (const r of Object.values(REGISTRIES)) expect(typeof r.name).toBe('string');
  });

  it('npm: latest from dist-tags; licence, deprecation and publish time per version', async () => {
    const { out, latest, versions } = await lookup('npm');
    expect(out.failed).toEqual([]);
    expect(out.errors).toEqual([]);
    expect(latest).toEqual({ lodash: '4.17.21', 'left-pad': '1.3.0', '@acme/untitled': '0.2.0' });
    expect(versions['lodash@4.17.20']).toEqual({
      ecosystem: 'npm',
      package: 'lodash',
      version: '4.17.20',
      license: 'MIT',
      isDeprecated: false,
      deprecationMsg: null,
      publishedAt: sec('2020-08-13T16:53:54.152Z'),
    });
    // Deprecated, with an object-style licence.
    expect(versions['left-pad@1.3.0']).toMatchObject({ license: 'WTFPL', isDeprecated: true, deprecationMsg: 'use String.prototype.padStart()' });
    // Missing licence.
    expect(versions['@acme/untitled@0.1.0']).toMatchObject({ license: null, isDeprecated: false, publishedAt: sec('2024-01-02T03:04:05.000Z') });
  });

  it('PyPI: latest from the project; licence, yanked flag and upload time from the release', async () => {
    const { out, latest, versions } = await lookup('pypi');
    expect(out.failed).toEqual([]);
    expect(latest).toEqual({ requests: '2.32.3', oldlib: '1.0.1' });
    expect(versions['requests@2.28.0']).toMatchObject({
      license: 'Apache 2.0',
      isDeprecated: false,
      deprecationMsg: null,
      publishedAt: sec('2022-06-09T14:44:42.000000Z'), // earliest file
    });
    // Yanked (PyPI's deprecation) and no licence anywhere.
    expect(versions['oldlib@1.0.0']).toMatchObject({ license: null, isDeprecated: true, deprecationMsg: 'Broken wheel' });
  });

  it('Maven Central: latest release from maven-metadata.xml; licence, relocation and Last-Modified from the pom', async () => {
    const { out, latest, versions } = await lookup('maven');
    expect(out.failed).toEqual([]);
    expect(latest).toEqual({ 'com.google.guava:guava': '33.0.0-jre', 'org.example:legacy': '1.0' });
    expect(versions['com.google.guava:guava@31.1-jre']).toMatchObject({
      license: 'Apache License, Version 2.0',
      isDeprecated: false,
      publishedAt: sec('Mon, 28 Feb 2022 21:10:00 GMT'),
    });
    // Relocated (Maven's deprecation), no licence and no Last-Modified header.
    expect(versions['org.example:legacy@1.0']).toMatchObject({
      license: null,
      isDeprecated: true,
      deprecationMsg: 'Moved to org.example:modern',
      publishedAt: null,
    });
  });

  it('NuGet: latest listed stable version; licence expression, deprecation and publish date per version', async () => {
    const { out, latest, versions } = await lookup('nuget');
    expect(out.failed).toEqual([]);
    expect(latest).toEqual({ 'Newtonsoft.Json': '13.0.3', 'Old.Package': '1.0.0' });
    expect(versions['Newtonsoft.Json@13.0.1']).toMatchObject({
      license: 'MIT',
      isDeprecated: false,
      deprecationMsg: null,
      publishedAt: sec('2021-03-22T20:00:00+00:00'),
    });
    // Deprecated, with only a licence URL (no SPDX expression).
    expect(versions['Old.Package@1.0.0']).toMatchObject({
      license: null,
      isDeprecated: true,
      deprecationMsg: 'Use New.Package instead',
      publishedAt: sec('2015-06-01T10:00:00+00:00'),
    });
  });

  it('Go proxy: latest from @latest; deprecation from the latest go.mod; publish time from .info; no licence', async () => {
    const { out, latest, versions } = await lookup('go');
    expect(out.failed).toEqual([]);
    expect(latest).toEqual({ 'github.com/pkg/errors': 'v0.9.1', 'github.com/BurntSushi/toml': 'v1.4.0' });
    expect(versions['github.com/pkg/errors@v0.9.1']).toMatchObject({
      license: null,
      isDeprecated: true,
      deprecationMsg: 'use the standard library errors package.',
      publishedAt: sec('2020-01-14T19:47:44Z'),
    });
    expect(versions['github.com/BurntSushi/toml@v1.3.2']).toMatchObject({
      license: null,
      isDeprecated: false,
      deprecationMsg: null,
      publishedAt: sec('2023-05-31T00:00:00Z'),
    });
  });

  it('Go proxy: module paths are case-escaped as the proxy protocol requires', () => {
    expect(escapeGoPath('github.com/BurntSushi/toml')).toBe('github.com/!burnt!sushi/toml');
    expect(escapeGoPath('golang.org/x/text')).toBe('golang.org/x/text');
  });

  it('crates.io: latest stable; licence, yanked flag and creation time, asking for a version missing from the list', async () => {
    const { out, latest, versions, calls } = await lookup('crates');
    expect(out.failed).toEqual([]);
    expect(latest).toEqual({ serde: '1.0.215', failure: '0.1.8' });
    expect(versions['serde@1.0.193']).toMatchObject({
      license: 'MIT OR Apache-2.0',
      isDeprecated: false,
      publishedAt: sec('2023-11-20T21:43:09.000000+00:00'),
    });
    // Yanked, no licence, fetched on its own.
    expect(versions['failure@0.1.1']).toMatchObject({ license: null, isDeprecated: true, deprecationMsg: 'Yanked' });
    expect(calls.map((c) => c.url)).toContain('https://crates.io/api/v1/crates/failure/0.1.1');
  });

  it('asks each registry once per package, however many versions are locked', async () => {
    const s = setup();
    const out = await lookupRegistries(
      [
        { ecosystem: 'npm', package: 'lodash', version: '4.17.20' },
        { ecosystem: 'npm', package: 'lodash', version: '4.17.21' },
        { ecosystem: 'npm', package: 'lodash', version: '4.17.20' },
      ],
      { createHttp: s.createHttp },
    );
    expect(s.calls.map((c) => c.url)).toEqual(['https://registry.npmjs.org/lodash']);
    expect(out.versions.map((v) => v.version).sort()).toEqual(['4.17.20', '4.17.21']);
    expect(out.packages).toEqual([{ ecosystem: 'npm', package: 'lodash', latestVersion: '4.17.21' }]);
  });

  it('a version the registry does not list stays unchecked; the package latest is still stored', async () => {
    const s = setup();
    const out = await lookupRegistries([{ ecosystem: 'npm', package: 'lodash', version: '9.9.9' }], { createHttp: s.createHttp });
    expect(out.versions).toEqual([]);
    expect(out.failed).toEqual([{ ecosystem: 'npm', package: 'lodash', version: '9.9.9' }]);
    expect(out.packages).toEqual([{ ecosystem: 'npm', package: 'lodash', latestVersion: '4.17.21' }]);
    expect(out.errors.join(' ')).toMatch(/npm registry/);
  });

  it('a package unknown to its registry (404) stays unchecked without stopping the other packages', async () => {
    const s = setup();
    const out = await lookupRegistries(
      [
        { ecosystem: 'npm', package: 'private-thing', version: '1.0.0' },
        { ecosystem: 'npm', package: 'lodash', version: '4.17.20' },
      ],
      { createHttp: s.createHttp },
    );
    expect(out.failed).toEqual([{ ecosystem: 'npm', package: 'private-thing', version: '1.0.0' }]);
    expect(out.versions.map((v) => v.package)).toEqual(['lodash']);
    expect(out.errors.join(' ')).toMatch(/npm registry.*404/);
  });

  it('NFR-014: a registry that errors leaves only its own packages unchecked; the error names the registry', async () => {
    const { out } = await (async () => {
      const s = setup({ fail: (url) => (url.host === 'pypi.org' ? new Response('down', { status: 503 }) : null) });
      return { out: await lookupRegistries(REGISTRY_PACKAGES, { createHttp: s.createHttp }) };
    })();
    expect(out.failed.map((p) => p.package).sort()).toEqual(['oldlib', 'requests']);
    expect(out.failed.every((p) => p.ecosystem === 'pypi')).toBe(true);
    expect(out.errors).toHaveLength(1);
    expect(out.errors[0]).toMatch(/^PyPI: .*503/);
    // Everything else was looked up.
    expect(new Set(out.versions.map((v) => v.ecosystem))).toEqual(new Set(['npm', 'maven', 'nuget', 'go', 'crates']));
  });

  it('NFR-014: a network error stops that registry after the first request; others carry on', async () => {
    const s = setup({
      fail: (url) => (url.host === 'registry.npmjs.org' ? new TypeError('fetch failed') : null),
    });
    const out = await lookupRegistries(REGISTRY_PACKAGES, { createHttp: s.createHttp });
    expect(s.calls.filter((c) => c.url.startsWith('https://registry.npmjs.org/'))).toHaveLength(1);
    expect(out.failed.filter((p) => p.ecosystem === 'npm')).toHaveLength(3);
    expect(out.failed.filter((p) => p.ecosystem !== 'npm')).toEqual([]);
    expect(out.errors.join(' ')).toMatch(/npm registry: network error/);
  });

  it('NFR-014: a registry that times out leaves its packages unchecked and says it timed out', async () => {
    const s = setup({ fail: (url) => (url.host === 'crates.io' ? 'hang' : null), timeoutMs: 20 });
    const out = await lookupRegistries(REGISTRY_PACKAGES, { createHttp: s.createHttp });
    expect(out.failed.map((p) => p.package).sort()).toEqual(['failure', 'serde']);
    expect(out.errors).toEqual([expect.stringMatching(/^crates\.io: .*timed out/)]);
    expect(out.versions.some((v) => v.ecosystem === 'npm')).toBe(true);
  });

  it('stops a registry that runs past its time budget and reports the rest unchecked', async () => {
    const s = setup();
    let t = 0;
    const out = await lookupRegistries(
      [
        { ecosystem: 'npm', package: 'lodash', version: '4.17.20' },
        { ecosystem: 'npm', package: 'left-pad', version: '1.3.0' },
      ],
      {
        createHttp: s.createHttp,
        budgetMs: 1_000,
        now: () => {
          const v = t;
          t += 600;
          return v;
        },
      },
    );
    expect(out.versions.map((v) => v.package)).toEqual(['lodash']);
    expect(out.failed).toEqual([{ ecosystem: 'npm', package: 'left-pad', version: '1.3.0' }]);
    expect(out.errors.join(' ')).toMatch(/npm registry: .*time budget/);
  });

  it('never sends packages from an ecosystem it has no registry for', async () => {
    const s = setup();
    const out = await lookupRegistries([{ ecosystem: 'mystery', package: 'x', version: '1' }], { createHttp: s.createHttp });
    expect(s.fetch).not.toHaveBeenCalled();
    expect(out.failed).toEqual([{ ecosystem: 'mystery', package: 'x', version: '1' }]);
  });

  it('crates.io gets its own one-request-a-second rate limit; the others share the helper default', () => {
    expect(REGISTRIES.crates.minIntervalMs).toBe(1_000);
    for (const id of ['npm', 'pypi', 'maven', 'nuget', 'go', 'rubygems']) expect(REGISTRIES[id].minIntervalMs).toBeUndefined();
  });
});
