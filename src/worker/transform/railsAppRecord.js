// The per-commit Rails detection record (RAILS-003, epic 31 §6 and §7):
// metric_rails_app, one row per Rails app root detected in the commit's tree
// (./imports/railsApps.js), for the Indexing note "Rails app detected at
// <root> · N routes (M skipped as dynamic) · K constants unresolved".
//   route_count / skipped_route_count  raw_route (framework rails) and
//       raw_route_skip rows of the app's routes file (its config/routes.rb,
//       src/worker/parse/routes/rails.js)
//   resolved / unresolved constant counts  the Zeitwerk resolver's per-app
//       counts (RAILS-002, ./imports/rubyConstants.js railsConstantStats), 0
//       when the app has no Ruby constant references
// The choice of a metric_ table over pipeline_run details is recorded in
// Schema.ddl.
import { detectRailsApps } from './imports/railsApps.js';
import { railsRoutesPath } from '../parse/routes/rails.js';

/**
 * metric_rails_app rows for a commit (without commit_sha), sorted by app root.
 *
 * @param {{apps: Array<{root: string, via: string[]}>,
 *          routeCounts: Map<string, {routes: number, skipped: number}>,
 *          constantStats?: Array<{root: string, resolved: number, unresolved: number}>}} args
 *          routeCounts: by routes file path
 * @returns {Array<{appRoot: string, detectedVia: string, routeCount: number, skippedRouteCount: number,
 *                  resolvedConstantCount: number, unresolvedConstantCount: number}>}
 */
export function railsAppRows({ apps, routeCounts, constantStats = [] }) {
  return apps.map((app) => {
    const routes = routeCounts.get(railsRoutesPath(app.root)) ?? { routes: 0, skipped: 0 };
    const constants = constantStats.find((c) => c.root === app.root) ?? { resolved: 0, unresolved: 0 };
    return {
      appRoot: app.root,
      detectedVia: JSON.stringify(app.via),
      routeCount: routes.routes,
      skippedRouteCount: routes.skipped,
      resolvedConstantCount: constants.resolved,
      unresolvedConstantCount: constants.unresolved,
    };
  });
}

/**
 * Replaces the commit's metric_rails_app rows and returns them.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, paths: string[], readText: (path: string) => string|null,
 *          constantStats?: Array<{root: string, resolved: number, unresolved: number}>}} args
 */
export function loadRailsApps(db, { commitSha, paths, readText, constantStats = [] }) {
  const apps = detectRailsApps({ paths, readText });
  const routeCounts = new Map();
  if (apps.length > 0) {
    const counts = db.prepare(`
      SELECT t.path,
             (SELECT count(*) FROM raw_route r WHERE r.blob_sha = t.blob_sha AND r.framework = 'rails') AS routes,
             (SELECT count(*) FROM raw_route_skip s WHERE s.blob_sha = t.blob_sha AND s.framework = 'rails') AS skipped
      FROM raw_tree_entry t
      WHERE t.commit_sha = ? AND t.path = ?`);
    for (const app of apps) {
      const file = railsRoutesPath(app.root);
      const row = counts.get(commitSha, file);
      if (row) routeCounts.set(file, { routes: row.routes, skipped: row.skipped });
    }
  }
  const rows = railsAppRows({ apps, routeCounts, constantStats });
  db.prepare('DELETE FROM metric_rails_app WHERE commit_sha = ?').run(commitSha);
  const insert = db.prepare(`
    INSERT INTO metric_rails_app (commit_sha, app_root, detected_via, route_count, skipped_route_count,
      resolved_constant_count, unresolved_constant_count)
    VALUES (@commitSha, @appRoot, @detectedVia, @routeCount, @skippedRouteCount, @resolvedConstantCount, @unresolvedConstantCount)`);
  for (const r of rows) insert.run({ commitSha, ...r });
  return rows;
}
