// Read-only Dependencies screen queries (DEPHL-008, epic 8 FR-053): header
// counts, the package list with flags, advisory details on demand and "Used In"
// from raw_import specifiers. Seeded with metric_dependency /
// metric_dependency_advisory / raw_advisory / raw_import rows written straight
// into a temp insight.db.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getDependencySummary,
  getDependencies,
  getDependencyAdvisories,
  getDependencyUsage,
  DEPENDENCY_FILTERS,
} from '../../../../src/main/queries/dependencyQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const FILES = [
  { path: 'package-lock.json', lines: 10 },
  { path: 'web/package-lock.json', lines: 10 },
  { path: 'requirements.txt', lines: 3 },
  { path: 'src/app.js', lines: 5 },
  { path: 'src/util.js', lines: 5 },
  { path: 'src/deep.ts', lines: 5 },
  { path: 'tools/run.py', lines: 5 },
];

// [lockfile, ecosystem, package, version, direct, dev, status, latest, outdated, major, deprecated, license, flag, advisories, maxSeverity]
const DEPS = [
  ['package-lock.json', 'npm', 'lodash', '4.17.15', 1, 0, 'checked', '4.17.21', 1, 0, 0, 'MIT', 'ok', 2, 'critical'],
  ['web/package-lock.json', 'npm', 'lodash', '4.17.15', 0, 0, 'checked', '4.17.21', 1, 0, 0, 'MIT', 'ok', 2, 'critical'],
  ['package-lock.json', 'npm', 'react', '16.14.0', 1, 0, 'checked', '18.3.1', 1, 2, 0, 'MIT', 'ok', 0, null],
  ['package-lock.json', 'npm', 'request', '2.88.2', 1, 0, 'checked', '2.88.2', 0, 0, 1, 'Apache-2.0', 'ok', 1, 'moderate'],
  ['package-lock.json', 'npm', '@scope/gpl-lib', '1.0.0', 0, 1, 'checked', '1.0.0', 0, 0, 0, 'GPL-3.0', 'copyleft', 0, null],
  ['web/package-lock.json', 'npm', 'vitest', '1.0.0', 1, 1, 'checked', '1.0.0', 0, 0, 0, null, 'none', 0, null],
  ['requirements.txt', 'pypi', 'python-dateutil', '2.8.0', 1, 0, 'not_checked', null, null, null, null, null, null, 0, null],
  ['requirements.txt', 'pypi', 'Requests', '2.0.0', 1, 0, 'not_checked', null, null, null, null, null, null, 0, null],
];

const ADVISORIES = [
  ['GHSA-crit', 'npm', 'lodash', 'Prototype pollution', 'critical', 9.8, 1_600_000_000],
  ['GHSA-high', 'npm', 'lodash', 'ReDoS in trim', 'high', 7.5, 1_500_000_000],
  ['GHSA-mod', 'npm', 'request', 'SSRF via redirect', 'moderate', 6.1, null],
];
const LINKS = [
  ['npm', 'lodash', '4.17.15', 'GHSA-crit'],
  ['npm', 'lodash', '4.17.15', 'GHSA-high'],
  ['npm', 'request', '2.88.2', 'GHSA-mod'],
];

// [path, specifier, line]
const IMPORTS = [
  ['src/app.js', 'lodash', 1],
  ['src/app.js', 'lodash/fp', 2],
  ['src/app.js', 'react', 3],
  ['src/app.js', './util', 4],
  ['src/util.js', 'lodash.debounce', 1], // a different package, not lodash
  ['src/util.js', '@scope/gpl-lib/sub', 2],
  ['src/deep.ts', 'react-dom', 1], // not react
  ['src/deep.ts', 'lodash', 4],
  ['tools/run.py', 'requests.adapters', 1],
  ['tools/run.py', 'lodash', 2], // a Python file never uses an npm package
];

function seedDeps(db, commitSha = COMMIT_A, { imports = true } = {}) {
  seedCommit(db, { commitSha, files: FILES, stages: { deps_secrets: { status: 'done' } } });
  const dep = db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status,
       latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity, registry_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // An advisory-checked row in DEPS is registry-checked too; an unchecked one is neither.
  for (const d of DEPS) dep.run(commitSha, ...d, d[6]);
  const adv = db.prepare(
    `INSERT OR IGNORE INTO raw_advisory (id, ecosystem, package, summary, severity, cvss_score, affected, published_at, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 1700000000)`,
  );
  for (const a of ADVISORIES) adv.run(...a);
  const link = db.prepare(
    'INSERT INTO metric_dependency_advisory (commit_sha, ecosystem, package, version, advisory_id) VALUES (?, ?, ?, ?, ?)',
  );
  for (const l of LINKS) link.run(commitSha, ...l);
  if (imports) {
    const imp = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, ?)");
    for (const [p, spec, line] of IMPORTS) imp.run(fakeBlobSha(`${commitSha}:${p}`), spec, line);
  }
}

describe('dependencyQueries', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
  });
  afterEach(() => ctx.cleanup());

  describe('getDependencySummary', () => {
    it('returns the header counts for the snapshot, one package version counted once across lockfiles', () => {
      seedDeps(ctx.db);
      const s = getDependencySummary(ctx.db, COMMIT_A);
      expect(s.commitSha).toBe(COMMIT_A);
      expect(s.available).toBe(true);
      expect(s.counts).toEqual({
        total: 7,
        direct: 6, // lodash is direct in one of its two lockfiles, so it counts
        dev: 2, // dev only when dev in every lockfile
        vulnerable: 2,
        majorBehind: 1,
        outdated: 2,
        licenseIssues: 2,
        deprecated: 1,
        notChecked: 2,
        registryNotChecked: 2,
        registryNotCheckedDirect: 2,
        critical: 1,
        high: 0,
        moderate: 1,
        low: 0,
        testLockfilesSkipped: 0,
      });
    });

    it('returns zero counts and available false before the transform has run', () => {
      seedCommit(ctx.db, { commitSha: COMMIT_A, files: FILES });
      const s = getDependencySummary(ctx.db, COMMIT_A);
      expect(s.available).toBe(false);
      expect(s.counts.total).toBe(0);
      expect(s.counts.notChecked).toBe(0);
    });

    it('is scoped to the commit', () => {
      seedDeps(ctx.db, COMMIT_A);
      seedCommit(ctx.db, { commitSha: COMMIT_B, files: FILES });
      expect(getDependencySummary(ctx.db, COMMIT_B).counts.total).toBe(0);
    });
  });

  describe('getDependencies', () => {
    it('returns one row per package version with every column the table shows and its flags', () => {
      seedDeps(ctx.db);
      const r = getDependencies(ctx.db, COMMIT_A);
      expect(r.total).toBe(7);
      expect(r.shown).toBe(7);
      const lodash = r.rows.find((x) => x.package === 'lodash');
      expect(lodash).toEqual({
        ecosystem: 'npm',
        package: 'lodash',
        version: '4.17.15',
        latestVersion: '4.17.21',
        isDirect: true,
        isDev: false,
        checkStatus: 'checked',
        registryStatus: 'checked',
        isOutdated: true,
        majorBehind: 0,
        isDeprecated: false,
        license: 'MIT',
        licenseFlag: 'ok',
        advisoryCount: 2,
        maxSeverity: 'critical',
        lockfiles: ['package-lock.json', 'web/package-lock.json'],
        flags: ['vulnerable', 'outdated'],
      });
      expect(r.rows.find((x) => x.package === 'react').flags).toEqual(['outdated', 'major_behind']);
      expect(r.rows.find((x) => x.package === 'request').flags).toEqual(['vulnerable', 'deprecated']);
      expect(r.rows.find((x) => x.package === '@scope/gpl-lib')).toMatchObject({ isDirect: false, isDev: true, flags: ['license_issue'] });
      const dateutil = r.rows.find((x) => x.package === 'python-dateutil');
      expect(dateutil).toMatchObject({
        checkStatus: 'not_checked',
        latestVersion: null,
        isOutdated: null,
        majorBehind: null,
        isDeprecated: null,
        licenseFlag: null,
        advisoryCount: 0,
        maxSeverity: null,
        registryStatus: 'not_checked',
        flags: ['not_checked', 'registry_not_checked'],
      });
    });

    it('orders by severity first, then package name', () => {
      seedDeps(ctx.db);
      const names = getDependencies(ctx.db, COMMIT_A).rows.map((x) => x.package);
      expect(names.slice(0, 2)).toEqual(['lodash', 'request']);
      expect(names.slice(2)).toEqual(['@scope/gpl-lib', 'python-dateutil', 'react', 'Requests', 'vitest']);
    });

    it('filters by the screen pills', () => {
      seedDeps(ctx.db);
      const pick = (filter) => getDependencies(ctx.db, COMMIT_A, { filter }).rows.map((x) => x.package).sort();
      expect(pick('vulnerable')).toEqual(['lodash', 'request']);
      expect(pick('major_behind')).toEqual(['react']);
      expect(pick('license_issues')).toEqual(['@scope/gpl-lib', 'vitest']);
      expect(pick('deprecated')).toEqual(['request']);
      expect(pick('not_checked')).toEqual(['Requests', 'python-dateutil']);
      expect(pick('registry_not_checked')).toEqual(['Requests', 'python-dateutil']);
      expect(pick('all')).toHaveLength(7);
      expect(pick('nonsense')).toHaveLength(7);
      expect(DEPENDENCY_FILTERS).toEqual(['all', 'vulnerable', 'major_behind', 'license_issues', 'deprecated', 'not_checked', 'registry_not_checked']);
    });

    describe('registry status (DEPCK-004, epic 47 FR-232)', () => {
      /** An advisory-checked package version the registry did not answer for. */
      function seedRegistryUnchecked(db, { isDirect = 1, latest = null, lockfile = 'package-lock.json', registryStatus = 'not_checked' } = {}) {
        db.prepare(
          `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status,
             registry_status, latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
           VALUES (?, ?, 'npm', 'typescript', '4.9.5', ?, 0, 'checked', ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
        ).run(
          COMMIT_A, lockfile, isDirect, registryStatus, latest,
          latest === null ? null : 1, latest === null ? null : 1, latest === null ? null : 0, latest === null ? null : 'GPL-3.0', latest === null ? null : 'copyleft',
        );
      }

      it('flags a registry-unchecked package registry_not_checked and the filter finds it', () => {
        seedDeps(ctx.db);
        seedRegistryUnchecked(ctx.db);
        const r = getDependencies(ctx.db, COMMIT_A);
        expect(r.rows.find((x) => x.package === 'typescript')).toMatchObject({
          checkStatus: 'checked',
          registryStatus: 'not_checked',
          latestVersion: null,
          flags: ['registry_not_checked'],
        });
        const names = getDependencies(ctx.db, COMMIT_A, { filter: 'registry_not_checked' }).rows.map((x) => x.package).sort();
        expect(names).toEqual(['Requests', 'python-dateutil', 'typescript']);
        expect(getDependencies(ctx.db, COMMIT_A, { filter: 'not_checked' }).rows.map((x) => x.package)).not.toContain('typescript');
      });

      it('reads latestVersion and every registry-derived column as null for a registry-unchecked row (an older snapshot)', () => {
        seedDeps(ctx.db);
        seedRegistryUnchecked(ctx.db, { latest: '5.4.0' });
        const ts = getDependencies(ctx.db, COMMIT_A).rows.find((x) => x.package === 'typescript');
        expect(ts).toMatchObject({
          registryStatus: 'not_checked',
          latestVersion: null,
          isOutdated: null,
          majorBehind: null,
          isDeprecated: null,
          license: null,
          licenseFlag: null,
          flags: ['registry_not_checked'],
        });
      });

      it('is registry-checked when any lockfile row of the version is, with that row\'s registry values', () => {
        seedDeps(ctx.db);
        seedRegistryUnchecked(ctx.db, { latest: null });
        seedRegistryUnchecked(ctx.db, { latest: '5.4.0', lockfile: 'web/package-lock.json', registryStatus: 'checked', isDirect: 0 });
        const ts = getDependencies(ctx.db, COMMIT_A).rows.find((x) => x.package === 'typescript');
        expect(ts).toMatchObject({ registryStatus: 'checked', latestVersion: '5.4.0', isOutdated: true, majorBehind: 1, licenseFlag: 'copyleft' });
        expect(ts.flags).toEqual(['outdated', 'major_behind', 'license_issue']);
      });

      it('counts registryNotChecked and registryNotCheckedDirect in the summary', () => {
        seedDeps(ctx.db);
        seedRegistryUnchecked(ctx.db, { isDirect: 0 });
        const c = getDependencySummary(ctx.db, COMMIT_A).counts;
        expect(c).toMatchObject({ notChecked: 2, registryNotChecked: 3, registryNotCheckedDirect: 2 });
      });
    });

    it('searches package names case-insensitively, as a literal substring', () => {
      seedDeps(ctx.db);
      const r = getDependencies(ctx.db, COMMIT_A, { search: 'REQ' });
      expect(r.rows.map((x) => x.package).sort()).toEqual(['Requests', 'request']);
      expect(r.total).toBe(7);
      expect(r.shown).toBe(2);
      expect(getDependencies(ctx.db, COMMIT_A, { search: '%' }).rows).toEqual([]);
      expect(getDependencies(ctx.db, COMMIT_A, { search: '_' }).rows).toEqual([]);
    });

    it('caps the rows with limit but reports the full shown count', () => {
      seedDeps(ctx.db);
      const r = getDependencies(ctx.db, COMMIT_A, { limit: 2 });
      expect(r.rows).toHaveLength(2);
      expect(r.shown).toBe(7);
    });

    it('returns an empty list before the transform has run', () => {
      seedCommit(ctx.db, { commitSha: COMMIT_A, files: FILES });
      expect(getDependencies(ctx.db, COMMIT_A)).toMatchObject({ total: 0, shown: 0, rows: [] });
    });
  });

  describe('getDependencyAdvisories', () => {
    it('returns the advisory details for one package version, most severe first', () => {
      seedDeps(ctx.db);
      const a = getDependencyAdvisories(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'lodash', version: '4.17.15' });
      expect(a).toEqual({
        commitSha: COMMIT_A,
        ecosystem: 'npm',
        package: 'lodash',
        version: '4.17.15',
        advisories: [
          { id: 'GHSA-crit', summary: 'Prototype pollution', severity: 'critical', cvssScore: 9.8, publishedAt: 1_600_000_000 },
          { id: 'GHSA-high', summary: 'ReDoS in trim', severity: 'high', cvssScore: 7.5, publishedAt: 1_500_000_000 },
        ],
      });
    });

    it('returns an empty list for a package without advisories or another commit', () => {
      seedDeps(ctx.db);
      expect(getDependencyAdvisories(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'react', version: '16.14.0' }).advisories).toEqual([]);
      expect(getDependencyAdvisories(ctx.db, COMMIT_B, { ecosystem: 'npm', package: 'lodash', version: '4.17.15' }).advisories).toEqual([]);
    });
  });

  describe('getDependencyUsage', () => {
    it('returns the files whose import specifiers reference the package, with subpaths', () => {
      seedDeps(ctx.db);
      const u = getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'lodash' });
      expect(u.importsAvailable).toBe(true);
      expect(u.files).toEqual([
        { path: 'src/app.js', imports: 2, line: 1, specifier: 'lodash' },
        { path: 'src/deep.ts', imports: 1, line: 4, specifier: 'lodash' },
      ]);
    });

    it('matches scoped npm packages and does not match prefixes of other names', () => {
      seedDeps(ctx.db);
      expect(getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'npm', package: '@scope/gpl-lib' }).files.map((f) => f.path)).toEqual([
        'src/util.js',
      ]);
      expect(getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'react' }).files.map((f) => f.path)).toEqual(['src/app.js']);
    });

    it('normalises PyPI names to their import module (case, dashes) and matches dotted submodules', () => {
      seedDeps(ctx.db);
      expect(getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'pypi', package: 'Requests' }).files).toEqual([
        { path: 'tools/run.py', imports: 1, line: 1, specifier: 'requests.adapters' },
      ]);
    });

    it('returns an empty result when raw_import has no data, so the UI shows "-"', () => {
      seedDeps(ctx.db, COMMIT_A, { imports: false });
      const u = getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'lodash' });
      expect(u).toEqual({ commitSha: COMMIT_A, ecosystem: 'npm', package: 'lodash', importsAvailable: false, files: [] });
    });

    it('returns no files for a package nothing imports', () => {
      seedDeps(ctx.db);
      const u = getDependencyUsage(ctx.db, COMMIT_A, { ecosystem: 'npm', package: 'vitest' });
      expect(u.importsAvailable).toBe(true);
      expect(u.files).toEqual([]);
    });
  });
});
