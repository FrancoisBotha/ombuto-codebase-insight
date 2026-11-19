// guard_log in insight.db (epic 11 GUARD-004, FR-073): one row per remote AI
// request, written only by the guarded send path (./guardedSend.js). Like the
// ai_* tables it lives inside src/main/ai/ only (NFR-018).
//
// The row holds the provider, model, request kind, the SHA-256 and UTF-8 byte
// length of the payload, the findings as JSON ({tier, rule, action, span,
// message} — never the flagged values), the action taken and, only when
// "Keep full sent text" is on and something was sent, the full sent text.
// API keys are never passed here (NFR-020).

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{createdAt: number, provider: string, model?: string|null, requestKind: string,
 *          payloadSha256: string, payloadBytes: number, findings: object[], action: string, sentText?: string|null}} row
 * @returns {number} the guard_log id
 */
export function insertGuardLog(db, row) {
  const { createdAt, provider, model = null, requestKind, payloadSha256, payloadBytes, findings = [], action, sentText = null } = row;
  if (!provider || !requestKind || !payloadSha256 || !action) {
    throw new TypeError('insertGuardLog: provider, requestKind, payloadSha256 and action are required');
  }
  const info = db
    .prepare(
      `INSERT INTO guard_log (created_at, provider, model, request_kind, payload_sha256, payload_bytes, findings, action, sent_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(createdAt, provider, model || null, requestKind, payloadSha256, payloadBytes, JSON.stringify(findings), action, sentText);
  return Number(info.lastInsertRowid);
}

/** Changes a row's action, e.g. to 'failed' when the provider request fails after the row was written. */
export function setGuardLogAction(db, id, action) {
  db.prepare('UPDATE guard_log SET action = ? WHERE id = ?').run(action, id);
}
