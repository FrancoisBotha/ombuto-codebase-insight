// Registry lookups for the deps_secrets stage (DEPHL-005, epic 8 FR-051,
// FR-054, NFR-013, NFR-014).
//
// Runs synchronously inside the stage's transaction, after the OSV advisory
// lookups (./advisoryLookups.js), and follows the same rules:
//
// 1. Collects the distinct (ecosystem, package, version) triples from the
//    commit's lockfiles.
// 2. Lookups off (ctx.onlineLookups === false) or no lookup wired in: nothing
//    is sent and every package stays not_checked (no fresh
//    raw_package_version row). The advisory step already logs that lookups
//    are off, so this step stays quiet.
// 3. Cache: a version is fresh when its raw_package_version row and its
//    package's raw_package row were both fetched within
//    REGISTRY_FRESHNESS_SECONDS (24 hours). Fresh versions are not sent.
// 4. The stale triples go to `lookupRegistries` (only ecosystem, package and
//    version; NFR-013), ordered direct runtime, direct dev, transitive
//    runtime, transitive dev, then by name (DEPCK-003, epic 47 FR-233), so
//    the registry time budget falls on the packages that matter least. In the app this is the worker-thread registry client
//    (lookups/syncBridge.js); tests pass a stub.
// 5. Answers are stored: the latest version in raw_package, and licence,
//    deprecation flag/message and publish date in raw_package_version, all
//    with fetched_at. Only what this run asked about is written. Versions
//    whose lookup failed get no new row, so they stay not_checked and are
//    tried again on the next run.
//
// A failed lookup never fails the run (NFR-014): the stage gets a warning
// naming how many packages were not checked and, through the clients' error
// lines, which registry failed and why. The warning is also posted as a
// progress message so the Indexing log shows it.
import { lockfilePackages } from './advisoryLookups.js';

/** How long registry metadata for a package or version counts as fresh: one day. */
export const REGISTRY_FRESHNESS_SECONDS = 24 * 60 * 60;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const keyOf = (p) => `${p.ecosystem}\u0000${p.package}\u0000${p.version}`;
const packageKey = (p) => `${p.ecosystem}\u0000${p.package}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const asArray = (v) => (Array.isArray(v) ? v : []);
const textOrNull = (v) => (typeof v === 'string' && v !== '' ? v : null);
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Lookup priority per (ecosystem, package, version) (DEPCK-003, epic 47
 * FR-233): 0 direct runtime, 1 direct dev, 2 transitive runtime, 3 transitive
 * dev. A version locked in several places takes its best rank.
 */
function lookupRanks(db, blobShas) {
  const rows = db
    .prepare(
      `SELECT l.ecosystem AS ecosystem, e.package AS package, e.version AS version,
              MIN((CASE WHEN e.is_direct = 1 THEN 0 ELSE 2 END) + (CASE WHEN e.is_dev = 1 THEN 1 ELSE 0 END)) AS rank
         FROM raw_lockfile l
         JOIN raw_lockfile_entry e ON e.blob_sha = l.blob_sha
        WHERE l.blob_sha IN (SELECT value FROM json_each(?))
        GROUP BY l.ecosystem, e.package, e.version`,
    )
    .all(JSON.stringify([...blobShas]));
  return new Map(rows.map((r) => [keyOf(r), r.rank]));
}

/**
 * @param {{db: import('better-sqlite3').Database, onlineLookups?: boolean,
 *          progress?: (p: {message?: string}) => void}} ctx
 * @param {object} options
 * @param {string[]} options.blobShas  lockfile blobs at this commit (from extractLockfiles)
 * @param {((packages: Array<{ecosystem: string, package: string, version: string}>) =>
 *           {packages?: Array, versions?: Array, failed?: Array, errors?: string[]})|null} [options.lookupRegistries]
 *        synchronous lookup; null/undefined means no network lookup is available
 * @param {() => number} [options.now]  seconds
 * @param {number} [options.freshnessSeconds=REGISTRY_FRESHNESS_SECONDS]
 * @returns {{rowsWritten: number, packages: number, checked: number, notChecked: number, warning: string|null}}
 */
export function runRegistryLookups(ctx, { blobShas, lookupRegistries = null, now = nowSeconds, freshnessSeconds = REGISTRY_FRESHNESS_SECONDS } = {}) {
  const { db } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const packages = lockfilePackages(db, blobShas);
  const total = packages.length;
  const none = (notChecked) => ({ rowsWritten: 0, packages: total, checked: total - notChecked, notChecked, warning: null });
  if (total === 0) return none(0);
  if (ctx.onlineLookups === false || typeof lookupRegistries !== 'function') return none(total);

  const t = now();
  const cutoff = t - freshnessSeconds;
  const packageFetched = db.prepare('SELECT fetched_at FROM raw_package WHERE ecosystem = ? AND package = ?');
  const versionFetched = db.prepare('SELECT fetched_at FROM raw_package_version WHERE ecosystem = ? AND package = ? AND version = ?');
  const rank = lookupRanks(db, blobShas);
  const stale = packages
    .filter(
      (p) =>
        !(packageFetched.get(p.ecosystem, p.package)?.fetched_at >= cutoff) ||
        !(versionFetched.get(p.ecosystem, p.package, p.version)?.fetched_at >= cutoff),
    )
    .sort(
      (a, b) =>
        (rank.get(keyOf(a)) ?? 3) - (rank.get(keyOf(b)) ?? 3) ||
        compareText(a.package, b.package) ||
        compareText(a.ecosystem, b.ecosystem) ||
        compareText(a.version, b.version),
    );
  if (stale.length === 0) {
    progress({ message: `Registries: all ${plural(total, 'package')} fresh (checked in the last ${Math.round(freshnessSeconds / 3600)} h)` });
    return none(0);
  }

  progress({ message: `Checking ${plural(stale.length, 'package')} against their registries (${total - stale.length} fresh)` });
  let outcome;
  try {
    outcome = lookupRegistries(stale.map((p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version })));
  } catch (err) {
    outcome = { packages: [], versions: [], failed: stale, errors: [`registry lookups failed: ${errorMessage(err)}`] };
  }

  const upsertPackage = db.prepare(`
    INSERT INTO raw_package (ecosystem, package, latest_version, fetched_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(ecosystem, package) DO UPDATE SET
      latest_version = excluded.latest_version,
      fetched_at = excluded.fetched_at`);
  const upsertVersion = db.prepare(`
    INSERT INTO raw_package_version (ecosystem, package, version, license, is_deprecated, deprecation_msg, published_at, fetched_at)
    VALUES (@ecosystem, @package, @version, @license, @isDeprecated, @deprecationMsg, @publishedAt, @fetchedAt)
    ON CONFLICT(ecosystem, package, version) DO UPDATE SET
      license = excluded.license,
      is_deprecated = excluded.is_deprecated,
      deprecation_msg = excluded.deprecation_msg,
      published_at = excluded.published_at,
      fetched_at = excluded.fetched_at`);

  let rowsWritten = 0;
  const askedPackages = new Set(stale.map(packageKey));
  const storedPackages = new Set();
  for (const p of asArray(outcome?.packages)) {
    if (!p || !askedPackages.has(packageKey(p)) || storedPackages.has(packageKey(p))) continue;
    upsertPackage.run(p.ecosystem, p.package, textOrNull(p.latestVersion), t);
    storedPackages.add(packageKey(p));
    rowsWritten++;
  }

  const asked = new Set(stale.map(keyOf));
  const stored = new Set();
  for (const v of asArray(outcome?.versions)) {
    if (!v || !asked.has(keyOf(v)) || stored.has(keyOf(v))) continue;
    const deprecated = v.isDeprecated === true;
    upsertVersion.run({
      ecosystem: v.ecosystem,
      package: v.package,
      version: v.version,
      license: textOrNull(v.license),
      isDeprecated: deprecated ? 1 : 0,
      deprecationMsg: deprecated ? textOrNull(v.deprecationMsg) : null,
      publishedAt: Number.isFinite(v.publishedAt) ? Math.floor(v.publishedAt) : null,
      fetchedAt: t,
    });
    stored.add(keyOf(v));
    rowsWritten++;
  }

  // A version counts as checked only when both its rows are now fresh.
  const checkedNow = stale.filter((p) => stored.has(keyOf(p)) && (storedPackages.has(packageKey(p)) || packageFetched.get(p.ecosystem, p.package)?.fetched_at >= cutoff));
  const notChecked = stale.length - checkedNow.length;
  let warning = null;
  if (notChecked > 0) {
    const errors = asArray(outcome?.errors).filter((e) => typeof e === 'string' && e !== '');
    const why = errors.length ? errors.join('; ') : 'the registries gave no answer for them';
    warning = `Registry lookups: ${notChecked} of ${plural(stale.length, 'package')} not checked (${why})`;
  }
  progress({ message: `Checked ${plural(checkedNow.length, 'package')} against their registries` });
  if (warning) progress({ message: warning });

  return { rowsWritten, packages: total, checked: total - notChecked, notChecked, warning };
}
