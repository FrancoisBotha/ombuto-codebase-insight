// Dependency transform (DEPHL-006, epic 8 FR-052): raw_lockfile /
// raw_lockfile_entry plus the lookup caches (raw_package, raw_package_version,
// raw_advisory, raw_advisory_query) → metric_dependency and
// metric_dependency_advisory for one commit.
//
// It runs as the last step of the deps_secrets stage, after the lockfiles were
// extracted and the online lookups ran (the Transform stage runs before
// deps_secrets, so it cannot do this). Reads raw_* only and never touches the
// network. Rows for the commit are replaced wholesale, so a re-run leaves the
// same rows.
//
// Rules:
// - One metric_dependency row per (lockfile path, package, version) of the
//   commit's tree. A lockfile blob counts at every path it sits at, except
//   paths the run excludes, paths inside vendored or build folders
//   (node_modules/, vendor/ …), paths in test code and paths that are not a
//   supported lockfile name, the same rules extractLockfiles applies
//   (./lockfileScope.js). A blob that also sits at a real path counts there
//   only.
// - metric_dependency_skipped_lockfile (DEPFX-001, epic 52 FR-257) lists the
//   commit's supported lockfile paths in test code (not excluded, not
//   vendored): the lockfiles left out, which the Dependencies screen and the
//   report count.
// - check_status records the advisory check only. It is `checked` when online
//   lookups are on and the package version has a fresh OSV answer: a
//   raw_advisory_query row fetched within ADVISORY_FRESHNESS_SECONDS.
//   Otherwise (lookups off, lookup failed or not available, only a stale
//   answer) it is `not_checked`, max_severity is NULL, advisory_count is 0
//   and no metric_dependency_advisory rows are written for it.
// - registry_status (DEPCK-001, epic 47 FR-230) records the registry check,
//   separately. It is `checked` when online lookups are on and both
//   raw_package (latest version) and raw_package_version of the used version
//   have a row fetched within REGISTRY_FRESHNESS_SECONDS. Otherwise it is
//   `not_checked` and every registry-derived column is NULL: latest_version,
//   is_outdated, major_behind, is_deprecated, license, license_flag.
// - For a registry-checked version latest_version comes from raw_package,
//   is_deprecated and license from raw_package_version of the used version,
//   and the licence-change rule also reads raw_package_version of the latest
//   version when the cache has it.
//   is_outdated and major_behind use the ecosystem's version scheme
//   (./versions.js); versions that are not comparable give is_outdated 0 and
//   major_behind 0. license_flag follows LICENSE_FLAG_RULES (./licenses.js).
// - metric_dependency_advisory links a checked package version to every
//   raw_advisory row of its (ecosystem, package) whose OSV affected ranges
//   include the version. When an advisory's ranges cannot be evaluated (GIT
//   ranges only, bounds the version scheme cannot parse) OSV's own answer for
//   that exact version (raw_advisory_query.advisory_ids) decides. One link per
//   (commit, ecosystem, package, version, advisory), however many lockfiles
//   list the version. advisory_count and max_severity (low < moderate < high <
//   critical) summarise the links.
import { defaultLockfileRegistry } from './lockfiles/index.js';
import { ADVISORY_FRESHNESS_SECONDS } from './advisoryLookups.js';
import { REGISTRY_FRESHNESS_SECONDS } from './registryLookups.js';
import { isAffected, isOutdated, majorBehind } from './versions.js';
import { licenseFlag } from './licenses.js';
import { lockfileScope, LOCKFILE_SCOPE } from './lockfileScope.js';

export const CHECK_STATUS = Object.freeze({ CHECKED: 'checked', NOT_CHECKED: 'not_checked' });

const SEVERITY_ORDER = ['low', 'moderate', 'high', 'critical'];
const nowSeconds = () => Math.floor(Date.now() / 1000);
const keyOf = (ecosystem, pkg, version) => `${ecosystem}\u0000${pkg}\u0000${version}`;

function parseJsonArray(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function maxSeverity(severities) {
  let best = -1;
  for (const s of severities) best = Math.max(best, SEVERITY_ORDER.indexOf(s));
  return best === -1 ? null : SEVERITY_ORDER[best];
}

/**
 * Writes metric_dependency and metric_dependency_advisory for `ctx.commitSha`.
 * Runs inside the caller's transaction.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string, onlineLookups?: boolean,
 *          isExcluded?: (path: string) => boolean,
 *          progress?: (p: {message?: string}) => void}} ctx
 * @param {{registry?: {formatForPath: (path: string) => object|null}, now?: () => number,
 *          freshnessSeconds?: number, registryFreshnessSeconds?: number}} [deps]
 *        now: seconds; freshnessSeconds: advisory answers; registryFreshnessSeconds: registry rows
 * @returns {{rowsWritten: number, dependencies: number, advisoryLinks: number, checked: number, notChecked: number,
 *            registryChecked: number, registryNotChecked: number, testLockfilesSkipped: number}}
 *          checked / notChecked count check_status (advisories), registryChecked / registryNotChecked registry_status.
 */
export function transformDependencies(ctx, deps = {}) {
  const { db, commitSha } = ctx;
  if (typeof commitSha !== 'string' || commitSha === '') throw new Error('dependency transform: commitSha is required');
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const registry = deps.registry ?? defaultLockfileRegistry;
  const now = deps.now ?? nowSeconds;
  const freshnessSeconds = deps.freshnessSeconds ?? ADVISORY_FRESHNESS_SECONDS;
  const registryFreshnessSeconds = deps.registryFreshnessSeconds ?? REGISTRY_FRESHNESS_SECONDS;
  const lookupsOn = ctx.onlineLookups !== false;
  const nowAt = now();
  const cutoff = nowAt - freshnessSeconds;
  const registryCutoff = nowAt - registryFreshnessSeconds;

  const q = {
    entries: db.prepare(`
      SELECT t.path AS path, l.ecosystem AS ecosystem, e.package AS package, e.version AS version,
             e.is_direct AS is_direct, e.is_dev AS is_dev
        FROM raw_tree_entry t
        JOIN raw_lockfile l ON l.blob_sha = t.blob_sha
        JOIN raw_lockfile_entry e ON e.blob_sha = l.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, e.package, e.version`),
    query: db.prepare('SELECT advisory_ids, fetched_at FROM raw_advisory_query WHERE ecosystem = ? AND package = ? AND version = ?'),
    pkg: db.prepare('SELECT latest_version, fetched_at FROM raw_package WHERE ecosystem = ? AND package = ?'),
    version: db.prepare('SELECT license, is_deprecated, fetched_at FROM raw_package_version WHERE ecosystem = ? AND package = ? AND version = ?'),
    advisories: db.prepare('SELECT id, severity, affected FROM raw_advisory WHERE ecosystem = ? AND package = ? ORDER BY id'),
    deleteLinks: db.prepare('DELETE FROM metric_dependency_advisory WHERE commit_sha = ?'),
    deleteDeps: db.prepare('DELETE FROM metric_dependency WHERE commit_sha = ?'),
    insertDep: db.prepare(`
      INSERT INTO metric_dependency (
        commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
        latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
      VALUES (
        @commitSha, @lockfilePath, @ecosystem, @package, @version, @isDirect, @isDev, @checkStatus, @registryStatus,
        @latestVersion, @isOutdated, @majorBehind, @isDeprecated, @license, @licenseFlag, @advisoryCount, @maxSeverity)`),
    tree: db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path'),
    deleteSkipped: db.prepare('DELETE FROM metric_dependency_skipped_lockfile WHERE commit_sha = ?'),
    insertSkipped: db.prepare('INSERT INTO metric_dependency_skipped_lockfile (commit_sha, lockfile_path) VALUES (?, ?)'),
    insertLink: db.prepare(`
      INSERT INTO metric_dependency_advisory (commit_sha, ecosystem, package, version, advisory_id)
      VALUES (?, ?, ?, ?, ?)`),
  };

  const entries = q.entries
    .all(commitSha)
    .filter((r) => !isExcluded(r.path) && lockfileScope(r.path) === LOCKFILE_SCOPE.COUNTED && registry.formatForPath(r.path));
  // Every supported lockfile path in test code, parsed earlier or not.
  const testLockfiles = q.tree
    .all(commitSha)
    .map((r) => r.path)
    .filter((p) => !isExcluded(p) && lockfileScope(p) === LOCKFILE_SCOPE.TEST && registry.formatForPath(p));

  // Lookup-derived values, once per (ecosystem, package, version): the
  // advisory part (check_status) and the registry part (registry_status).
  const ADVISORY_NOT_CHECKED = Object.freeze({
    checkStatus: CHECK_STATUS.NOT_CHECKED,
    advisoryCount: 0,
    maxSeverity: null,
    advisoryIds: [],
  });
  const REGISTRY_NOT_CHECKED = Object.freeze({
    registryStatus: CHECK_STATUS.NOT_CHECKED,
    latestVersion: null,
    isOutdated: null,
    majorBehind: null,
    isDeprecated: null,
    license: null,
    licenseFlag: null,
  });
  const advisoriesByPackage = new Map();
  const advisoriesOf = (ecosystem, pkg) => {
    const key = `${ecosystem}\u0000${pkg}`;
    if (!advisoriesByPackage.has(key)) {
      advisoriesByPackage.set(
        key,
        q.advisories.all(ecosystem, pkg).map((a) => ({ id: a.id, severity: a.severity, affected: parseJsonArray(a.affected) })),
      );
    }
    return advisoriesByPackage.get(key);
  };
  const deriveAdvisories = (ecosystem, pkg, version) => {
    const answer = q.query.get(ecosystem, pkg, version);
    if (!answer || !(answer.fetched_at >= cutoff)) return ADVISORY_NOT_CHECKED;

    const osvIds = new Set(parseJsonArray(answer.advisory_ids).filter((id) => typeof id === 'string'));
    const hits = advisoriesOf(ecosystem, pkg).filter((a) => {
      const inRange = isAffected(ecosystem, version, a.affected);
      return inRange === null ? osvIds.has(a.id) : inRange;
    });
    return {
      checkStatus: CHECK_STATUS.CHECKED,
      advisoryCount: hits.length,
      maxSeverity: maxSeverity(hits.map((a) => a.severity)),
      advisoryIds: hits.map((a) => a.id),
    };
  };
  const deriveRegistry = (ecosystem, pkg, version) => {
    const pkgRow = q.pkg.get(ecosystem, pkg);
    const used = q.version.get(ecosystem, pkg, version);
    if (!pkgRow || !(pkgRow.fetched_at >= registryCutoff) || !used || !(used.fetched_at >= registryCutoff)) {
      return REGISTRY_NOT_CHECKED;
    }
    const latestVersion = pkgRow.latest_version ?? null;
    const latest = latestVersion === null ? undefined : q.version.get(ecosystem, pkg, latestVersion);
    return {
      registryStatus: CHECK_STATUS.CHECKED,
      latestVersion,
      isOutdated: latestVersion === null ? null : isOutdated(ecosystem, version, latestVersion),
      majorBehind: latestVersion === null ? null : majorBehind(ecosystem, version, latestVersion),
      isDeprecated: used.is_deprecated ? 1 : 0,
      license: used.license ?? null,
      licenseFlag: licenseFlag(used.license, latest?.license ?? null),
    };
  };
  const derive = (ecosystem, pkg, version) => {
    if (!lookupsOn) return { ...ADVISORY_NOT_CHECKED, ...REGISTRY_NOT_CHECKED };
    return { ...deriveAdvisories(ecosystem, pkg, version), ...deriveRegistry(ecosystem, pkg, version) };
  };

  q.deleteLinks.run(commitSha);
  q.deleteDeps.run(commitSha);
  q.deleteSkipped.run(commitSha);
  for (const p of testLockfiles) q.insertSkipped.run(commitSha, p);

  const derived = new Map();
  let checked = 0;
  let registryChecked = 0;
  let rowsWritten = 0;
  for (const e of entries) {
    const key = keyOf(e.ecosystem, e.package, e.version);
    let d = derived.get(key);
    if (!d) {
      d = derive(e.ecosystem, e.package, e.version);
      derived.set(key, d);
      for (const id of d.advisoryIds) {
        q.insertLink.run(commitSha, e.ecosystem, e.package, e.version, id);
        rowsWritten++;
      }
    }
    if (d.checkStatus === CHECK_STATUS.CHECKED) checked++;
    if (d.registryStatus === CHECK_STATUS.CHECKED) registryChecked++;
    q.insertDep.run({
      commitSha,
      lockfilePath: e.path,
      ecosystem: e.ecosystem,
      package: e.package,
      version: e.version,
      isDirect: e.is_direct ? 1 : 0,
      isDev: e.is_dev ? 1 : 0,
      checkStatus: d.checkStatus,
      registryStatus: d.registryStatus,
      latestVersion: d.latestVersion,
      isOutdated: d.isOutdated,
      majorBehind: d.majorBehind,
      isDeprecated: d.isDeprecated,
      license: d.license,
      licenseFlag: d.licenseFlag,
      advisoryCount: d.advisoryCount,
      maxSeverity: d.maxSeverity,
    });
    rowsWritten++;
  }

  const advisoryLinks = rowsWritten - entries.length;
  rowsWritten += testLockfiles.length;
  const notChecked = entries.length - checked;
  const registryNotChecked = entries.length - registryChecked;
  if (entries.length > 0) {
    progress({
      message:
        `Dependency metrics: ${entries.length} dependenc${entries.length === 1 ? 'y' : 'ies'}, ` +
        `${notChecked} not checked for advisories, ${registryNotChecked} not checked against the registry, ` +
        `${advisoryLinks} advisory link${advisoryLinks === 1 ? '' : 's'}`,
    });
  }
  return {
    rowsWritten,
    dependencies: entries.length,
    advisoryLinks,
    checked,
    notChecked,
    registryChecked,
    registryNotChecked,
    testLockfilesSkipped: testLockfiles.length,
  };
}
