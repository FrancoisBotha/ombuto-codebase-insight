// The Rails detection record query behind the Indexing note (RAILS-009, epic
// 31 §6, NFR-062): the open commit's metric_rails_app rows, one per detected
// app root, and nothing for a non-Rails repo.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getRailsApps } from '../../../../src/main/queries/railsQueries.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

function addApp(db, commitSha, appRoot, { routes = 0, skipped = 0, resolved = 0, unresolved = 0, via = ['gemfile_lock'] } = {}) {
  db.prepare(
    `INSERT INTO metric_rails_app (commit_sha, app_root, detected_via, route_count, skipped_route_count, resolved_constant_count, unresolved_constant_count)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(commitSha, appRoot, JSON.stringify(via), routes, skipped, resolved, unresolved);
}

describe('getRailsApps (RAILS-009)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'Gemfile.lock', lines: 1 }] });
    seedCommit(t.db, { commitSha: COMMIT_B, files: [{ path: 'Gemfile.lock', lines: 1 }] });
  });
  afterEach(() => t.cleanup());

  it("returns the commit's detected apps, ordered by root, with their counts", () => {
    addApp(t.db, COMMIT_A, 'apps/shop', { routes: 42, skipped: 3, resolved: 120, unresolved: 7, via: ['gemfile_lock', 'application_rb'] });
    addApp(t.db, COMMIT_A, '', { routes: 5, skipped: 0, resolved: 10, unresolved: 1 });
    addApp(t.db, COMMIT_B, 'other', { routes: 1 });
    expect(getRailsApps(t.db, COMMIT_A)).toEqual([
      { root: '', detectedVia: ['gemfile_lock'], routeCount: 5, skippedRouteCount: 0, resolvedConstantCount: 10, unresolvedConstantCount: 1 },
      { root: 'apps/shop', detectedVia: ['gemfile_lock', 'application_rb'], routeCount: 42, skippedRouteCount: 3, resolvedConstantCount: 120, unresolvedConstantCount: 7 },
    ]);
  });

  it('returns [] for a commit with no Rails app (a non-Rails repo)', () => {
    expect(getRailsApps(t.db, COMMIT_A)).toEqual([]);
  });

  it('returns [] without a commit', () => {
    expect(getRailsApps(t.db, null)).toEqual([]);
    expect(getRailsApps(t.db, '')).toEqual([]);
  });

  it('tolerates bad detected_via JSON', () => {
    t.db.prepare(
      `INSERT INTO metric_rails_app (commit_sha, app_root, detected_via, route_count, skipped_route_count, resolved_constant_count, unresolved_constant_count)
       VALUES (?, 'x', 'not json', 1, 0, 0, 0)`,
    ).run(COMMIT_A);
    expect(getRailsApps(t.db, COMMIT_A)[0].detectedVia).toEqual([]);
  });
});
