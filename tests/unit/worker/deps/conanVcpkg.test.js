// CCPP-009 (epic 53 FR-262): conan.lock (Conan 2) and vcpkg.json are read
// into raw_lockfile with ecosystems conan and vcpkg. Conan packages get OSV
// advisories under the OSV ecosystem ConanCenter; vcpkg has no OSV ecosystem,
// so it sends nothing. Neither has a registry client, so both are counted as
// not checked against the registry (epic 47), and a vcpkg port with no
// `overrides` entry is listed with no version.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseConanLock, conanReference, conanManifestNames } from '../../../../src/worker/deps/lockfiles/conanLock.js';
import { parseVcpkgManifest } from '../../../../src/worker/deps/lockfiles/vcpkgManifest.js';
import { LOCKFILE_FORMATS, defaultLockfileRegistry } from '../../../../src/worker/deps/lockfiles/index.js';
import { createHttpClient } from '../../../../src/worker/deps/lookups/httpClient.js';
import { lookupAdvisories, OSV_ECOSYSTEMS, OSV_QUERYBATCH_URL } from '../../../../src/worker/deps/lookups/osvClient.js';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { depsSecretsStage, createDepsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import { getDependencies, getDependencySummary, ecosystemLabel, ECOSYSTEM_LABELS } from '../../../../src/main/queries/dependencyQueries.js';
import { depRow, REGISTRY_NOT_CHECKED } from '../../../../src/renderer/lib/depsModel.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

// ---- conan.lock ------------------------------------------------------------

describe('parseConanLock: golden', () => {
  it('reads requires, build_requires and python_requires; [requires] and [tool_requires] of conanfile.txt are direct', () => {
    const entries = parseConanLock(read('conan/conan.lock'), {
      path: 'conan.lock',
      manifestText: read('conan/conanfile.txt'),
      manifestName: 'conanfile.txt',
    });
    expect(rows(entries)).toEqual([
      ['b2', '5.0.0', false, true], // build_requires
      ['base-recipe', '1.0.0', false, true], // python_requires, @user/channel dropped
      ['boost', '1.84.0', false, false],
      ['bzip2', '1.0.8', false, false],
      ['cmake', '3.28.1', true, true], // [tool_requires]
      ['fmt', '10.2.1', true, false], // fmt/[>=10 <11] in [requires]
      ['libbacktrace', 'cci.20210118', false, false],
      ['openssl', '3.2.1', true, false],
      ['zlib', '1.3.1', true, false], // in requires and build_requires: not dev
    ]);
  });

  it('takes direct packages from literal requires in conanfile.py (attributes and self.requires calls)', () => {
    const entries = parseConanLock(read('conan/py/conan.lock'), {
      path: 'conan.lock',
      manifestText: read('conan/py/conanfile.py'),
      manifestName: 'conanfile.py',
    });
    expect(rows(entries)).toEqual([
      ['catch2', '3.5.2', true, false], // self.test_requires('...')
      ['fmt', '10.2.1', false, false], // brought by spdlog
      ['ninja', '1.11.1', true, true], // tool_requires = "..."
      ['nlohmann_json', '3.11.3', true, false], // self.requires("...")
      ['spdlog', '1.13.0', true, false], // requires = (...) tuple
      ['zlib', '1.3.1', true, false],
    ]);
  });

  it('reads the direct names of conanfile.py without commented-out or computed references', () => {
    expect([...conanManifestNames(read('conan/py/conanfile.py'), 'conanfile.py')].sort()).toEqual([
      'catch2',
      'ninja',
      'nlohmann_json',
      'spdlog',
      'zlib',
    ]);
    expect([...conanManifestNames(read('conan/conanfile.txt'), 'conanfile.txt')].sort()).toEqual(['cmake', 'fmt', 'openssl', 'zlib']);
    expect([...conanManifestNames('requires = ["a/1.0", \'b/2.0@u/c\']\n', 'conanfile.py')].sort()).toEqual(['a', 'b']);
  });

  it('marks nothing direct when there is no conanfile', () => {
    const entries = parseConanLock(read('conan/conan.lock'), { path: 'conan.lock', manifestText: null });
    expect(entries.length).toBe(9);
    expect(entries.every((e) => e.isDirect === false)).toBe(true);
  });

  it('splits name/version@user/channel#rev%timestamp references', () => {
    expect(conanReference('zlib/1.3.1#f52e03ae3d251dec704634230cd806a2%1708593606.497')).toEqual({ name: 'zlib', version: '1.3.1' });
    expect(conanReference('base-recipe/1.0.0@mycompany/stable#2b3a%1709000000.0')).toEqual({ name: 'base-recipe', version: '1.0.0' });
    expect(conanReference('fmt/10.2.1')).toEqual({ name: 'fmt', version: '10.2.1' });
    expect(conanReference('nonsense')).toBeNull();
    expect(conanReference('')).toBeNull();
  });

  it('returns no entries for an empty lockfile and throws on a malformed or Conan 1 one', () => {
    expect(parseConanLock('{"version": "0.5", "requires": []}', { path: 'conan.lock', manifestText: null })).toEqual([]);
    expect(() => parseConanLock('not json', { path: 'conan.lock' })).toThrow(/conan\.lock/);
    expect(() => parseConanLock('[]', { path: 'conan.lock' })).toThrow(/conan\.lock/);
    expect(() => parseConanLock('{"version": "0.5", "requires": "zlib/1.0"}', { path: 'conan.lock' })).toThrow(/conan\.lock/);
    expect(() => parseConanLock('{"graph_lock": {"nodes": {}}, "version": "0.4"}', { path: 'conan.lock' })).toThrow(/Conan 1/);
  });
});

// ---- vcpkg.json ------------------------------------------------------------

describe('parseVcpkgManifest: golden', () => {
  it('lists every dependency as direct; overrides give the version, a port without one has no version', () => {
    expect(rows(parseVcpkgManifest(read('vcpkg/vcpkg.json'), { path: 'vcpkg.json', manifestText: null }))).toEqual([
      ['boost-asio', '', true, false], // version>= is a minimum, not the version used
      ['fmt', '10.1.1', true, false],
      ['openssl', '3.2.0', true, false], // version-string
      ['vcpkg-cmake', '', true, true], // host tool
      ['zlib', '1.3#1', true, false], // port-version
      // libpng is only an override, not a dependency: not listed
    ]);
  });

  it('returns no entries without dependencies and throws on malformed JSON', () => {
    expect(parseVcpkgManifest('{"name": "x"}', { path: 'vcpkg.json' })).toEqual([]);
    expect(() => parseVcpkgManifest('{', { path: 'vcpkg.json' })).toThrow(/vcpkg\.json/);
    expect(() => parseVcpkgManifest('[]', { path: 'vcpkg.json' })).toThrow(/vcpkg\.json/);
    expect(() => parseVcpkgManifest('{"dependencies": "fmt"}', { path: 'vcpkg.json' })).toThrow(/vcpkg\.json/);
  });
});

// ---- registration, schema, labels -------------------------------------------

describe('conan and vcpkg format registration', () => {
  it('registers conan-lock (ecosystem conan) and vcpkg-manifest (ecosystem vcpkg)', () => {
    const conan = LOCKFILE_FORMATS.find((f) => f.format === 'conan-lock');
    const vcpkg = LOCKFILE_FORMATS.find((f) => f.format === 'vcpkg-manifest');
    expect(conan).toMatchObject({ ecosystem: 'conan', parse: parseConanLock, manifest: 'conanfile.txt' });
    expect(conan.manifestAlternatives).toEqual(['conanfile.py']);
    expect(vcpkg).toMatchObject({ ecosystem: 'vcpkg', parse: parseVcpkgManifest, manifest: null, versionOptional: true });
    expect(defaultLockfileRegistry.formatForPath('cpp/app/conan.lock')).toBe(conan);
    expect(defaultLockfileRegistry.formatForPath('vcpkg.json')).toBe(vcpkg);
    expect(defaultLockfileRegistry.formatForPath('conanfile.txt')).toBeNull();
    expect(defaultLockfileRegistry.formatForPath('vcpkg-configuration.json')).toBeNull();
  });

  it('Schema.ddl lists conan and vcpkg in the raw_lockfile and dependency ecosystem comments', () => {
    const ddl = fs.readFileSync(path.resolve(__dirname, '../../../../docs/Data Model/Schema.ddl'), 'utf8');
    const table = (name) => new RegExp(`CREATE TABLE ${name} \\(([\\s\\S]*?)\\n\\);`).exec(ddl)?.[1] ?? '';
    const line = (name, col) => table(name).split('\n').find((l) => new RegExp(`^\\s*${col}\\s`).test(l)) ?? '';
    for (const name of ['raw_lockfile', 'metric_dependency']) {
      expect(line(name, 'ecosystem'), name).toMatch(/--.*\bconan\b.*\bvcpkg\b/);
    }
    for (const name of ['raw_advisory', 'raw_advisory_query', 'metric_dependency_advisory']) {
      expect(line(name, 'ecosystem'), name).toMatch(/--.*\bconan\b/);
    }
    expect(line('raw_lockfile', 'format')).toMatch(/\bconan-lock\b.*\bvcpkg-manifest\b/);
    expect(line('raw_lockfile_entry', 'version')).toMatch(/--.*vcpkg/);
  });

  it('labels the ecosystems Conan and vcpkg', () => {
    expect(ECOSYSTEM_LABELS).toMatchObject({ conan: 'Conan', vcpkg: 'vcpkg' });
    expect(ecosystemLabel('conan')).toBe('Conan');
    expect(ecosystemLabel('vcpkg')).toBe('vcpkg');
  });
});

// ---- OSV ---------------------------------------------------------------------

function recordingOsv() {
  const calls = [];
  const fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ?? null });
    if (String(url) === OSV_QUERYBATCH_URL) {
      const { queries } = JSON.parse(init.body);
      return new Response(JSON.stringify({ results: queries.map(() => ({})) }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  return { calls, fetch, http: createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 1_000 }) };
}

describe('OSV advisories for conan and vcpkg', () => {
  it('maps conan to ConanCenter and has no vcpkg ecosystem', () => {
    expect(OSV_ECOSYSTEMS.conan).toBe('ConanCenter');
    expect(Object.hasOwn(OSV_ECOSYSTEMS, 'vcpkg')).toBe(false);
  });

  it('sends only ecosystem, package name and version for conan packages (NFR-013)', async () => {
    const osv = recordingOsv();
    const packages = [
      { ecosystem: 'conan', package: 'openssl', version: '3.2.1', path: 'secret/conan.lock', isDirect: true },
      { ecosystem: 'conan', package: 'zlib', version: '1.3.1' },
    ];
    const out = await lookupAdvisories(packages, { http: osv.http });
    expect(osv.calls.map((c) => c.url)).toEqual([OSV_QUERYBATCH_URL]);
    expect(JSON.parse(osv.calls[0].body)).toEqual({
      queries: [
        { package: { ecosystem: 'ConanCenter', name: 'openssl' }, version: '3.2.1' },
        { package: { ecosystem: 'ConanCenter', name: 'zlib' }, version: '1.3.1' },
      ],
    });
    expect(out.failed).toEqual([]);
    expect(out.results.map((r) => [r.package, r.advisoryIds])).toEqual([
      ['openssl', []],
      ['zlib', []],
    ]);
  });

  it('sends no request for vcpkg packages, with or without a version', async () => {
    const osv = recordingOsv();
    const out = await lookupAdvisories(
      [
        { ecosystem: 'vcpkg', package: 'fmt', version: '10.1.1' },
        { ecosystem: 'vcpkg', package: 'boost-asio', version: '' },
      ],
      { http: osv.http },
    );
    expect(osv.fetch).not.toHaveBeenCalled();
    expect(out.results).toEqual([]);
    expect(out.failed.map((p) => p.package)).toEqual(['fmt', 'boost-asio']);
  });
});

// ---- deps_secrets stage and the Dependencies screen ------------------------

describe('Dependencies screen on conan.lock and vcpkg.json', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    t.cleanup();
  });

  const FILES = [
    { path: 'app/conan.lock', content: read('conan/py/conan.lock') },
    { path: 'app/conanfile.py', content: read('conan/py/conanfile.py') },
    { path: 'tool/vcpkg.json', content: read('vcpkg/vcpkg.json') },
  ];
  const run = (stage, onlineLookups) =>
    runPipeline({
      db: t.db,
      stages: [stage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', exclusions: [], onlineLookups },
    });

  it('writes raw_lockfile rows; conan direct flags come from the sibling conanfile.py; vcpkg ports without a version show none', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    expect(run(depsSecretsStage, false).status).toBe('done');
    expect(t.db.prepare('SELECT blob_sha, ecosystem, format FROM raw_lockfile ORDER BY ecosystem').all()).toEqual([
      { blob_sha: fakeBlobSha(`${COMMIT_A}:app/conan.lock`), ecosystem: 'conan', format: 'conan-lock' },
      { blob_sha: fakeBlobSha(`${COMMIT_A}:tool/vcpkg.json`), ecosystem: 'vcpkg', format: 'vcpkg-manifest' },
    ]);

    const list = getDependencies(t.db, COMMIT_A, { limit: 100 });
    const screen = Object.fromEntries(list.rows.map((r) => [`${r.ecosystem}:${r.package}`, depRow(r)]));
    expect(Object.keys(screen).sort()).toEqual([
      'conan:catch2',
      'conan:fmt',
      'conan:ninja',
      'conan:nlohmann_json',
      'conan:spdlog',
      'conan:zlib',
      'vcpkg:boost-asio',
      'vcpkg:fmt',
      'vcpkg:openssl',
      'vcpkg:vcpkg-cmake',
      'vcpkg:zlib',
    ]);
    expect(screen['conan:fmt']).toMatchObject({ cur: '10.2.1', scope: 'conan · transitive' });
    expect(screen['conan:ninja']).toMatchObject({ cur: '1.11.1', scope: 'conan · direct · dev' });
    expect(screen['vcpkg:boost-asio']).toMatchObject({ cur: '', scope: 'vcpkg · direct', latest: REGISTRY_NOT_CHECKED });
    expect(screen['vcpkg:zlib']).toMatchObject({ cur: '1.3#1', scope: 'vcpkg · direct' });
    for (const r of Object.values(screen)) expect(r.registryChecked).toBe(false);

    const summary = getDependencySummary(t.db, COMMIT_A);
    expect(summary.counts).toMatchObject({ total: 11, registryNotChecked: 11, notChecked: 11 });
  });

  it('lookups on: conan packages go to OSV as ConanCenter, vcpkg sends nothing, and none is registry-checked', async () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const osv = recordingOsv();
    const asked = [];
    let outcome = null;
    const stage = createDepsSecretsStage({
      lookupAdvisories: (packages) => {
        asked.push(packages);
        return outcome;
      },
      lookupRegistries: (packages) => ({ packages: [], versions: [], failed: packages, errors: [] }),
      now: () => 1_800_000_000,
    });
    // The stage gets the real client's outcome for the fixtures' packages.
    const conanLock = parseConanLock(read('conan/py/conan.lock'), { manifestText: null });
    const vcpkg = parseVcpkgManifest(read('vcpkg/vcpkg.json'), {});
    const packages = [
      ...conanLock.map((e) => ({ ecosystem: 'conan', package: e.package, version: e.version })),
      ...vcpkg.map((e) => ({ ecosystem: 'vcpkg', package: e.package, version: e.version })),
    ];
    outcome = await lookupAdvisories(packages, { http: osv.http });
    const sent = JSON.parse(osv.calls.find((c) => c.url === OSV_QUERYBATCH_URL).body).queries;
    expect(sent.every((q) => q.package.ecosystem === 'ConanCenter' && Object.keys(q).sort().join() === 'package,version')).toBe(true);
    expect(sent.map((q) => q.package.name)).toEqual(['catch2', 'fmt', 'ninja', 'nlohmann_json', 'spdlog', 'zlib']);

    expect(run(stage, true).status).toBe('done');
    expect(asked.length).toBe(1);
    const rowsBy = Object.fromEntries(getDependencies(t.db, COMMIT_A, { limit: 100 }).rows.map((r) => [`${r.ecosystem}:${r.package}`, r]));
    expect(rowsBy['conan:zlib']).toMatchObject({ checkStatus: 'checked', registryStatus: 'not_checked', advisoryCount: 0 });
    expect(rowsBy['vcpkg:fmt']).toMatchObject({ checkStatus: 'not_checked', registryStatus: 'not_checked' });
    expect(rowsBy['vcpkg:boost-asio']).toMatchObject({ version: '', checkStatus: 'not_checked', registryStatus: 'not_checked' });
  });

  it('lookups off: no request is sent', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const fetch = vi.fn(() => {
      throw new Error('fetch must not be called');
    });
    vi.stubGlobal('fetch', fetch);
    const lookupAdvisoriesFn = vi.fn(() => {
      throw new Error('OSV lookup must not be called');
    });
    const lookupRegistriesFn = vi.fn(() => {
      throw new Error('registry lookup must not be called');
    });
    const stage = createDepsSecretsStage({ lookupAdvisories: lookupAdvisoriesFn, lookupRegistries: lookupRegistriesFn, now: () => 1_800_000_000 });
    expect(run(stage, false).status).toBe('done');
    expect(fetch).not.toHaveBeenCalled();
    expect(lookupAdvisoriesFn).not.toHaveBeenCalled();
    expect(lookupRegistriesFn).not.toHaveBeenCalled();
    expect(t.db.prepare('SELECT count(*) AS n FROM raw_advisory_query').get().n).toBe(0);
    expect(getDependencies(t.db, COMMIT_A, { limit: 100 }).rows.length).toBe(11);
  });
});
