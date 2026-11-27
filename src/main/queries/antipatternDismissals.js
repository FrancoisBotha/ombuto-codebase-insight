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

/** The reasons a user can give, as stored in user_finding_dismissal.reason. */
export const DISMISSAL_REASONS = Object.freeze(['not_a_problem', 'intended']);

const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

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
