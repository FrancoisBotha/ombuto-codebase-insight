// Storing phone-home audits in ai_egress_audit and reading them back
// (EGRS-008, epic 35 §3 and §7). Modelled on ../codemap/codemapStore.js.
//
// - storeEgressAudit: parses the reply (./egressAuditVerify.js), verifies
//   every claim against the analysed commit and writes one row with the
//   summary and the claims, each with its verdict. A reply that cannot be
//   parsed writes a failed row with the error as its summary and the raw
//   output (raw_output is kept only for failed runs).
// - getLatestEgressAudit: the newest audit of a commit, ok or failed;
//   egressAuditSummary: its date and result for the stat strip.
// - applyAuditToDestinations: the egress:destinations rows with the verified
//   resolutions of an audit as `aiResolved`. Only verified claims change a
//   destination; the inventory tables are never written.
import { parseAuditOutput, verifyClaims, auditResolutions, countVerdicts } from './egressAuditVerify.js';

const parse = (text, fallback) => {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
};
const seconds = (ms) => Math.floor(ms / 1000);
const MAX_SUMMARY = 20_000;

function insertRow(db, row) {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_egress_audit (commit_sha, provider, model, created_at, status, summary_md, claims_json, raw_output, guard_log_id)
         VALUES (@commitSha, @provider, @model, @createdAt, @status, @summaryMd, @claimsJson, @rawOutput, @guardLogId)`,
      )
      .run(row).lastInsertRowid,
  );
}

/**
 * Verifies and stores one finished audit run.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection to the repo's insight.db
 * @param {{commitSha: string, provider: string, model?: string, rawOutput: string, guardLogId?: number|null, error?: string}} output
 *   `error`: the run itself failed (stored as failed with that message)
 * @param {{now?: () => number}} [options]
 */
export function storeEgressAudit(db, output, { now = () => Date.now() } = {}) {
  const raw = String(output.rawOutput ?? '');
  const base = {
    commitSha: output.commitSha,
    provider: String(output.provider ?? ''),
    model: String(output.model ?? output.provider ?? ''),
    createdAt: seconds(now()),
    guardLogId: Number.isInteger(output.guardLogId) ? output.guardLogId : null,
  };
  const failed = (code, message) => {
    const id = insertRow(db, { ...base, status: 'failed', summaryMd: message, claimsJson: '[]', rawOutput: raw });
    return { ok: false, id, status: 'failed', code, message };
  };
  if (output.error) return failed('run_failed', String(output.error));
  const parsed = parseAuditOutput(raw);
  if (!parsed.ok) return failed('parse_failed', parsed.error);
  const claims = verifyClaims(db, output.commitSha, parsed.json.claims);
  const counts = countVerdicts(claims);
  const id = insertRow(db, {
    ...base,
    status: 'ok',
    summaryMd: String(parsed.json.summary ?? '').slice(0, MAX_SUMMARY),
    claimsJson: JSON.stringify(claims),
    rawOutput: null,
  });
  return { ok: true, id, status: 'ok', counts };
}

function rowView(r) {
  if (!r) return null;
  const claims = parse(r.claims_json, []);
  const list = Array.isArray(claims) ? claims : [];
  return {
    id: r.id,
    commitSha: r.commit_sha,
    provider: r.provider,
    model: r.model,
    createdAt: r.created_at,
    status: r.status,
    summaryMd: r.summary_md,
    claims: list,
    counts: countVerdicts(list),
    rawOutput: r.status === 'failed' ? r.raw_output ?? null : null,
    guardLogId: r.guard_log_id ?? null,
  };
}

/**
 * The newest audit of `commitSha`, or null.
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getLatestEgressAudit(db, commitSha) {
  return rowView(db.prepare('SELECT * FROM ai_egress_audit WHERE commit_sha = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(commitSha) ?? null);
}

/** The newest ok audit of `commitSha` (the one whose verified claims apply), or null. */
export function getLatestOkEgressAudit(db, commitSha) {
  return rowView(
    db.prepare("SELECT * FROM ai_egress_audit WHERE commit_sha = ? AND status = 'ok' ORDER BY created_at DESC, id DESC LIMIT 1").get(commitSha) ?? null,
  );
}

/**
 * The destination rows with an audit's verified resolutions added as
 * `aiResolved: { host, cite, auditId }`. Rows no verified claim resolves are
 * returned unchanged.
 *
 * @param {object[]} rows  egress:destinations rows
 * @param {{id: number, claims: object[]}|null} audit
 */
export function applyAuditToDestinations(rows, audit) {
  const list = Array.isArray(rows) ? rows : [];
  if (!audit) return list;
  const resolved = auditResolutions(audit.claims);
  if (resolved.size === 0) return list;
  return list.map((r) => {
    const hit = resolved.get(r?.destinationKey);
    return hit ? { ...r, aiResolved: { host: hit.host, cite: hit.cite, auditId: audit.id } } : r;
  });
}

/** One destination detail (egress:destination) with the audit's verified resolution, if any. */
export function applyAuditToDestination(detail, audit) {
  if (!detail) return detail;
  return applyAuditToDestinations([detail], audit)[0];
}

/**
 * The stat strip's last audit: { createdAt, summaryMd, provider, model, status, verified, unverified, rejected },
 * or null when no audit has run on `commitSha` (or the database predates the table).
 */
export function egressAuditSummary(db, commitSha) {
  let latest;
  try {
    latest = getLatestEgressAudit(db, commitSha);
  } catch {
    return null;
  }
  if (!latest) return null;
  return { createdAt: latest.createdAt, summaryMd: latest.summaryMd, provider: latest.provider, model: latest.model, status: latest.status, ...latest.counts };
}
