// Read-only secret findings queries (SECRT-005, epic 9 FR-058 / FR-059) over
// metric_secret_finding, with the first-seen commit from raw_commit. Scoped to
// one commit. Nothing writes.
//
// - Dismissals (QFP-007, epic 51 FR-255): each finding carries its fingerprint
//   (src/shared/secretFingerprint.js) and whether the user dismissed it, read
//   through dismissalReasons() (antipatternDismissals.js). Dismissed findings
//   stay in the list, flagged; the counts by tone cover active findings only.
//
// - Rule label and severity come from the shared rule catalogue
//   (SECRET_RULES in src/shared/secretRules.js). Tone follows epic 9 §6:
//   provider keys are 'critical', entropy-only hits (and an unknown rule id)
//   are 'warning'.
// - NFR-015: only the stored masked preview leaves here. Nothing reads
//   raw_blob_content, so no payload can carry the secret value.
// - With the scan off, nothing found, or a commit that was never scanned,
//   every query answers empty lists and zero counts, never an error.
import { SECRET_RULES, SEVERITY_PROVIDER, SEVERITY_ENTROPY } from '../../shared/secretRules.js';
import { secretFingerprint } from '../../shared/secretFingerprint.js';
import { dismissalReasons } from './antipatternDismissals.js';

export const DEFAULT_SECRET_LIMIT = 5000;
export const MAX_SECRET_LIMIT = 100_000;
/** Longest first-seen subject returned; longer ones are cut and end in "…". */
export const MAX_SUBJECT_LENGTH = 80;

const RULES_BY_ID = new Map(SECRET_RULES.map((r) => [r.id, r]));

function clampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n) || n < 1) return DEFAULT_SECRET_LIMIT;
  return Math.min(MAX_SECRET_LIMIT, Math.floor(n));
}

function ruleInfo(ruleId) {
  const rule = RULES_BY_ID.get(ruleId);
  const severity = rule?.severity === SEVERITY_PROVIDER ? SEVERITY_PROVIDER : SEVERITY_ENTROPY;
  return {
    ruleLabel: rule?.title ?? ruleId,
    severity,
    tone: severity === SEVERITY_PROVIDER ? 'critical' : 'warning',
  };
}

function shortSubject(subject) {
  if (typeof subject !== 'string') return null;
  return subject.length > MAX_SUBJECT_LENGTH ? `${subject.slice(0, MAX_SUBJECT_LENGTH - 1).trimEnd()}…` : subject;
}

const TONE_ORDER = { critical: 0, warning: 1 };
const byToneThenLocation = (a, b) =>
  TONE_ORDER[a.tone] - TONE_ORDER[b.tone] ||
  (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
  a.line - b.line ||
  (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0);

/**
 * The Secrets tab list (FR-058): every finding at the commit, active before
 * dismissed (QFP-007, FR-255), then critical first, then by path and line.
 * `total` counts every finding, `active` and `dismissed` split it, and
 * `counts` (by tone) covers the active findings only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]
 * @returns {{commitSha: string, total: number, active: number, dismissed: number,
 *           counts: {critical: number, warning: number},
 *           findings: Array<{id: number, ruleId: string, ruleLabel: string, severity: 'provider'|'entropy',
 *             tone: 'critical'|'warning', path: string, line: number, maskedPreview: string, entropy: number|null,
 *             firstSeen: {sha: string, shortSha: string, subject: string|null, committedAt: number|null}|null,
 *             fingerprint: string, dismissed: boolean, reason: 'not_a_problem'|'intended'|null}>}}
 *   firstSeen is null without blame for the line; subject / committedAt are
 *   null when the commit is not in raw_commit.
 */
export function getSecretFindings(db, commitSha, options = {}) {
  const rows = db
    .prepare(
      `SELECT f.id, f.path, f.line, f.rule_id, f.masked_preview, f.entropy, f.first_seen_sha,
              c.subject, c.committed_at
       FROM metric_secret_finding f
       LEFT JOIN raw_commit c ON c.sha = f.first_seen_sha
       WHERE f.commit_sha = ?`,
    )
    .all(commitSha);

  const reasons = rows.length ? dismissalReasons(db) : new Map();
  const all = rows
    .map((r) => {
      const fingerprint = secretFingerprint({ ruleId: r.rule_id, path: r.path, maskedPreview: r.masked_preview });
      const reason = reasons.get(fingerprint) ?? null;
      return {
        id: r.id,
        ruleId: r.rule_id,
        ...ruleInfo(r.rule_id),
        path: r.path,
        line: r.line,
        maskedPreview: r.masked_preview,
        entropy: Number.isFinite(r.entropy) ? r.entropy : null,
        firstSeen: r.first_seen_sha
          ? {
              sha: r.first_seen_sha,
              shortSha: r.first_seen_sha.slice(0, 7),
              subject: shortSubject(r.subject),
              committedAt: Number.isFinite(r.committed_at) ? r.committed_at : null,
            }
          : null,
        fingerprint,
        dismissed: reason !== null,
        reason,
      };
    })
    .sort((a, b) => Number(a.dismissed) - Number(b.dismissed) || byToneThenLocation(a, b));

  const counts = { critical: 0, warning: 0 };
  let dismissed = 0;
  for (const f of all) {
    if (f.dismissed) dismissed++;
    else counts[f.tone]++;
  }

  return {
    commitSha,
    total: all.length,
    active: all.length - dismissed,
    dismissed,
    counts,
    findings: all.slice(0, clampLimit(options.limit)),
  };
}

/**
 * The Files gutter (FR-059): finding lines for one path at the commit, by line.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{path: string, lines: Array<{line: number, ruleId: string, ruleLabel: string,
 *           severity: 'provider'|'entropy', tone: 'critical'|'warning', maskedPreview: string}>}}
 */
export function getFileSecretLines(db, commitSha, filePath) {
  const rows = db
    .prepare(
      `SELECT line, rule_id, masked_preview FROM metric_secret_finding
       WHERE commit_sha = ? AND path = ? ORDER BY line, rule_id`,
    )
    .all(commitSha, filePath);
  return {
    path: filePath,
    lines: rows.map((r) => {
      const { ruleLabel, severity, tone } = ruleInfo(r.rule_id);
      return { line: r.line, ruleId: r.rule_id, ruleLabel, severity, tone, maskedPreview: r.masked_preview };
    }),
  };
}
