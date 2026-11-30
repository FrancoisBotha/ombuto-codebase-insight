// DEPFX-001 (epic 52 closeout): dependency counts of a stored insight.db,
// read-only, for the before / after comparison in the epic's Closeout.
//
//   node docs/ScratchPad/depfx-001-self-check/counts.mjs <insight.db> [--commit <sha>]
//
// Prints, for the latest done run's commit (or --commit): the lockfile paths
// with dependency rows, package versions as the Dependencies screen counts
// them (merged across lockfiles), vulnerable versions by worst severity,
// licence issues, distinct advisories linked, the packages of tests/fixtures/
// the epic audit named, and the left-out test lockfile count when the
// database has metric_dependency_skipped_lockfile.
import Database from 'better-sqlite3';
import { getDependencies } from '../../../src/main/queries/dependencyQueries.js';

const AUDIT_PACKAGES = ['psycopg2-binary', 'rdoc', 'django', 'nokogiri', 'System.Text.Json', 'certifi', 'activestorage', 'jackson-databind'];

const argv = process.argv.slice(2);
const dbPath = argv[0];
const at = argv.indexOf('--commit');
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
try {
  const sha =
    at === -1
      ? db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get()?.commit_sha
      : argv[at + 1];
  const rows = getDependencies(db, sha, { limit: 1_000_000 }).rows;
  const bySeverity = { critical: 0, high: 0, moderate: 0, low: 0 };
  for (const r of rows) if (r.advisoryCount > 0 && r.maxSeverity in bySeverity) bySeverity[r.maxSeverity]++;
  const lockfiles = db
    .prepare('SELECT lockfile_path AS path, count(*) AS n FROM metric_dependency WHERE commit_sha = ? GROUP BY lockfile_path ORDER BY lockfile_path')
    .all(sha);
  const advisories = db.prepare('SELECT count(DISTINCT advisory_id) AS n FROM metric_dependency_advisory WHERE commit_sha = ?').get(sha).n;
  const hasSkipped = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metric_dependency_skipped_lockfile'").get();
  const skipped = hasSkipped
    ? db.prepare('SELECT lockfile_path FROM metric_dependency_skipped_lockfile WHERE commit_sha = ? ORDER BY lockfile_path').pluck().all(sha)
    : null;
  const out = {
    commit: sha,
    lockfiles: lockfiles.map((l) => `${l.path} (${l.n})`),
    fixtureLockfiles: lockfiles.filter((l) => l.path.startsWith('tests/')).length,
    packageVersions: rows.length,
    direct: rows.filter((r) => r.isDirect).length,
    vulnerable: rows.filter((r) => r.advisoryCount > 0).length,
    vulnerableBySeverity: bySeverity,
    distinctAdvisories: advisories,
    licenseIssues: rows.filter((r) => r.flags.includes('license_issue')).length,
    notChecked: rows.filter((r) => r.flags.includes('not_checked')).length,
    registryNotChecked: rows.filter((r) => r.flags.includes('registry_not_checked')).length,
    auditPackagesPresent: AUDIT_PACKAGES.filter((p) => rows.some((r) => r.package.toLowerCase() === p.toLowerCase())),
    testLockfilesSkipped: skipped === null ? 'no table' : skipped.length,
    testLockfiles: skipped,
  };
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
