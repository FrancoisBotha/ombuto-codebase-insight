// Dismiss and restore a secret finding (QFP-007, epic 51 FR-255, NFR-020).
//
// A secret finding is dismissed by its fingerprint (secretFingerprint: rule id,
// path and masked preview; never the value or the line), so the dismissal
// survives re-analysis and new commits while the fingerprint matches. The row
// goes to the user_ layer's dismissal table exactly as an anti-pattern
// dismissal does, through the shared write path (saveDismissal / restoreFinding
// in antipatternDismissals.js, the only module that names the table). Readers
// (getSecretFindings, the report providers, the report model) apply dismissals
// through dismissalReasons(). Nothing else is written; the analysed
// repository never is.
import { secretFingerprint } from '../../shared/secretFingerprint.js';
import { DISMISSAL_REASONS, dismissalReasons, saveDismissal, restoreFinding } from './antipatternDismissals.js';

// Candidate rows, in the given commit first, then the most recently analysed
// snapshot. The fingerprint is computed in JS (no column), so the first row
// whose fingerprint matches is the finding's latest.
const CANDIDATES_SQL = `
  SELECT f.rule_id, f.path, f.masked_preview, f.commit_sha
    FROM metric_secret_finding AS f
    LEFT JOIN raw_snapshot AS s ON s.commit_sha = f.commit_sha
   ORDER BY (f.commit_sha = @commitSha) DESC, s.analysed_at DESC, s.committed_at DESC, f.id DESC`;

/**
 * Dismisses a secret finding by fingerprint. Writes one dismissal
 * row (replacing an earlier dismissal of the same fingerprint) and nothing else.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection
 * @param {{commitSha: string|null, fingerprint: string, reason: 'not_a_problem'|'intended', now?: number}} args
 * @returns {{fingerprint: string, ruleId: string, reason: string, pathAtDismissal: string,
 *            dismissedAt: number, commitShaAtDismissal: string}|null}
 *   null when no analysed snapshot has a secret finding with this fingerprint (nothing written).
 */
export function dismissSecretFinding(db, { commitSha = null, fingerprint, reason, now } = {}) {
  if (typeof fingerprint !== 'string' || fingerprint === '') throw new TypeError('fingerprint must be a non-empty string');
  if (!DISMISSAL_REASONS.includes(reason)) throw new TypeError(`reason must be one of ${DISMISSAL_REASONS.join(', ')}`);
  let finding = null;
  for (const r of db.prepare(CANDIDATES_SQL).iterate({ commitSha: commitSha ?? '' })) {
    if (secretFingerprint({ ruleId: r.rule_id, path: r.path, maskedPreview: r.masked_preview }) === fingerprint) {
      finding = r;
      break;
    }
  }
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
 * The one statement that reads masked previews only to hash them (FR-152,
 * NFR-044): dismissedSecretFindingIds returns finding ids, never a preview.
 * The report-model canary (tests/unit/main/report/reportCanary.test.js)
 * allows this statement and no other naming masked_preview.
 */
export const SECRET_FINGERPRINT_SQL = 'SELECT id, rule_id, path, masked_preview FROM metric_secret_finding WHERE commit_sha = ?';

/**
 * Ids (metric_secret_finding.id) of the commit's dismissed secret findings.
 * For readers that must not carry a masked preview (the report model). Read-only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Set<number>}
 */
export function dismissedSecretFindingIds(db, commitSha) {
  const rows = db.prepare(SECRET_FINGERPRINT_SQL).all(commitSha);
  if (rows.length === 0) return new Set();
  const reasons = dismissalReasons(db);
  if (reasons.size === 0) return new Set();
  return new Set(
    rows
      .filter((r) => reasons.has(secretFingerprint({ ruleId: r.rule_id, path: r.path, maskedPreview: r.masked_preview })))
      .map((r) => r.id),
  );
}

/**
 * Restores a dismissed secret finding: deletes its dismissal row and nothing else.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection
 * @param {string} fingerprint
 * @returns {{fingerprint: string, restored: boolean}}
 */
export function restoreSecretFinding(db, fingerprint) {
  return restoreFinding(db, fingerprint);
}
