// guard_log in insight.db (epic 11 GUARD-004, FR-073): one row per remote AI
// request, written only by the guarded send path (./guardedSend.js). Like the
// ai_* tables it lives inside src/main/ai/ only (NFR-018).
//
// The row holds the provider, model, request kind, the SHA-256 and UTF-8 byte
// length of the payload, the findings as JSON ({tier, rule, action, span,
// message} — never the flagged values), the action taken and, only when
// "Keep full sent text" is on and something was sent, the full sent text.
// API keys are never passed here (NFR-020).
//
// The reads at the end serve the "What was sent" view (GUARD-005): a page of
// entries newest first, one entry's detail, and an answer's log id.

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

// --- reads for the "What was sent" view (GUARD-005, FR-074) ---------------------

export const DEFAULT_GUARD_LOG_PAGE = 50;
export const MAX_GUARD_LOG_PAGE = 200;

// 'llm': the epic 13 local-LLM guard tier (FR-085).
const TIERS = ['secret', 'pii', 'denyList', 'llm'];

function parseFindings(json) {
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** A guard_log row as the renderer sees it, without sent_text (only the detail carries it). */
function summaryOf(row) {
  const findings = parseFindings(row.findings);
  const findingsByTier = Object.fromEntries(TIERS.map((t) => [t, 0]));
  for (const f of findings) if (f && f.tier in findingsByTier) findingsByTier[f.tier] += 1;
  return {
    id: row.id,
    createdAt: row.createdAt,
    provider: row.provider,
    model: row.model ?? null,
    requestKind: row.requestKind,
    payloadSha256: row.payloadSha256,
    payloadBytes: row.payloadBytes,
    action: row.action,
    findingCount: findings.length,
    findingsByTier,
    hasSentText: row.hasSentText === 1,
    answerId: row.answerId ?? null,
  };
}

const SUMMARY_COLUMNS = `g.id, g.created_at AS createdAt, g.provider, g.model, g.request_kind AS requestKind,
       g.payload_sha256 AS payloadSha256, g.payload_bytes AS payloadBytes, g.findings, g.action,
       (g.sent_text IS NOT NULL) AS hasSentText,
       (SELECT MIN(a.id) FROM ai_answer a WHERE a.guard_log_id = g.id) AS answerId`;

const positiveId = (value) => (Number.isSafeInteger(value) && value > 0 ? value : null);

/**
 * One page of guard_log, newest first.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{offset?: number, limit?: number}} [opts]
 * @returns {{total: number, offset: number, limit: number, hasMore: boolean, entries: object[]}}
 */
export function listGuardLog(db, { offset, limit } = {}) {
  const off = Number.isFinite(offset) && offset > 0 ? Math.floor(offset) : 0;
  const lim = Number.isFinite(limit) && limit > 0 ? Math.min(MAX_GUARD_LOG_PAGE, Math.floor(limit)) : DEFAULT_GUARD_LOG_PAGE;
  const total = db.prepare('SELECT COUNT(*) AS n FROM guard_log').get().n;
  const rows = db
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM guard_log g ORDER BY g.created_at DESC, g.id DESC LIMIT ? OFFSET ?`)
    .all(lim, off);
  return { total, offset: off, limit: lim, hasMore: off + rows.length < total, entries: rows.map(summaryOf) };
}

/**
 * One guard_log entry with its findings ({tier, rule, action, span, message})
 * and sent_text (null unless "Keep full sent text" was on); null when absent.
 */
export function getGuardLogEntry(db, id) {
  const key = positiveId(id);
  if (key === null) return null;
  const row = db.prepare(`SELECT ${SUMMARY_COLUMNS}, g.sent_text AS sentText FROM guard_log g WHERE g.id = ?`).get(key);
  if (!row) return null;
  return { ...summaryOf(row), findings: parseFindings(row.findings), sentText: row.sentText ?? null };
}

/** The guard_log id of an ai_answer (null for local answers or an unknown answer). */
export function guardLogIdForAnswer(db, answerId) {
  const key = positiveId(answerId);
  if (key === null) return null;
  return db.prepare('SELECT guard_log_id AS id FROM ai_answer WHERE id = ?').get(key)?.id ?? null;
}
