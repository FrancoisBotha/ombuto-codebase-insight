// DEPHL-006 (epic 8 FR-052): the dependency transform. Seeds raw_lockfile,
// raw_lockfile_entry, raw_package, raw_package_version, raw_advisory and
// raw_advisory_query rows directly and asserts metric_dependency and
// metric_dependency_advisory, including the not_checked path (lookups off, or
// the lookup failed for a package). No network anywhere in this file.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { transformDependencies } from '../../../../src/worker/deps/dependencyMetrics.js';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { ADVISORY_FRESHNESS_SECONDS } from '../../../../src/worker/deps/advisoryLookups.js';
import { REGISTRY_FRESHNESS_SECONDS } from '../../../../src/worker/deps/registryLookups.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const NOW = 1_800_000_000;
const FRESH = NOW - 60;
const STALE = NOW - ADVISORY_FRESHNESS_SECONDS - 60;

const FILES = [
  { path: 'package-lock.json', content: '{}' },
  { path: 'web/package-lock.json', content: '{}' },
  { path: 'api/requirements.txt', content: '' },
  { path: 'node_modules/x/package-lock.json', content: '{}' }, // vendored: never a metric row
  { path: 'src/index.js', content: 'export {};\n' },
];
const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

const ADV_LODASH = {
  id: 'GHSA-lodash-0001',
  ecosystem: 'npm',
  package: 'lodash',
  summary: 'Prototype pollution',
  severity: 'high',
  affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }] }],
};
const ADV_LODASH_OLD = {
  id: 'GHSA-lodash-0002',
  ecosystem: 'npm',
  package: 'lodash',
  summary: 'Only very old versions',
  severity: 'critical',
  affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '3.0.0' }] }] }],
};
const ADV_LODASH_MOD = {
  id: 'GHSA-lodash-0003',
  ecosystem: 'npm',
  package: 'lodash',
  summary: 'ReDoS',
  severity: 'moderate',
  affected: [{ package: { ecosystem: 'npm', name: 'lodash' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '4.0.0' }, { fixed: '4.17.21' }] }] }],
};
const ADV_REQUESTS = {
  id: 'PYSEC-2023-1',
  ecosystem: 'pypi',
  package: 'requests',
  summary: 'Leaks headers',
  severity: 'moderate',
  affected: [{ package: { ecosystem: 'PyPI', name: 'requests' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '2.3.0' }, { fixed: '2.31.0' }] }] }],
};
const ADV_GIT_ONLY = {
  id: 'GHSA-left-pad-git',
  ecosystem: 'npm',
  package: 'left-pad',
  summary: 'Only GIT ranges',
  severity: 'low',
  affected: [{ package: { ecosystem: 'npm', name: 'left-pad' }, ranges: [{ type: 'GIT', events: [{ introduced: 'abc123' }] }] }],
};

function seedRaw(db) {
  const lockfile = db.prepare('INSERT INTO raw_lockfile (blob_sha, ecosystem, format) VALUES (?, ?, ?)');
  const entry = db.prepare('INSERT INTO raw_lockfile_entry (blob_sha, package, version, is_direct, is_dev) VALUES (?, ?, ?, ?, ?)');
  lockfile.run(sha('package-lock.json'), 'npm', 'package-lock');
  entry.run(sha('package-lock.json'), 'lodash', '4.17.15', 1, 0);
  entry.run(sha('package-lock.json'), 'chalk', '2.4.2', 0, 1);
  entry.run(sha('package-lock.json'), 'left-pad', '1.3.0', 1, 0);
  entry.run(sha('package-lock.json'), 'gpl-thing', '1.0.0', 1, 0);
  lockfile.run(sha('web/package-lock.json'), 'npm', 'package-lock');
  entry.run(sha('web/package-lock.json'), 'lodash', '4.17.15', 1, 0); // same version in a second lockfile
  entry.run(sha('web/package-lock.json'), 'offline-pkg', '1.0.0', 1, 0); // lookup failed: no query row
  entry.run(sha('web/package-lock.json'), 'stale-pkg', '1.0.0', 0, 0); // only a stale query row
  lockfile.run(sha('api/requirements.txt'), 'pypi', 'requirements');
  entry.run(sha('api/requirements.txt'), 'requests', '2.28.0', 1, 0);
  lockfile.run(sha('node_modules/x/package-lock.json'), 'npm', 'package-lock');
  entry.run(sha('node_modules/x/package-lock.json'), 'vendored', '1.0.0', 1, 0);

  const pkg = db.prepare('INSERT INTO raw_package (ecosystem, package, latest_version, fetched_at) VALUES (?, ?, ?, ?)');
  pkg.run('npm', 'lodash', '4.17.21', FRESH);
  pkg.run('npm', 'chalk', '5.3.0', FRESH);
  pkg.run('npm', 'left-pad', 'not-a-version', FRESH);
  pkg.run('npm', 'gpl-thing', '1.0.0', FRESH);
  pkg.run('npm', 'offline-pkg', '2.0.0', STALE);
  pkg.run('pypi', 'requests', '2.31.0', FRESH);

  const ver = db.prepare(
    'INSERT INTO raw_package_version (ecosystem, package, version, license, is_deprecated, deprecation_msg, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)',
  );
  ver.run('npm', 'lodash', '4.17.15', 'MIT', 0, null, FRESH);
  ver.run('npm', 'lodash', '4.17.21', 'MIT', 0, null, FRESH);
  ver.run('npm', 'chalk', '2.4.2', 'MIT', 0, null, FRESH);
  ver.run('npm', 'chalk', '5.3.0', 'MIT', 0, null, FRESH);
  ver.run('npm', 'left-pad', '1.3.0', null, 1, 'use String.prototype.padStart()', FRESH);
  ver.run('npm', 'gpl-thing', '1.0.0', 'GPL-3.0-or-later', 0, null, FRESH);
  ver.run('npm', 'offline-pkg', '1.0.0', 'MIT', 0, null, STALE);
  ver.run('pypi', 'requests', '2.28.0', 'Apache-2.0', 0, null, FRESH);
  ver.run('pypi', 'requests', '2.31.0', 'LicenseRef-Changed', 0, null, FRESH);

  const adv = db.prepare(
    'INSERT INTO raw_advisory (id, ecosystem, package, summary, severity, cvss_score, affected, published_at, fetched_at) VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, ?)',
  );
  for (const a of [ADV_LODASH, ADV_LODASH_OLD, ADV_LODASH_MOD, ADV_REQUESTS, ADV_GIT_ONLY]) {
    adv.run(a.id, a.ecosystem, a.package, a.summary, a.severity, JSON.stringify(a.affected), FRESH);
  }

  const q = db.prepare('INSERT INTO raw_advisory_query (ecosystem, package, version, advisory_ids, fetched_at) VALUES (?, ?, ?, ?, ?)');
  q.run('npm', 'lodash', '4.17.15', JSON.stringify([ADV_LODASH.id, ADV_LODASH_MOD.id]), FRESH);
  q.run('npm', 'chalk', '2.4.2', '[]', FRESH);
  q.run('npm', 'left-pad', '1.3.0', JSON.stringify([ADV_GIT_ONLY.id]), FRESH);
  q.run('npm', 'gpl-thing', '1.0.0', '[]', FRESH);
  q.run('npm', 'stale-pkg', '1.0.0', '[]', STALE);
  q.run('pypi', 'requests', '2.28.0', JSON.stringify([ADV_REQUESTS.id]), FRESH);
  q.run('npm', 'vendored', '1.0.0', '[]', FRESH);
}

const COLS = `lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status, latest_version,
  is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity`;
const REGISTRY_NULLS = { latest_version: null, is_outdated: null, major_behind: null, is_deprecated: null, license: null, license_flag: null };

describe('dependency transform: metric_dependency and metric_dependency_advisory', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    seedRaw(db);
  });

  afterEach(() => t.cleanup());

  const transform = (ctx = {}) =>
    db.transaction(() => transformDependencies({ db, commitSha: COMMIT_A, onlineLookups: true, ...ctx }, { now: () => NOW }))();
  const rows = () => db.prepare(`SELECT ${COLS} FROM metric_dependency WHERE commit_sha = ? ORDER BY lockfile_path, package, version`).all(COMMIT_A);
  const row = (lockfilePath, pkg) => rows().find((r) => r.lockfile_path === lockfilePath && r.package === pkg);
  const links = () =>
    db
      .prepare('SELECT ecosystem, package, version, advisory_id FROM metric_dependency_advisory WHERE commit_sha = ? ORDER BY package, advisory_id')
      .all(COMMIT_A)
      .map((r) => [r.ecosystem, r.package, r.version, r.advisory_id]);

  it('writes one row per (commit, lockfile path, package, version); vendored lockfiles are ignored', () => {
    const result = transform();
    expect(rows().map((r) => [r.lockfile_path, r.package, r.version])).toEqual([
      ['api/requirements.txt', 'requests', '2.28.0'],
      ['package-lock.json', 'chalk', '2.4.2'],
      ['package-lock.json', 'gpl-thing', '1.0.0'],
      ['package-lock.json', 'left-pad', '1.3.0'],
      ['package-lock.json', 'lodash', '4.17.15'],
      ['web/package-lock.json', 'lodash', '4.17.15'],
      ['web/package-lock.json', 'offline-pkg', '1.0.0'],
      ['web/package-lock.json', 'stale-pkg', '1.0.0'],
    ]);
    expect(result.dependencies).toBe(8);
    expect(result.rowsWritten).toBe(8 + links().length);
  });

  it('fills every column for a checked package from raw_package / raw_package_version / raw_advisory', () => {
    transform();
    expect(row('package-lock.json', 'lodash')).toEqual({
      lockfile_path: 'package-lock.json',
      ecosystem: 'npm',
      package: 'lodash',
      version: '4.17.15',
      is_direct: 1,
      is_dev: 0,
      check_status: 'checked',
      registry_status: 'checked',
      latest_version: '4.17.21',
      is_outdated: 1,
      major_behind: 0,
      is_deprecated: 0,
      license: 'MIT',
      license_flag: 'ok',
      advisory_count: 2,
      max_severity: 'high',
    });
    expect(row('package-lock.json', 'chalk')).toMatchObject({
      is_direct: 0,
      is_dev: 1,
      check_status: 'checked',
      latest_version: '5.3.0',
      is_outdated: 1,
      major_behind: 3,
      advisory_count: 0,
      max_severity: null,
      license_flag: 'ok',
    });
    expect(row('package-lock.json', 'gpl-thing')).toMatchObject({ is_outdated: 0, major_behind: 0, license: 'GPL-3.0-or-later', license_flag: 'copyleft' });
    // Deprecated, no licence declared, latest version not comparable → major_behind 0.
    expect(row('package-lock.json', 'left-pad')).toMatchObject({
      is_deprecated: 1,
      license: null,
      license_flag: 'none',
      latest_version: 'not-a-version',
      is_outdated: 0,
      major_behind: 0,
    });
    // PEP 440 + licence change between used and latest version.
    expect(row('api/requirements.txt', 'requests')).toMatchObject({
      ecosystem: 'pypi',
      check_status: 'checked',
      latest_version: '2.31.0',
      is_outdated: 1,
      major_behind: 0,
      license: 'Apache-2.0',
      license_flag: 'unknown',
      advisory_count: 1,
      max_severity: 'moderate',
    });
  });

  it('links each package version to the raw_advisory rows whose affected ranges include it, once per commit', () => {
    transform();
    expect(links()).toEqual([
      // GIT-only ranges cannot be evaluated: falls back to OSV's own answer for that version.
      ['npm', 'left-pad', '1.3.0', 'GHSA-left-pad-git'],
      ['npm', 'lodash', '4.17.15', 'GHSA-lodash-0001'],
      ['npm', 'lodash', '4.17.15', 'GHSA-lodash-0003'],
      ['pypi', 'requests', '2.28.0', 'PYSEC-2023-1'],
    ]);
    expect(links().some((l) => l[3] === 'GHSA-lodash-0002')).toBe(false); // fixed in 3.0.0: not affected
    expect(row('package-lock.json', 'left-pad')).toMatchObject({ advisory_count: 1, max_severity: 'low' });
  });

  it('not_checked: a package whose lookup failed (no fresh raw_advisory_query row) has NULL lookup columns', () => {
    transform();
    for (const pkg of ['offline-pkg', 'stale-pkg']) {
      expect(row('web/package-lock.json', pkg)).toMatchObject({
        check_status: 'not_checked',
        latest_version: null,
        is_outdated: null,
        major_behind: null,
        is_deprecated: null,
        license: null,
        license_flag: null,
        advisory_count: 0,
        max_severity: null,
      });
    }
    expect(row('web/package-lock.json', 'lodash')).toMatchObject({ check_status: 'checked', advisory_count: 2 });
  });

  it('not_checked: with lookups off every package is not_checked, lookup columns NULL and no advisory links', () => {
    const result = transform({ onlineLookups: false });
    const all = rows();
    expect(all).toHaveLength(8);
    for (const r of all) {
      expect(r).toMatchObject({
        check_status: 'not_checked',
        latest_version: null,
        is_outdated: null,
        major_behind: null,
        is_deprecated: null,
        license: null,
        license_flag: null,
        advisory_count: 0,
        max_severity: null,
      });
    }
    expect(links()).toEqual([]);
    expect(result).toMatchObject({ checked: 0, notChecked: 8 });
  });

  describe('registry_status (DEPCK-001, epic 47 FR-230)', () => {
    const REG_STALE = NOW - REGISTRY_FRESHNESS_SECONDS - 60;
    /** Extra package-lock.json entries, each with a fresh advisory answer and the given registry rows. */
    function seedRegistryCases() {
      const entry = db.prepare('INSERT INTO raw_lockfile_entry (blob_sha, package, version, is_direct, is_dev) VALUES (?, ?, ?, 1, 0)');
      const pkg = db.prepare("INSERT INTO raw_package (ecosystem, package, latest_version, fetched_at) VALUES ('npm', ?, ?, ?)");
      const ver = db.prepare(
        "INSERT INTO raw_package_version (ecosystem, package, version, license, is_deprecated, deprecation_msg, published_at, fetched_at) VALUES ('npm', ?, ?, 'MIT', 0, NULL, NULL, ?)",
      );
      const query = db.prepare("INSERT INTO raw_advisory_query (ecosystem, package, version, advisory_ids, fetched_at) VALUES ('npm', ?, '1.0.0', '[]', ?)");
      const cases = {
        'no-package-row': { pkg: null, ver: FRESH },
        'no-version-row': { pkg: FRESH, ver: null },
        'stale-package-row': { pkg: REG_STALE, ver: FRESH },
        'stale-version-row': { pkg: FRESH, ver: REG_STALE },
        'registry-only': { pkg: FRESH, ver: FRESH, noAdvisory: true },
      };
      for (const [name, c] of Object.entries(cases)) {
        entry.run(sha('package-lock.json'), name, '1.0.0');
        if (c.pkg !== null) pkg.run(name, '2.0.0', c.pkg);
        if (c.ver !== null) ver.run(name, '1.0.0', c.ver);
        if (!c.noAdvisory) query.run(name, FRESH);
      }
    }

    it('is checked when lookups are on and both raw_package and the used raw_package_version are fresh', () => {
      transform();
      for (const [path, pkg] of [
        ['package-lock.json', 'lodash'],
        ['package-lock.json', 'chalk'],
        ['package-lock.json', 'left-pad'],
        ['package-lock.json', 'gpl-thing'],
        ['api/requirements.txt', 'requests'],
      ]) {
        expect(row(path, pkg)).toMatchObject({ registry_status: 'checked' });
      }
      expect(row('package-lock.json', 'chalk')).toMatchObject({ latest_version: '5.3.0', major_behind: 3, license: 'MIT', is_deprecated: 0 });
    });

    it('is not_checked, with NULL registry columns, when either registry row is missing or stale; check_status is unchanged', () => {
      seedRegistryCases();
      transform();
      for (const pkg of ['no-package-row', 'no-version-row', 'stale-package-row', 'stale-version-row']) {
        expect(row('package-lock.json', pkg)).toMatchObject({
          check_status: 'checked',
          registry_status: 'not_checked',
          ...REGISTRY_NULLS,
          advisory_count: 0,
          max_severity: null,
        });
      }
      // Stale registry rows (offline-pkg) and no registry rows (stale-pkg).
      expect(row('web/package-lock.json', 'offline-pkg')).toMatchObject({ registry_status: 'not_checked', ...REGISTRY_NULLS });
      expect(row('web/package-lock.json', 'stale-pkg')).toMatchObject({ registry_status: 'not_checked', ...REGISTRY_NULLS });
    });

    it('check_status keeps its meaning: it follows the advisory answer alone', () => {
      seedRegistryCases();
      transform();
      // A fresh registry answer without an advisory answer: registry checked, advisory not.
      expect(row('package-lock.json', 'registry-only')).toMatchObject({
        check_status: 'not_checked',
        registry_status: 'checked',
        latest_version: '2.0.0',
        is_outdated: 1,
        major_behind: 1,
        is_deprecated: 0,
        license: 'MIT',
        license_flag: 'ok',
        advisory_count: 0,
        max_severity: null,
      });
      expect(new Set(rows().map((r) => r.check_status))).toEqual(new Set(['checked', 'not_checked']));
    });

    it('is not_checked for every package with lookups off, even with fresh registry rows', () => {
      const result = transform({ onlineLookups: false });
      for (const r of rows()) expect(r).toMatchObject({ registry_status: 'not_checked', ...REGISTRY_NULLS });
      expect(result).toMatchObject({ registryChecked: 0, registryNotChecked: 8 });
    });

    it('returns registryChecked / registryNotChecked and the progress message states both not-checked counts', () => {
      seedRegistryCases();
      const messages = [];
      const result = transform({ progress: (p) => messages.push(p.message) });
      // 8 seeded rows: 6 registry-checked (lodash ×2, chalk, left-pad, gpl-thing, requests), 2 not (offline-pkg, stale-pkg).
      // Registry cases: 1 checked (registry-only), 4 not.
      expect(result).toMatchObject({
        dependencies: 13,
        checked: 10,
        notChecked: 3,
        registryChecked: 7,
        registryNotChecked: 6,
      });
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain('3 not checked for advisories');
      expect(messages[0]).toContain('6 not checked against the registry');
    });
  });

  it('is idempotent: a re-run replaces the commit rows', () => {
    transform();
    const first = { rows: rows(), links: links() };
    transform();
    expect({ rows: rows(), links: links() }).toEqual(first);
    transform({ onlineLookups: false });
    expect(links()).toEqual([]);
    expect(rows().every((r) => r.check_status === 'not_checked')).toBe(true);
  });

  it('respects the run exclusions', () => {
    transform({ isExcluded: (p) => p.startsWith('web/') });
    expect(rows().some((r) => r.lockfile_path.startsWith('web/'))).toBe(false);
  });

  it('runs as the last step of the deps_secrets stage', () => {
    // No lockfile content to parse (raw rows are seeded): extraction re-uses them.
    const result = db.transaction(() => runDepsSecrets({ db, commitSha: COMMIT_A, onlineLookups: false, isExcluded: () => false }))();
    expect(result.warning ?? null).toBeNull();
    expect(rows()).toHaveLength(8);
    expect(rows().every((r) => r.check_status === 'not_checked')).toBe(true);
  });
});
