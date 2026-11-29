// The one read filter for dismissed anti-pattern findings (epic 41 §7, FR-211,
// XLAP-007).
//
// Dismissals are user input, stored by fingerprint in the user_ layer's
// user_finding_dismissal table (Architecture §3). Transform never applies them,
// so metric_ stays derived from raw_ only; instead every consumer of
// anti-pattern findings (the panel, the quality score, the report, Ask and the
// insight tools) applies them when it reads, through notDismissed() below. A
// dismissal therefore hides the finding at once, without a re-run. No other
// source file names the table (tests/unit/main/antipatternDismissals.test.js).
//
// The user's actions live here too (XLAP-022): dismissFinding, restoreFinding
// and listDismissedFindings. Dismiss and restore write user_finding_dismissal
// and nothing else (they read metric_antipattern_finding for the rule and path);
// the database is in userData, so the analysed repository is never written.
//
// Secret findings (QFP-007, epic 51 FR-255) are dismissed into the same table
// through saveDismissal and restoreFinding (src/main/queries/secretDismissals.js);
// their fingerprint is computed, not stored, so readers use dismissalReasons().
import { loadAntipatternCatalogue } from '../../shared/antipatterns/catalogue.js';

/** The reasons a user can give, as stored in user_finding_dismissal.reason. */
export const DISMISSAL_REASONS = Object.freeze(['not_a_problem', 'intended']);

const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function requireFingerprint(fingerprint) {
  if (typeof fingerprint !== 'string' || fingerprint === '') throw new TypeError('fingerprint must be a non-empty string');
  return fingerprint;
}

let rulesById = null;
/** Catalogue rule message by id; null when unknown or the catalogue fails to load. */
function ruleMessage(ruleId) {
  if (rulesById === null) {
    try {
      rulesById = loadAntipatternCatalogue().byId;
    } catch {
      rulesById = new Map();
    }
  }
  return rulesById.get(ruleId)?.message ?? null;
}

// The finding's latest row: in the given commit first, then the most recently
// analysed snapshot that has it.
const LATEST_FINDING_SQL = `
  SELECT f.rule_id, f.path, f.commit_sha
    FROM metric_antipattern_finding AS f
    LEFT JOIN raw_snapshot AS s ON s.commit_sha = f.commit_sha
   WHERE f.fingerprint = @fingerprint
   ORDER BY (f.commit_sha = @commitSha) DESC, s.analysed_at DESC, s.committed_at DESC, f.id DESC
   LIMIT 1`;

/**
 * Dismisses a finding by fingerprint (FR-211). Writes one user_finding_dismissal
 * row (replacing an earlier dismissal of the same fingerprint) and nothing else.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection
 * @param {{commitSha: string|null, fingerprint: string, reason: 'not_a_problem'|'intended', now?: number}} args
 *   commitSha: the analysed commit the user is looking at; now: unix seconds (default: the clock).
 * @returns {{fingerprint: string, ruleId: string, reason: string, pathAtDismissal: string,
 *            dismissedAt: number, commitShaAtDismissal: string}|null}
 *   null when no analysed snapshot has a finding with this fingerprint (nothing written).
 */
export function dismissFinding(db, { commitSha = null, fingerprint, reason, now } = {}) {
  requireFingerprint(fingerprint);
  if (!DISMISSAL_REASONS.includes(reason)) throw new TypeError(`reason must be one of ${DISMISSAL_REASONS.join(', ')}`);
  const finding = db.prepare(LATEST_FINDING_SQL).get({ fingerprint, commitSha: commitSha ?? '' });
  if (!finding) return null;
  return saveDismissal(db, {
    fingerprint,
    ruleId: finding.rule_id,
    reason,
    pathAtDismissal: finding.path,
    dismissedAt: Number.isInteger(now) ? now : Math.floor(Date.now() / 1000),
    commitShaAtDismissal: finding.commit_sha,
  });
}

/**
 * Writes one user_finding_dismissal row, replacing an earlier dismissal of the
 * same fingerprint, and nothing else. The one write path for every kind of
 * finding: dismissFinding (anti-patterns) and dismissSecretFinding
 * (secretDismissals.js, QFP-007) build the record and call this.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection
 * @param {{fingerprint: string, ruleId: string, reason: 'not_a_problem'|'intended', pathAtDismissal: string,
 *          dismissedAt: number, commitShaAtDismissal: string}} record
 * @returns {typeof record}
 */
export function saveDismissal(db, { fingerprint, ruleId, reason, pathAtDismissal, dismissedAt, commitShaAtDismissal } = {}) {
  requireFingerprint(fingerprint);
  if (!DISMISSAL_REASONS.includes(reason)) throw new TypeError(`reason must be one of ${DISMISSAL_REASONS.join(', ')}`);
  const record = { fingerprint, ruleId, reason, pathAtDismissal, dismissedAt, commitShaAtDismissal };
  db.prepare(
    `INSERT INTO user_finding_dismissal (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
     VALUES (@fingerprint, @ruleId, @reason, @pathAtDismissal, @dismissedAt, @commitShaAtDismissal)
     ON CONFLICT(fingerprint) DO UPDATE SET
       rule_id = excluded.rule_id, reason = excluded.reason, path_at_dismissal = excluded.path_at_dismissal,
       dismissed_at = excluded.dismissed_at, commit_sha_at_dismissal = excluded.commit_sha_at_dismissal`,
  ).run(record);
  return record;
}

/**
 * Restores a dismissed finding: deletes its user_finding_dismissal row and
 * nothing else. The finding shows again on the next read.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection
 * @param {string} fingerprint
 * @returns {{fingerprint: string, restored: boolean}}  restored: false when it wasn't dismissed
 */
export function restoreFinding(db, fingerprint) {
  requireFingerprint(fingerprint);
  const { changes } = db.prepare('DELETE FROM user_finding_dismissal WHERE fingerprint = ?').run(fingerprint);
  return { fingerprint, restored: changes > 0 };
}

/**
 * The dismissed findings (Repository Settings → Dismissed findings), newest
 * first, with their rule and last known path: the path in `commitSha` when the
 * finding is still there, else in the latest snapshot that has it, else the
 * path it had when dismissed. Read-only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} commitSha  the analysed commit (inCommit says whether it still has the finding)
 * @returns {Array<{fingerprint: string, ruleId: string, message: string|null, reason: string, path: string,
 *           pathAtDismissal: string, dismissedAt: number, commitShaAtDismissal: string, inCommit: boolean}>}
 */
export function listDismissedFindings(db, commitSha = null) {
  const latest = db.prepare(LATEST_FINDING_SQL);
  const rows = db
    .prepare(
      `SELECT fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal
         FROM user_finding_dismissal
        ORDER BY dismissed_at DESC, fingerprint`,
    )
    .all();
  return rows.map((r) => {
    const found = latest.get({ fingerprint: r.fingerprint, commitSha: commitSha ?? '' });
    return {
      fingerprint: r.fingerprint,
      ruleId: r.rule_id,
      message: ruleMessage(r.rule_id),
      reason: r.reason,
      path: found?.path ?? r.path_at_dismissal,
      pathAtDismissal: r.path_at_dismissal,
      dismissedAt: r.dismissed_at,
      commitShaAtDismissal: r.commit_sha_at_dismissal,
      inCommit: Boolean(commitSha) && found?.commit_sha === commitSha,
    };
  });
}

/**
 * Every dismissal's reason by fingerprint. For findings whose fingerprint is
 * computed in JS rather than stored in a column (secret findings, QFP-007), so
 * the notDismissed() SQL predicate can't be used. Read-only.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {Map<string, 'not_a_problem'|'intended'>}
 */
export function dismissalReasons(db) {
  const rows = db.prepare('SELECT fingerprint, reason FROM user_finding_dismissal').all();
  return new Map(rows.map((r) => [r.fingerprint, r.reason]));
}

/**
 * SQL predicate, true for a finding row that the user has not dismissed.
 * `alias` names the finding table (or its alias) in the caller's query; the
 * row needs a `fingerprint` column. Use it in the WHERE clause:
 *
 *   SELECT ... FROM metric_antipattern_finding AS f WHERE f.commit_sha = ? AND ${notDismissed('f')}
 *
 * A finding without a fingerprint can't have been dismissed, so it is kept.
 *
 * @param {string} alias  a plain SQL identifier
 * @returns {string}
 */
export function notDismissed(alias) {
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) {
    throw new TypeError(`notDismissed: ${JSON.stringify(alias)} is not a plain SQL identifier`);
  }
  return `NOT EXISTS (SELECT 1 FROM user_finding_dismissal AS ufd WHERE ufd.fingerprint = ${alias}.fingerprint)`;
}
