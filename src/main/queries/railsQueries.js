// Read-only query behind the Indexing Rails note (RAILS-009, epic 31 §6,
// NFR-062): the open commit's Rails detection record, metric_rails_app (one
// row per detected app root, written by Transform; RAILS-003). A non-Rails
// repo has no rows, so the note does not show. Never writes.

/** detected_via as a string array; [] for bad JSON. */
function parseVia(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * The commit's detected Rails apps, ordered by root ('' = the repository root first).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} commitSha
 * @returns {Array<{root: string, detectedVia: string[], routeCount: number, skippedRouteCount: number,
 *                  resolvedConstantCount: number, unresolvedConstantCount: number}>}
 */
export function getRailsApps(db, commitSha) {
  if (typeof commitSha !== 'string' || commitSha === '') return [];
  return db
    .prepare(
      `SELECT app_root, detected_via, route_count, skipped_route_count, resolved_constant_count, unresolved_constant_count
       FROM metric_rails_app WHERE commit_sha = ? ORDER BY app_root`,
    )
    .all(commitSha)
    .map((r) => ({
      root: r.app_root,
      detectedVia: parseVia(r.detected_via),
      routeCount: r.route_count,
      skippedRouteCount: r.skipped_route_count,
      resolvedConstantCount: r.resolved_constant_count,
      unresolvedConstantCount: r.unresolved_constant_count,
    }));
}
