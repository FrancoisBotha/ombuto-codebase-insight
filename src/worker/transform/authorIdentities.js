// metric_author for Transform (AUTHID-004, epic 46 FR-224). Reads every
// raw_author row with its commit count (raw_commit.author_id, the whole
// extracted history), resolves identities with the shared rules
// (src/shared/history/authorIdentity.js) and the repository's alias list, and
// rewrites the table whole: it is not commit-keyed. With history unavailable
// the table is left empty, so no identity from an earlier run survives.
import { resolveIdentities } from '../../shared/history/authorIdentity.js';

/**
 * Deletes and rewrites metric_author. Runs inside the Transform transaction.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{historyAvailable: boolean, aliases?: Array<object>}} args
 * @returns {number} rows written
 */
export function writeAuthorIdentities(db, { historyAvailable, aliases = [] }) {
  db.prepare('DELETE FROM metric_author').run();
  if (!historyAvailable) return 0;

  const authors = db
    .prepare(
      `SELECT a.id, a.name, a.email, a.mailmap_name AS mailmapName, a.mailmap_email AS mailmapEmail,
              coalesce(c.n, 0) AS commitCount
       FROM raw_author a
       LEFT JOIN (SELECT author_id, count(*) AS n FROM raw_commit GROUP BY author_id) c ON c.author_id = a.id
       ORDER BY a.id`,
    )
    .all();
  const identities = resolveIdentities(authors, { aliases: Array.isArray(aliases) ? aliases : [] });

  const insert = db.prepare(`
    INSERT INTO metric_author (author_id, identity_id, kind, merge_rule, display_name)
    VALUES (@authorId, @identityId, @kind, @mergeRule, @displayName)`);
  let rows = 0;
  for (const author of authors) {
    insert.run(identities.get(author.id));
    rows++;
  }
  return rows;
}
