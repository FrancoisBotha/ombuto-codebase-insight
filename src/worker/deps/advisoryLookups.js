// OSV.dev advisory lookups for the deps_secrets stage (DEPHL-004, epic 8
// FR-050, FR-054, NFR-013, NFR-014).
//
// Runs synchronously inside the stage's transaction:
//
// 1. Collects the distinct (ecosystem, package, version) triples from the
//    commit's lockfiles (the blobs extractLockfiles found).
// 2. Lookups off (ctx.onlineLookups === false) or no lookup wired in: nothing
//    is sent. Every package stays not_checked, which means it has no
//    raw_advisory_query row (or only an old one). The Indexing log says so.
// 3. Cache: a version whose raw_advisory_query.fetched_at is within
//    ADVISORY_FRESHNESS_SECONDS (24 hours) is fresh and is not sent again.
//    Advisory details already in raw_advisory and fresh are not re-fetched
//    either (their ids go to the lookup as knownAdvisoryIds).
// 4. The stale versions go to `lookupAdvisories` (only ecosystem, package
//    and version; NFR-013). In the app this is the worker-thread OSV client
//    (lookups/syncBridge.js); tests pass a stub.
// 5. Answers are stored: advisories in raw_advisory (severity low | moderate |
//    high | critical, affected ranges as JSON), and one raw_advisory_query row
//    per checked version with fetched_at. Versions whose lookup failed get no
//    new row, so they stay not_checked and are tried again on the next run.
//
// A failed lookup never fails the run (NFR-014): the stage returns a warning
// naming how many packages were not checked and why. The warning is also
// posted as a progress message so the Indexing log shows it.

/** How long an OSV answer for a package version counts as fresh: one day. */
export const ADVISORY_FRESHNESS_SECONDS = 24 * 60 * 60;

const SEVERITIES = new Set(['low', 'moderate', 'high', 'critical']);
const nowSeconds = () => Math.floor(Date.now() / 1000);
const keyOf = (p) => `${p.ecosystem}\u0000${p.package}\u0000${p.version}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

/** Distinct (ecosystem, package, version) triples in the given lockfile blobs. Shared with registryLookups.js. */
export function lockfilePackages(db, blobShas) {
  if (!blobShas || blobShas.length === 0) return [];
  return db
    .prepare(
      `SELECT DISTINCT l.ecosystem AS ecosystem, e.package AS package, e.version AS version
         FROM raw_lockfile l
         JOIN raw_lockfile_entry e ON e.blob_sha = l.blob_sha
        WHERE l.blob_sha IN (SELECT value FROM json_each(?))
        ORDER BY l.ecosystem, e.package, e.version`,
    )
    .all(JSON.stringify([...blobShas]));
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

/**
 * @param {{db: import('better-sqlite3').Database, onlineLookups?: boolean,
 *          progress?: (p: {message?: string}) => void}} ctx
 * @param {object} options
 * @param {string[]} options.blobShas  lockfile blobs at this commit (from extractLockfiles)
 * @param {((packages: Array<{ecosystem: string, package: string, version: string}>,
 *           opts: {knownAdvisoryIds: string[]}) => {results?: Array, advisories?: Array, failed?: Array, errors?: string[]})|null} [options.lookupAdvisories]
 *        synchronous lookup; null/undefined means no network lookup is available
 * @param {() => number} [options.now]  seconds
 * @param {number} [options.freshnessSeconds=ADVISORY_FRESHNESS_SECONDS]
 * @returns {{rowsWritten: number, packages: number, checked: number, notChecked: number, warning: string|null}}
 */
export function runAdvisoryLookups(ctx, { blobShas, lookupAdvisories = null, now = nowSeconds, freshnessSeconds = ADVISORY_FRESHNESS_SECONDS } = {}) {
  const { db } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const packages = lockfilePackages(db, blobShas);
  const total = packages.length;
  const none = (notChecked) => ({ rowsWritten: 0, packages: total, checked: total - notChecked, notChecked, warning: null });
  if (total === 0) return none(0);

  if (ctx.onlineLookups === false) {
    progress({ message: `Online dependency lookups are off: ${plural(total, 'package')} not checked` });
    return none(total);
  }
  if (typeof lookupAdvisories !== 'function') {
    progress({ message: `Online dependency lookups are not available: ${plural(total, 'package')} not checked` });
    return none(total);
  }

  const t = now();
  const cutoff = t - freshnessSeconds;
  const fetchedAt = db.prepare('SELECT fetched_at FROM raw_advisory_query WHERE ecosystem = ? AND package = ? AND version = ?');
  const stale = packages.filter((p) => !(fetchedAt.get(p.ecosystem, p.package, p.version)?.fetched_at >= cutoff));
  if (stale.length === 0) {
    progress({ message: `Advisories: all ${plural(total, 'package')} fresh (checked in the last ${Math.round(freshnessSeconds / 3600)} h)` });
    return none(0);
  }

  progress({ message: `Checking ${plural(stale.length, 'package')} against OSV.dev (${total - stale.length} fresh)` });
  const knownAdvisoryIds = db
    .prepare('SELECT id FROM raw_advisory WHERE fetched_at >= ? ORDER BY id')
    .all(cutoff)
    .map((r) => r.id);

  let outcome;
  try {
    outcome = lookupAdvisories(
      stale.map((p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version })),
      { knownAdvisoryIds },
    );
  } catch (err) {
    outcome = { results: [], advisories: [], failed: stale, errors: [`OSV.dev lookups failed: ${errorMessage(err)}`] };
  }

  const upsertAdvisory = db.prepare(`
    INSERT INTO raw_advisory (id, ecosystem, package, summary, severity, cvss_score, affected, published_at, fetched_at)
    VALUES (@id, @ecosystem, @package, @summary, @severity, @cvssScore, @affected, @publishedAt, @fetchedAt)
    ON CONFLICT(id) DO UPDATE SET
      ecosystem = excluded.ecosystem,
      package = excluded.package,
      summary = excluded.summary,
      severity = excluded.severity,
      cvss_score = excluded.cvss_score,
      affected = excluded.affected,
      published_at = excluded.published_at,
      fetched_at = excluded.fetched_at`);
  const upsertQuery = db.prepare(`
    INSERT INTO raw_advisory_query (ecosystem, package, version, advisory_ids, fetched_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(ecosystem, package, version) DO UPDATE SET
      advisory_ids = excluded.advisory_ids,
      fetched_at = excluded.fetched_at`);

  let rowsWritten = 0;
  for (const a of asArray(outcome?.advisories)) {
    if (!a || typeof a.id !== 'string' || a.id === '' || typeof a.ecosystem !== 'string' || typeof a.package !== 'string') continue;
    upsertAdvisory.run({
      id: a.id,
      ecosystem: a.ecosystem,
      package: a.package,
      summary: typeof a.summary === 'string' ? a.summary : null,
      severity: SEVERITIES.has(a.severity) ? a.severity : null,
      cvssScore: Number.isFinite(a.cvssScore) ? a.cvssScore : null,
      affected: JSON.stringify(asArray(a.affected)),
      publishedAt: Number.isFinite(a.publishedAt) ? a.publishedAt : null,
      fetchedAt: t,
    });
    rowsWritten++;
  }

  // Only versions this run asked about, each once.
  const asked = new Set(stale.map(keyOf));
  const stored = new Set();
  for (const r of asArray(outcome?.results)) {
    if (!r || !asked.has(keyOf(r)) || stored.has(keyOf(r))) continue;
    const ids = asArray(r.advisoryIds).filter((id) => typeof id === 'string');
    upsertQuery.run(r.ecosystem, r.package, r.version, JSON.stringify(ids), t);
    stored.add(keyOf(r));
    rowsWritten++;
  }

  const notChecked = stale.length - stored.size;
  let warning = null;
  if (notChecked > 0) {
    const errors = asArray(outcome?.errors).filter((e) => typeof e === 'string' && e !== '');
    const why = errors.length ? errors.join('; ') : 'OSV.dev gave no answer for them';
    warning = `Online dependency lookups: ${notChecked} of ${plural(stale.length, 'package')} not checked (${why})`;
  }
  progress({ message: `Checked ${plural(stored.size, 'package')} against OSV.dev` });
  if (warning) progress({ message: warning });

  return { rowsWritten, packages: total, checked: total - notChecked, notChecked, warning };
}
