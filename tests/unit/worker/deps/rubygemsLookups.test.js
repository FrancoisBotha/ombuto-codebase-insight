// RUBY-009 (epic 30 FR-183): online lookups for Gemfile.lock gems.
// - The rubygems.org client reads the latest version, licences and yanked
//   status through the shared lookup HTTP helper, and is registered for the
//   `rubygems` ecosystem.
// - OSV queries for rubygems dependencies use the ecosystem name RubyGems.
// - With lookups on, the Dependencies screen shows a gem's advisories, latest
//   version, licence and yanked flag; with lookups off nothing is sent.
// Every response is recorded (tests/fixtures/registries/rubygemsFixtures.js);
// no real network call is made anywhere in this file.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHttpClient, LOOKUP_USER_AGENT } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupRegistries, REGISTRIES } from '../../../../src/worker/deps/lookups/registries/index.js';
import * as rubygems from '../../../../src/worker/deps/lookups/registries/rubygems.js';
import { lookupAdvisories, OSV_ECOSYSTEMS, OSV_QUERYBATCH_URL, OSV_VULN_URL } from '../../../../src/worker/deps/lookups/osvClient.js';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { createDepsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import { getDependencies } from '../../../../src/main/queries/dependencyQueries.js';
import { fakeRegistryFetch } from '../../../fixtures/registries/registryFixtures.js';
import {
  RUBYGEMS_PACKAGES,
  RUBYGEMS_RESPONSES,
  OSV_NOKOGIRI_ADVISORY,
  osvRubyGemsResponse,
} from '../../../fixtures/registries/rubygemsFixtures.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const sec = (iso) => Math.floor(Date.parse(iso) / 1000);

function setup(options = {}) {
  const reg = fakeRegistryFetch({ responses: RUBYGEMS_RESPONSES, ...options });
  const createHttp = vi.fn(() => createHttpClient({ fetch: reg.fetch, minIntervalMs: 0, timeoutMs: options.timeoutMs ?? 1_000 }));
  return { ...reg, createHttp };
}

async function lookupGems(packages = RUBYGEMS_PACKAGES, options = {}) {
  const s = setup(options);
  const out = await lookupRegistries(packages, { createHttp: s.createHttp });
  const latest = Object.fromEntries(out.packages.map((p) => [p.package, p.latestVersion]));
  const versions = Object.fromEntries(out.versions.map((v) => [`${v.package}@${v.version}`, v]));
  return { ...s, out, latest, versions };
}

describe('rubygems.org registry client', () => {
  it('is registered for the rubygems ecosystem as rubygems.org', () => {
    expect(REGISTRIES.rubygems).toMatchObject({ id: 'rubygems', name: 'rubygems.org', lookup: rubygems.lookup });
  });

  it('goes through the shared lookup HTTP helper (generic User-Agent, one helper for the registry)', async () => {
    const { calls, createHttp } = await lookupGems([RUBYGEMS_PACKAGES[0]]);
    expect(createHttp).toHaveBeenCalledTimes(1);
    expect(createHttp.mock.calls[0][0]).toBe(REGISTRIES.rubygems);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://rubygems.org/api/v1/versions/rake.json');
    expect(calls[0].headers.get('user-agent')).toBe(LOOKUP_USER_AGENT);
  });

  it('reads the latest stable version, licence and publish date of a listed version', async () => {
    const { out, latest, versions } = await lookupGems();
    expect(latest.rake).toBe('13.2.1');
    expect(versions['rake@13.1.0']).toEqual({
      ecosystem: 'rubygems',
      package: 'rake',
      version: '13.1.0',
      license: 'MIT',
      isDeprecated: false,
      deprecationMsg: null,
      publishedAt: sec('2023-10-30T01:41:43.006Z'),
    });
    expect(out.packages.every((p) => p.ecosystem === 'rubygems')).toBe(true);
  });

  it('skips prereleases for the latest version and reads the ruby-platform variant of a version', async () => {
    const { latest, versions } = await lookupGems();
    expect(latest.nokogiri).toBe('1.16.7');
    expect(versions['nokogiri@1.15.5']).toMatchObject({ license: 'MIT', isDeprecated: false, publishedAt: sec('2023-11-17T17:20:01.123Z') });
  });

  it('joins several licences into one expression', async () => {
    const { versions } = await lookupGems();
    expect(versions['racc@1.7.3']).toMatchObject({ license: 'Ruby OR BSD-2-Clause', isDeprecated: false });
  });

  it('a yanked version (gone from the list, 404 on its version endpoint) is flagged yanked', async () => {
    const { latest, versions, calls } = await lookupGems();
    expect(latest['rest-client']).toBe('2.1.0');
    expect(versions['rest-client@1.6.13']).toMatchObject({ license: null, isDeprecated: true, deprecationMsg: 'Yanked', publishedAt: null });
    expect(calls.map((c) => c.url)).toContain('https://rubygems.org/api/v2/rubygems/rest-client/versions/1.6.13.json');
  });

  it('a version the version endpoint reports as yanked is flagged yanked with its licence', async () => {
    const responses = {
      ...RUBYGEMS_RESPONSES,
      'https://rubygems.org/api/v2/rubygems/bcrypt/versions/3.1.19.json': {
        json: { number: '3.1.19', platform: 'ruby', yanked: true, licenses: ['MIT'], created_at: '2023-05-18T08:00:00.000Z' },
      },
    };
    const { versions } = await lookupGems([RUBYGEMS_PACKAGES[4]], { responses });
    expect(versions['bcrypt@3.1.19']).toMatchObject({ license: 'MIT', isDeprecated: true, deprecationMsg: 'Yanked' });
  });

  it('a version missing from the list but on the version endpoint is read from there', async () => {
    const { latest, versions } = await lookupGems();
    expect(latest.bcrypt).toBe('3.1.20');
    expect(versions['bcrypt@3.1.19']).toMatchObject({ license: 'MIT', isDeprecated: false, publishedAt: sec('2023-05-18T08:00:00.000Z') });
  });

  it('a gem rubygems.org does not have (404) stays unchecked without stopping the other gems', async () => {
    const { out, calls } = await lookupGems();
    expect(out.failed).toEqual([{ ecosystem: 'rubygems', package: 'private_gem', version: '1.0.0' }]);
    expect(out.packages.map((p) => p.package)).not.toContain('private_gem');
    expect(out.errors).toEqual([expect.stringMatching(/^rubygems\.org: .*404/)]);
    expect(calls.filter((c) => c.url.includes('private_gem'))).toHaveLength(1);
    expect(out.versions.map((v) => v.package).sort()).toEqual(['bcrypt', 'nokogiri', 'racc', 'rake', 'rest-client']);
  });

  it('NFR-014: rubygems.org down leaves only the gems unchecked; the error names rubygems.org', async () => {
    const s = setup({ fail: (url) => (url.host === 'rubygems.org' ? new Response('down', { status: 503 }) : null) });
    const out = await lookupRegistries(RUBYGEMS_PACKAGES, { createHttp: s.createHttp });
    expect(s.calls).toHaveLength(1);
    expect(out.failed).toHaveLength(RUBYGEMS_PACKAGES.length);
    expect(out.errors).toEqual([expect.stringMatching(/^rubygems\.org: .*503/)]);
  });

  it('NFR-013: request URLs carry only the gem name and a version, percent-encoded', async () => {
    const s = setup();
    await lookupRegistries([{ ecosystem: 'rubygems', package: 'evil/../x?y', version: '1.0#z', path: '/secret/Gemfile.lock' }], {
      createHttp: s.createHttp,
    });
    expect(s.calls.map((c) => c.url)).toEqual(['https://rubygems.org/api/v1/versions/evil%2F..%2Fx%3Fy.json']);
    expect(s.calls.every((c) => !c.url.includes('secret'))).toBe(true);
  });
});

describe('OSV: RubyGems ecosystem', () => {
  it('maps rubygems to the OSV ecosystem RubyGems', () => {
    expect(OSV_ECOSYSTEMS.rubygems).toBe('RubyGems');
  });

  it('sends rubygems dependencies to OSV with ecosystem RubyGems and reads their advisories', async () => {
    const reg = fakeRegistryFetch({ responses: { [`${OSV_VULN_URL}${OSV_NOKOGIRI_ADVISORY.id}`]: { json: OSV_NOKOGIRI_ADVISORY } } });
    const fetch = vi.fn(async (url, init = {}) => {
      if (String(url) === OSV_QUERYBATCH_URL) {
        reg.calls.push({ url: String(url), method: init.method, body: init.body });
        return new Response(JSON.stringify(osvRubyGemsResponse(JSON.parse(init.body))), { status: 200 });
      }
      return reg.fetch(url, init);
    });
    const http = createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 1_000 });
    const packages = [
      { ecosystem: 'rubygems', package: 'nokogiri', version: '1.15.5' },
      { ecosystem: 'rubygems', package: 'rake', version: '13.1.0' },
    ];
    const out = await lookupAdvisories(packages, { http });
    const sent = JSON.parse(reg.calls.find((c) => c.url === OSV_QUERYBATCH_URL).body);
    expect(sent.queries).toEqual([
      { package: { ecosystem: 'RubyGems', name: 'nokogiri' }, version: '1.15.5' },
      { package: { ecosystem: 'RubyGems', name: 'rake' }, version: '13.1.0' },
    ]);
    expect(out.failed).toEqual([]);
    expect(out.results).toEqual([
      { ...packages[0], advisoryIds: [OSV_NOKOGIRI_ADVISORY.id] },
      { ...packages[1], advisoryIds: [] },
    ]);
    expect(out.advisories).toEqual([expect.objectContaining({ id: OSV_NOKOGIRI_ADVISORY.id, ecosystem: 'rubygems', package: 'nokogiri', severity: 'moderate' })]);
  });
});

// ---- deps_secrets stage on a Gemfile.lock ----------------------------------

const NOW = 1_800_000_000;
const GEMFILE_LOCK = `GEM
  remote: https://rubygems.org/
  specs:
    nokogiri (1.15.5)
      racc (~> 1.4)
    nokogiri (1.15.5-arm64-darwin)
      racc (~> 1.4)
    racc (1.7.3)
    rake (13.1.0)
    rest-client (1.6.13)

PLATFORMS
  arm64-darwin
  ruby

DEPENDENCIES
  nokogiri
  rake
  rest-client

BUNDLED WITH
   2.4.22
`;
const FILES = [
  { path: 'Gemfile', content: 'source "https://rubygems.org"\ngem "nokogiri"\ngem "rake"\ngem "rest-client"\n' },
  { path: 'Gemfile.lock', content: GEMFILE_LOCK },
];
const GEMS = [
  { ecosystem: 'rubygems', package: 'nokogiri', version: '1.15.5' },
  { ecosystem: 'rubygems', package: 'racc', version: '1.7.3' },
  { ecosystem: 'rubygems', package: 'rake', version: '13.1.0' },
  { ecosystem: 'rubygems', package: 'rest-client', version: '1.6.13' },
];

/** Every rubygems.org and OSV.dev response, recorded; records each request. */
function recordedNetwork() {
  const reg = fakeRegistryFetch({ responses: { ...RUBYGEMS_RESPONSES, [`${OSV_VULN_URL}${OSV_NOKOGIRI_ADVISORY.id}`]: { json: OSV_NOKOGIRI_ADVISORY } } });
  const fetch = vi.fn(async (url, init = {}) => {
    if (String(url) === OSV_QUERYBATCH_URL) return new Response(JSON.stringify(osvRubyGemsResponse(JSON.parse(init.body))), { status: 200 });
    return reg.fetch(url, init);
  });
  const http = () => createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 1_000 });
  return { fetch, http };
}

describe('deps_secrets stage: Gemfile.lock gems with online lookups', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    t.cleanup();
  });

  const run = (stage, onlineLookups) =>
    runPipeline({
      db,
      stages: [stage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', onlineLookups },
    });

  it('lookups on: gems show OSV advisories, latest versions, licences and yanked status', async () => {
    const net = recordedNetwork();
    // The real clients, answered from recordings; the stage gets their outcome.
    const advisories = await lookupAdvisories(GEMS, { http: net.http() });
    const registries = await lookupRegistries(GEMS, { createHttp: net.http });
    const asked = { advisories: [], registries: [] };
    const stage = createDepsSecretsStage({
      lookupAdvisories: (packages) => (asked.advisories.push(packages), advisories),
      lookupRegistries: (packages) => (asked.registries.push(packages), registries),
      now: () => NOW,
    });

    const result = run(stage, true);
    expect(result.status).toBe('done');
    expect(asked.advisories).toEqual([GEMS]);
    // DEPCK-003: registry lookups go direct gems first; racc is transitive.
    expect(asked.registries).toEqual([[...GEMS.filter((g) => g.package !== 'racc'), GEMS.find((g) => g.package === 'racc')]]);

    const rows = Object.fromEntries(getDependencies(db, COMMIT_A).rows.map((r) => [r.package, r]));
    expect(Object.keys(rows).sort()).toEqual(['nokogiri', 'racc', 'rake', 'rest-client']);
    for (const r of Object.values(rows)) expect(r).toMatchObject({ ecosystem: 'rubygems', checkStatus: 'checked' });
    expect(rows.nokogiri).toMatchObject({ latestVersion: '1.16.7', license: 'MIT', isDeprecated: false, advisoryCount: 1, maxSeverity: 'moderate' });
    expect(rows.rake).toMatchObject({ latestVersion: '13.2.1', license: 'MIT', isDeprecated: false, advisoryCount: 0 });
    expect(rows.racc).toMatchObject({ latestVersion: '1.7.3', license: 'Ruby OR BSD-2-Clause', advisoryCount: 0 });
    expect(rows['rest-client']).toMatchObject({ latestVersion: '2.1.0', isDeprecated: true, advisoryCount: 0 });
    expect(db.prepare("SELECT deprecation_msg FROM raw_package_version WHERE package = 'rest-client'").get()).toEqual({ deprecation_msg: 'Yanked' });
  });

  it('lookups off: no rubygems.org or OSV request is made for the gems', () => {
    const fetch = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetch);
    const net = recordedNetwork();
    const lookupAdvisoriesFn = vi.fn(() => {
      throw new Error('OSV lookup must not be called');
    });
    const lookupRegistriesFn = vi.fn(() => {
      throw new Error('registry lookup must not be called');
    });
    const stage = createDepsSecretsStage({ lookupAdvisories: lookupAdvisoriesFn, lookupRegistries: lookupRegistriesFn, now: () => NOW });

    const result = run(stage, false);
    expect(result.status).toBe('done');
    expect(fetch).not.toHaveBeenCalled();
    expect(net.fetch).not.toHaveBeenCalled();
    expect(lookupAdvisoriesFn).not.toHaveBeenCalled();
    expect(lookupRegistriesFn).not.toHaveBeenCalled();
    expect(db.prepare('SELECT count(*) AS n FROM raw_advisory_query').get().n).toBe(0);
    expect(db.prepare('SELECT count(*) AS n FROM raw_package').get().n).toBe(0);
    const rows = getDependencies(db, COMMIT_A).rows;
    expect(rows.map((r) => r.package).sort()).toEqual(['nokogiri', 'racc', 'rake', 'rest-client']);
    expect(rows.every((r) => r.checkStatus === 'not_checked' && r.latestVersion === null && r.license === null)).toBe(true);
  });
});
