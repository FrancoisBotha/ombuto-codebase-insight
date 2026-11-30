// Read-only queries for the Dependencies screen (DEPHL-008, epic 8 FR-053),
// over metric_dependency / metric_dependency_advisory joined to raw_advisory,
// and raw_import for "Used In". Scoped to one commit. Nothing writes.
//
// Unit: one package version, keyed (ecosystem, package, version). The
// transform writes a metric_dependency row per lockfile path that lists the
// version, so a version in two lockfiles is two rows. Here they fold into one:
//   - isDirect: direct in any lockfile;
//   - isDev: dev in every lockfile (dev only if never a runtime dependency);
//   - lockfiles: every lockfile path, sorted.
//   - registryStatus: 'checked' when any lockfile row is registry-checked
//     (registry_status, DEPCK-001); the registry columns (latest, outdated,
//     majors behind, deprecated, licence) come from that row. With no
//     registry-checked row they are all null, even if an older snapshot left
//     values behind (DEPCK-004, epic 47 FR-232): an unchecked package is
//     never read as up to date, licensed or not deprecated.
// Advisory-derived columns (check status, advisories) are computed once per
// package version by the transform, so they are the same in every row of a
// version.
//
// Flags (in this order, as the screen shows them):
//   vulnerable     advisory_count > 0
//   outdated       is_outdated = 1
//   major_behind   major_behind > 0
//   license_issue  license_flag is copyleft, unknown or none (LICENSE_FLAGS in
//                  src/worker/deps/licenses.js; 'ok' is no issue)
//   deprecated     is_deprecated = 1
//   not_checked    check_status = 'not_checked' (lookups off, offline, failed);
//                  every lookup-derived column is null then
//   registry_not_checked  registry_status is not 'checked' (no fresh registry
//                  answer); every registry-derived column is null then
//
// "Used In": files at the commit whose raw_import specifiers reference the
// package (see USAGE_RULES). Before raw_import has rows for the commit
// (structure not analysed) the result is importsAvailable false and no files,
// and the screen shows "-". Before the dependency transform has run, every
// query returns zero counts and empty lists, never an error.
//
// testLockfilesSkipped (DEPFX-001, epic 52 FR-257): the commit's lockfiles in
// test code the dependency check left out (metric_dependency_skipped_lockfile).
// They have no packages; the screen and the report state the count.

export const DEPENDENCY_FILTERS = Object.freeze(['all', 'vulnerable', 'major_behind', 'license_issues', 'deprecated', 'not_checked', 'registry_not_checked']);
export const DEFAULT_DEPENDENCY_LIMIT = 5000;

const SEVERITY_RANK = Object.freeze({ low: 1, moderate: 2, high: 3, critical: 4 });
const LICENSE_ISSUE_FLAGS = new Set(['copyleft', 'unknown', 'none']);

const FILTER_FLAG = Object.freeze({
  vulnerable: 'vulnerable',
  major_behind: 'major_behind',
  license_issues: 'license_issue',
  deprecated: 'deprecated',
  not_checked: 'not_checked',
  registry_not_checked: 'registry_not_checked',
});

/**
 * How a package name maps to import specifiers, per ecosystem:
 *   languages   raw_blob.language values whose imports can use the package;
 *   names(pkg)  the import names the package is imported by;
 *   separator   what follows the name in a sub-module specifier;
 *   lower       compare case-insensitively.
 * Heuristics: PyPI distributions are matched by their normalised name
 * ("python-dateutil" → "python_dateutil"; a distribution whose module name
 * differs is not found); Maven 'group:artifact' is matched by its group id as a
 * Java package prefix; a gem is matched by its name and by its name with `-`
 * as `/` ("net-http" → require "net/http"); a gem whose require path differs
 * (concurrent-ruby → "concurrent") is not found.
 */
export const USAGE_RULES = Object.freeze({
  npm: { languages: ['javascript', 'typescript', 'tsx'], names: (p) => [p], separator: '/', lower: false },
  pypi: { languages: ['python'], names: (p) => [p.toLowerCase().replace(/[-.]/g, '_')], separator: '.', lower: true },
  crates: { languages: ['rust'], names: (p) => [p.replace(/-/g, '_')], separator: '::', lower: false },
  go: { languages: ['go'], names: (p) => [p], separator: '/', lower: false },
  nuget: { languages: ['c_sharp'], names: (p) => [p], separator: '.', lower: true },
  maven: { languages: ['java'], names: (p) => [p.split(':')[0]].filter(Boolean), separator: '.', lower: false },
  rubygems: { languages: ['ruby'], names: (p) => [...new Set([p, p.replace(/-/g, '/')])], separator: '/', lower: false },
});

/** Display name of each raw_lockfile.ecosystem id, as its registry spells it. */
export const ECOSYSTEM_LABELS = Object.freeze({
  npm: 'npm',
  pypi: 'PyPI',
  crates: 'crates.io',
  go: 'Go',
  nuget: 'NuGet',
  maven: 'Maven',
  rubygems: 'RubyGems',
  conan: 'Conan', // CCPP-009
  vcpkg: 'vcpkg',
});

/** The display label of an ecosystem id; an unknown id is shown as it is. */
export function ecosystemLabel(ecosystem) {
  return Object.prototype.hasOwnProperty.call(ECOSYSTEM_LABELS, ecosystem) ? ECOSYSTEM_LABELS[ecosystem] : String(ecosystem ?? '');
}

function clampLimit(limit, fallback) {
  const n = Number(limit);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 100_000);
}

function requireString(value, name) {
  if (typeof value !== 'string' || value === '') throw new TypeError(`dependencyQueries: ${name} must be a non-empty string`);
  return value;
}

const flagOf = (v) => (v === null || v === undefined ? null : v === 1);

function flagsOf(d) {
  const flags = [];
  if (d.advisoryCount > 0) flags.push('vulnerable');
  if (d.isOutdated) flags.push('outdated');
  if (d.majorBehind > 0) flags.push('major_behind');
  if (LICENSE_ISSUE_FLAGS.has(d.licenseFlag)) flags.push('license_issue');
  if (d.isDeprecated) flags.push('deprecated');
  if (d.checkStatus === 'not_checked') flags.push('not_checked');
  if (d.registryStatus !== 'checked') flags.push('registry_not_checked');
  return flags;
}

/** Every package version of the commit, folded across lockfiles, in screen order. */
function loadPackages(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status, latest_version,
              is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity
       FROM metric_dependency WHERE commit_sha = ?
       ORDER BY ecosystem, package, version, lockfile_path`,
    )
    .all(commitSha);

  const byKey = new Map();
  for (const r of rows) {
    const key = `${r.ecosystem}\u0000${r.package}\u0000${r.version}`;
    let p = byKey.get(key);
    if (p) {
      p.isDirect ||= r.is_direct === 1;
      p.isDev &&= r.is_dev === 1;
      p.lockfiles.push(r.lockfile_path);
    } else {
      p = {
        ecosystem: r.ecosystem,
        package: r.package,
        version: r.version,
        latestVersion: null,
        isDirect: r.is_direct === 1,
        isDev: r.is_dev === 1,
        checkStatus: r.check_status,
        registryStatus: 'not_checked',
        isOutdated: null,
        majorBehind: null,
        isDeprecated: null,
        license: null,
        licenseFlag: null,
        advisoryCount: r.advisory_count,
        maxSeverity: r.max_severity,
        lockfiles: [r.lockfile_path],
      };
      byKey.set(key, p);
    }
    if (r.registry_status === 'checked' && p.registryStatus !== 'checked') {
      Object.assign(p, {
        registryStatus: 'checked',
        latestVersion: r.latest_version,
        isOutdated: flagOf(r.is_outdated),
        majorBehind: r.major_behind,
        isDeprecated: flagOf(r.is_deprecated),
        license: r.license,
        licenseFlag: r.license_flag,
      });
    }
  }

  const packages = [...byKey.values()];
  for (const p of packages) p.flags = flagsOf(p);
  const rank = (p) => SEVERITY_RANK[p.maxSeverity] ?? 0;
  const name = (p) => p.package.toLowerCase();
  packages.sort(
    (a, b) =>
      rank(b) - rank(a) ||
      (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0) ||
      (a.ecosystem < b.ecosystem ? -1 : a.ecosystem > b.ecosystem ? 1 : 0) ||
      (a.version < b.version ? -1 : a.version > b.version ? 1 : 0),
  );
  return packages;
}

/** Lockfiles in test code left out of the commit's dependency check (DEPFX-001). */
export function countTestLockfiles(db, commitSha) {
  return db.prepare('SELECT count(*) AS n FROM metric_dependency_skipped_lockfile WHERE commit_sha = ?').get(commitSha).n;
}

/**
 * Header counts for the Dependencies screen. Every count is of package
 * versions (see the file comment); severities count versions by max severity.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{commitSha: string, available: boolean,
 *            counts: {total: number, direct: number, dev: number, vulnerable: number, majorBehind: number,
 *                     outdated: number, licenseIssues: number, deprecated: number, notChecked: number,
 *                     registryNotChecked: number, registryNotCheckedDirect: number,
 *                     critical: number, high: number, moderate: number, low: number,
 *                     testLockfilesSkipped: number}}}
 * notChecked counts versions not checked for advisories; registryNotChecked
 * (and its direct part) those not checked against the registry (DEPCK-004).
 * testLockfilesSkipped counts lockfiles, not package versions (DEPFX-001).
 */
export function getDependencySummary(db, commitSha) {
  const packages = loadPackages(db, commitSha);
  const counts = {
    total: packages.length,
    direct: 0,
    dev: 0,
    vulnerable: 0,
    majorBehind: 0,
    outdated: 0,
    licenseIssues: 0,
    deprecated: 0,
    notChecked: 0,
    registryNotChecked: 0,
    registryNotCheckedDirect: 0,
    critical: 0,
    high: 0,
    moderate: 0,
    low: 0,
    testLockfilesSkipped: countTestLockfiles(db, commitSha),
  };
  for (const p of packages) {
    if (p.isDirect) counts.direct++;
    if (p.isDev) counts.dev++;
    if (p.flags.includes('vulnerable')) counts.vulnerable++;
    if (p.flags.includes('major_behind')) counts.majorBehind++;
    if (p.flags.includes('outdated')) counts.outdated++;
    if (p.flags.includes('license_issue')) counts.licenseIssues++;
    if (p.flags.includes('deprecated')) counts.deprecated++;
    if (p.flags.includes('not_checked')) counts.notChecked++;
    if (p.flags.includes('registry_not_checked')) {
      counts.registryNotChecked++;
      if (p.isDirect) counts.registryNotCheckedDirect++;
    }
    if (p.maxSeverity in SEVERITY_RANK) counts[p.maxSeverity]++;
  }
  return { commitSha, available: packages.length > 0, counts };
}

/**
 * The Dependencies table: one row per package version, most severe first then
 * by package name. `filter` is a screen pill (DEPENDENCY_FILTERS; anything else
 * is 'all'); `search` is a case-insensitive substring of the package name.
 * `total` counts every version, `shown` those matching before `limit`.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{filter?: string, search?: string, limit?: number}} [options]
 * @returns {{commitSha: string, filter: string, search: string, total: number, shown: number,
 *            rows: Array<{ecosystem: string, package: string, version: string, latestVersion: string|null,
 *                         isDirect: boolean, isDev: boolean, checkStatus: 'checked'|'not_checked',
 *                         registryStatus: 'checked'|'not_checked',
 *                         isOutdated: boolean|null, majorBehind: number|null, isDeprecated: boolean|null,
 *                         license: string|null, licenseFlag: string|null, advisoryCount: number,
 *                         maxSeverity: string|null, lockfiles: string[], flags: string[]}>}}
 */
export function getDependencies(db, commitSha, options = {}) {
  const filter = DEPENDENCY_FILTERS.includes(options.filter) ? options.filter : 'all';
  const search = typeof options.search === 'string' ? options.search.trim() : '';
  const needle = search.toLowerCase();
  const packages = loadPackages(db, commitSha);
  const flag = FILTER_FLAG[filter];
  const matching = packages.filter(
    (p) => (flag === undefined || p.flags.includes(flag)) && (needle === '' || p.package.toLowerCase().includes(needle)),
  );
  return {
    commitSha,
    filter,
    search,
    total: packages.length,
    shown: matching.length,
    rows: matching.slice(0, clampLimit(options.limit, DEFAULT_DEPENDENCY_LIMIT)),
  };
}

/**
 * Advisory details for one package version (the table's expandable
 * Vulnerabilities cell), most severe first. Empty when the version has none,
 * was not checked, or is not in the commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{ecosystem: string, package: string, version: string}} target
 * @returns {{commitSha: string, ecosystem: string, package: string, version: string,
 *            advisories: Array<{id: string, summary: string|null, severity: string|null,
 *                               cvssScore: number|null, publishedAt: number|null}>}}
 */
export function getDependencyAdvisories(db, commitSha, target = {}) {
  const ecosystem = requireString(target.ecosystem, 'ecosystem');
  const pkg = requireString(target.package, 'package');
  const version = requireString(target.version, 'version');
  const advisories = db
    .prepare(
      `SELECT a.id, a.summary, a.severity, a.cvss_score AS cvssScore, a.published_at AS publishedAt
       FROM metric_dependency_advisory l
       JOIN raw_advisory a ON a.id = l.advisory_id
       WHERE l.commit_sha = ? AND l.ecosystem = ? AND l.package = ? AND l.version = ?
       ORDER BY CASE a.severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'moderate' THEN 2 WHEN 'low' THEN 1 ELSE 0 END DESC,
                a.cvss_score IS NULL, a.cvss_score DESC, a.id`,
    )
    .all(commitSha, ecosystem, pkg, version);
  return { commitSha, ecosystem, package: pkg, version, advisories };
}

/**
 * "Used In": the files of the commit whose import specifiers reference the
 * package (the name itself or a sub-module of it, per USAGE_RULES), with the
 * import count and the first matching line. importsAvailable is false (and
 * files empty) when raw_import has no rows for the commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{ecosystem: string, package: string}} target
 * @returns {{commitSha: string, ecosystem: string, package: string, importsAvailable: boolean,
 *            files: Array<{path: string, imports: number, line: number, specifier: string}>}}
 */
export function getDependencyUsage(db, commitSha, target = {}) {
  const ecosystem = requireString(target.ecosystem, 'ecosystem');
  const pkg = requireString(target.package, 'package');
  const base = { commitSha, ecosystem, package: pkg };

  const importsAvailable =
    db
      .prepare(
        `SELECT EXISTS (
           SELECT 1 FROM raw_tree_entry t JOIN raw_import i ON i.blob_sha = t.blob_sha WHERE t.commit_sha = ?
         ) AS present`,
      )
      .get(commitSha).present === 1;
  const rule = USAGE_RULES[ecosystem];
  const names = rule ? rule.names(pkg).filter((n) => n !== '') : [];
  if (!importsAvailable || names.length === 0) return { ...base, importsAvailable, files: [] };

  const spec = rule.lower ? 'lower(i.specifier)' : 'i.specifier';
  const params = [commitSha, ...rule.languages];
  const clauses = names.map((n) => {
    const name = rule.lower ? n.toLowerCase() : n;
    const prefix = name + rule.separator;
    params.push(name, prefix.length, prefix);
    return `(${spec} = ? OR substr(${spec}, 1, ?) = ?)`;
  });
  const rows = db
    .prepare(
      `SELECT t.path, i.specifier, i.line
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_import i ON i.blob_sha = t.blob_sha
       WHERE t.commit_sha = ? AND b.language IN (${rule.languages.map(() => '?').join(', ')})
         AND (${clauses.join(' OR ')})
       ORDER BY t.path, i.line, i.id`,
    )
    .all(...params);

  const byPath = new Map();
  for (const r of rows) {
    const seen = byPath.get(r.path);
    if (seen) seen.imports++;
    else byPath.set(r.path, { path: r.path, imports: 1, line: r.line, specifier: r.specifier });
  }
  return { ...base, importsAvailable, files: [...byPath.values()] };
}
