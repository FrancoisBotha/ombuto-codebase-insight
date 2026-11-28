// Read-only author identity query for the Repository Settings Contributors
// section (epic 46 FR-228, AUTHID-009): the identities Transform wrote to
// metric_author (src/worker/transform/authorIdentities.js) with their member
// raw_author records, kinds, commit counts and merge rules, and the suggested
// same-name merges (suggestMerges, src/shared/history/authorIdentity.js).
// metric_author is not commit-keyed: it describes the last Transform's whole
// extracted history. Commit counts are over that history (raw_commit.author_id),
// as Transform counts them. Nothing writes.
import { suggestMerges } from '../../shared/history/authorIdentity.js';

/**
 * @param {import('better-sqlite3').Database} db
 * @returns {{
 *   identities: Array<{identityId: number, displayName: string, kind: string, commitCount: number,
 *     members: Array<{authorId: number, name: string, email: string, mailmapName: string|null,
 *       mailmapEmail: string|null, commitCount: number, mergeRule: string}>}>,
 *   suggestions: Array<{name: string, identityIds: number[]}>
 * }} identities by commit count (most first, then identity id); members likewise. Empty lists before any Transform.
 */
export function getAuthorIdentities(db) {
  // A database not yet migrated by a run of this version has no metric_author.
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'metric_author'").get();
  if (!hasTable) return { identities: [], suggestions: [] };
  const rows = db
    .prepare(
      `SELECT m.author_id AS authorId, m.identity_id AS identityId, m.kind, m.merge_rule AS mergeRule,
              m.display_name AS displayName, a.name, a.email, a.mailmap_name AS mailmapName,
              a.mailmap_email AS mailmapEmail, coalesce(c.n, 0) AS commitCount
       FROM metric_author m
       JOIN raw_author a ON a.id = m.author_id
       LEFT JOIN (SELECT author_id, count(*) AS n FROM raw_commit GROUP BY author_id) c ON c.author_id = m.author_id
       ORDER BY m.author_id`,
    )
    .all();

  const byIdentity = new Map();
  for (const r of rows) {
    let identity = byIdentity.get(r.identityId);
    if (!identity) {
      identity = { identityId: r.identityId, displayName: r.displayName, kind: r.kind, commitCount: 0, members: [] };
      byIdentity.set(r.identityId, identity);
    }
    identity.commitCount += r.commitCount;
    identity.members.push({
      authorId: r.authorId,
      name: r.name,
      email: r.email,
      mailmapName: r.mailmapName,
      mailmapEmail: r.mailmapEmail,
      commitCount: r.commitCount,
      mergeRule: r.mergeRule,
    });
  }

  const byCommits = (idKey) => (a, b) => b.commitCount - a.commitCount || a[idKey] - b[idKey];
  const identities = [...byIdentity.values()].sort(byCommits('identityId'));
  for (const identity of identities) identity.members.sort(byCommits('authorId'));

  const resolved = new Map(rows.map((r) => [r.authorId, { identityId: r.identityId, kind: r.kind }]));
  const suggestions = suggestMerges(
    rows.map((r) => ({ id: r.authorId, name: r.name })),
    resolved,
  );
  return { identities, suggestions };
}
