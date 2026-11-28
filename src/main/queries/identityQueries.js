// Author identity and machine-authorship helpers for the read-only queries
// (AUTHID-008, epic 46 FR-229). Over metric_author (written whole by every
// Transform, src/worker/transform/authorIdentities.js), raw_author and
// raw_blame_range / metric_file. Nothing writes.
//
// raw_author stays what git recorded; a reader that names an author adds the
// author's identity (metric_author.identity_id), its display name and its kind
// (human | bot | agent) beside the recorded name and email.
//
// Fallback: an author record without a metric_author row (an empty table:
// Transform has not resolved identities yet, or a database from before epic
// 46) is its own identity, named as recorded, kind human. So every reader
// works the same, just unmerged, on an older snapshot.
import { orderNewestFirst } from '../../worker/transform/churn.js';

export const HUMAN = 'human';

/**
 * SQL select-list columns for the identity of the author record joined as
 * `a` (raw_author) with its metric_author row joined as `m` (see
 * identityJoin): identity_id, identity_name and author_kind, falling back to
 * the record itself, kind human.
 *
 * @param {string} a  raw_author alias
 * @param {string} m  metric_author alias
 * @param {string} [prefix]  column name prefix
 */
export function identityColumns(a, m, prefix = '') {
  return (
    `COALESCE(${m}.identity_id, ${a}.id) AS ${prefix}identity_id, ` +
    `COALESCE(${m}.display_name, ${a}.name) AS ${prefix}identity_name, ` +
    `COALESCE(${m}.kind, '${HUMAN}') AS ${prefix}author_kind`
  );
}

/** `LEFT JOIN metric_author <m> ON <m>.author_id = <authorIdExpr>`. */
export const identityJoin = (m, authorIdExpr) => `LEFT JOIN metric_author ${m} ON ${m}.author_id = ${authorIdExpr}`;

/**
 * The member records of identities, in raw_author id order, as git recorded
 * them. An identity with no metric_author members (the fallback) has its own
 * record as its only member.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number[]} identityIds
 * @returns {Map<number, Array<{name: string, email: string}>>}
 */
export function identityMembers(db, identityIds) {
  const out = new Map();
  if (identityIds.length === 0) return out;
  const members = db.prepare(
    `SELECT a.name, a.email FROM metric_author m JOIN raw_author a ON a.id = m.author_id
      WHERE m.identity_id = ? ORDER BY a.id`,
  );
  const self = db.prepare('SELECT name, email FROM raw_author WHERE id = ?');
  for (const id of identityIds) {
    if (out.has(id)) continue;
    let list = members.all(id);
    if (list.length === 0) list = [self.get(id)].filter(Boolean);
    out.set(
      id,
      list.map((r) => ({ name: r.name, email: r.email })),
    );
  }
  return out;
}

/**
 * Correlated SQL subquery: the blamed lines of the tree entry joined as `t`
 * (raw_tree_entry), NULL when it has no blame rows.
 *
 * @param {string} t  raw_tree_entry alias
 */
export const blamedLinesSql = (t) =>
  `(SELECT SUM(br.line_count) FROM raw_blame_range br WHERE br.blob_sha = ${t}.blob_sha AND br.path = ${t}.path)`;

/**
 * Lines last written by a bot or agent over the blamed lines (epic 46
 * FR-226): 0..1, null when the file has no blame or no machine count.
 *
 * @param {number|null|undefined} machineLines
 * @param {number|null|undefined} blamedLines
 * @returns {number|null}
 */
export function machineShareOf(machineLines, blamedLines) {
  if (machineLines === null || machineLines === undefined) return null;
  if (!Number.isFinite(blamedLines) || blamedLines <= 0) return null;
  return machineLines / blamedLines;
}

/**
 * The repository's machine-authored share: the sum of metric_file
 * machine_lines over the sum of blamed lines of the source files (files a
 * test can map to, has_test not NULL; KRISK-001 FR-220) that have a machine
 * count. Null when no source file was blamed.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{machineShare: number|null, machineLines: number|null, assistedLines: number|null, blamedLines: number|null}}
 */
export function repoMachineLines(db, commitSha) {
  const r = db
    .prepare(
      `SELECT SUM(m.machine_lines) AS machine, SUM(m.assisted_lines) AS assisted, SUM(${blamedLinesSql('t')}) AS blamed
         FROM metric_file m
         JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
        WHERE m.commit_sha = ? AND m.has_test IS NOT NULL AND m.machine_lines IS NOT NULL`,
    )
    .get(commitSha);
  const blamed = r?.blamed ?? null;
  return {
    machineShare: machineShareOf(r?.machine ?? null, blamed),
    machineLines: blamed ? r.machine : null,
    assistedLines: blamed ? r.assisted : null,
    blamedLines: blamed,
  };
}

/**
 * Distinct bot and agent identities among the authors of the commits
 * reachable from `commitSha` (the report's "Automation" count, beside the
 * human contributor count). 0 without history or without metric_author rows.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{automation: number, bots: number, agents: number}}
 */
export function automationCounts(db, commitSha) {
  const commits = db
    .prepare(
      `SELECT c.sha, c.parent_shas, m.identity_id, m.kind
         FROM raw_commit c ${identityJoin('m', 'c.author_id')}`,
    )
    .all()
    .map((r) => ({ sha: r.sha, parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '), identityId: r.identity_id, kind: r.kind }));
  const bots = new Set();
  const agents = new Set();
  if (commits.length > 0) {
    const bySha = new Map(commits.map((c) => [c.sha, c]));
    for (const sha of orderNewestFirst(commitSha, commits)) {
      const c = bySha.get(sha);
      if (c.kind === 'agent') agents.add(c.identityId);
      else if (c.kind === 'bot') bots.add(c.identityId);
    }
  }
  return { automation: bots.size + agents.size, bots: bots.size, agents: agents.size };
}
