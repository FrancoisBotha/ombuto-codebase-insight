// Ask answers in insight.db (epic 10 ASK-006, FR-064): ai_answer and
// ai_citation. This module and the rest of src/main/ai/ are the only code
// that reads or writes ai_* (NFR-018).
//
// guard_log_id is set for remote answers (Epic 11 GUARD-004): the guard_log
// row of the request that produced the stored answer. It stays NULL for local
// providers, which don't pass through the outbound guard. A citation whose file isn't in the
// commit has no blob to reference (ai_citation.blob_sha is a foreign key to
// raw_blob), so it can't be stored; it stays in the answer text and in the
// Ask result as invalid. Every other citation is stored, valid or not.
//
// retrieval_mode (epic 16 SEMRET-005, FR-102) is the Ask retrieval mode the
// answer used: lexical, semantic or hybrid. Answers stored without one read
// as lexical.
//
// ai_citation.leg (SEMRET-006, FR-103) is the retrieval leg of the snippets a
// citation overlaps: 'lexical', 'semantic' or 'lexical+semantic'; NULL when it
// overlaps none (or for citations stored before epic 16).
//
// mode (epic 36 TOOLS-007, FR-202) is 'ask' for the fixed-retrieval Ask graph
// and 'investigate' for the tool-calling graph (../investigateGraph.js); old
// answers read as 'ask'. An investigate answer's steps are stored with it, in
// the same transaction, in ai_tool_call (one row per tool call, in order). They
// are written here, on the AI service's writer, never on the tools' read-only
// connection (epic 36 §3.1).

const RETRIEVAL_MODES = ['lexical', 'semantic', 'hybrid'];
export const ANSWER_MODES = Object.freeze(['ask', 'investigate']);
export const TOOL_CALL_STATUSES = Object.freeze(['ok', 'error', 'timeout', 'rejected', 'withheld']);
const GUARD_DECISIONS = ['sent', 'redacted', 'withheld'];
const CITATION_LEGS = ['lexical', 'semantic', 'lexical+semantic'];

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, question: string, answerMd: string, provider: string, model: string,
 *          createdAt: number, guardLogId?: number|null, retrievalMode?: 'lexical'|'semantic'|'hybrid', mode?: 'ask'|'investigate',
 *          citations: Array<{ordinal: number, path: string, blobSha: string|null, startLine: number, endLine: number, isValid: boolean,
 *                            leg?: 'lexical'|'semantic'|'lexical+semantic'|null}>,
 *          toolCalls?: Array<{seq: number, tool: string, args: unknown, status: string, rows?: number|null, truncated?: boolean,
 *                             resultJson?: string|null, guardDecision?: string|null, guardLogId?: number|null,
 *                             durationMs: number, createdAt: number}>}} answer
 * @returns {number} the ai_answer id
 */
export function insertAnswer(db, answer) {
  const { commitSha, question, answerMd, provider, model, createdAt, guardLogId = null, citations = [], toolCalls = [] } = answer;
  const retrievalMode = answer.retrievalMode ?? 'lexical';
  const mode = answer.mode ?? 'ask';
  if (!provider || !model) throw new TypeError('insertAnswer: provider and model are required');
  if (!RETRIEVAL_MODES.includes(retrievalMode)) {
    throw new TypeError(`insertAnswer: retrievalMode must be one of ${RETRIEVAL_MODES.join(', ')}`);
  }
  if (!ANSWER_MODES.includes(mode)) throw new TypeError(`insertAnswer: mode must be one of ${ANSWER_MODES.join(', ')}`);
  if (mode !== 'investigate' && toolCalls.length > 0) throw new TypeError('insertAnswer: only investigate answers have tool calls');
  const insertAnswerStmt = db.prepare(
    `INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, guard_log_id, retrieval_mode, mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertToolCall = db.prepare(
    `INSERT INTO ai_tool_call (answer_id, seq, tool, args_json, status, rows, truncated, result_json, guard_decision, guard_log_id, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCitation = db.prepare(
    `INSERT INTO ai_citation (answer_id, ordinal, path, blob_sha, start_line, end_line, is_valid, leg)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return db.transaction(() => {
    const id = Number(insertAnswerStmt.run(commitSha, question, answerMd, provider, model, createdAt, guardLogId, retrievalMode, mode).lastInsertRowid);
    for (const c of citations) {
      if (!c.blobSha) continue;
      const leg = CITATION_LEGS.includes(c.leg) ? c.leg : null;
      insertCitation.run(id, c.ordinal, c.path, c.blobSha, c.startLine, c.endLine, c.isValid ? 1 : 0, leg);
    }
    for (const t of toolCalls) {
      if (!TOOL_CALL_STATUSES.includes(t.status)) throw new TypeError(`insertAnswer: tool call status must be one of ${TOOL_CALL_STATUSES.join(', ')}`);
      insertToolCall.run(
        id,
        t.seq,
        String(t.tool ?? ''),
        typeof t.args === 'string' ? JSON.stringify(t.args) : JSON.stringify(t.args ?? {}),
        t.status,
        Number.isInteger(t.rows) ? t.rows : null,
        t.truncated ? 1 : 0,
        typeof t.resultJson === 'string' ? t.resultJson : null,
        GUARD_DECISIONS.includes(t.guardDecision) ? t.guardDecision : null,
        Number.isInteger(t.guardLogId) ? t.guardLogId : null,
        Math.max(0, Math.round(t.durationMs ?? 0)),
        t.createdAt,
      );
    }
    return id;
  })();
}

const ANSWER_COLUMNS = `id, commit_sha AS commitSha, question, answer_md AS answerMd, provider, model,
       created_at AS createdAt, guard_log_id AS guardLogId,
       COALESCE(retrieval_mode, 'lexical') AS retrievalMode, COALESCE(mode, 'ask') AS mode`;

function withCitations(db, answers) {
  const citationsStmt = db.prepare(
    `SELECT ordinal, path, blob_sha AS blobSha, start_line AS startLine, end_line AS endLine, is_valid AS isValid, leg
     FROM ai_citation WHERE answer_id = ? ORDER BY ordinal`,
  );
  return answers.map((a) => {
    const out = { ...a, citations: citationsStmt.all(a.id).map((c) => ({ ...c, isValid: c.isValid === 1 })) };
    // An investigate answer reloads with its steps (TOOLS-008), for Ask's Steps list.
    if (a.mode === 'investigate') out.steps = listToolCalls(db, a.id).map((t) => ({ ...t, label: toolStepLabel(t) }));
    return out;
  });
}

/** "Step 2 · list_chokepoints · 14 rows", as the Investigate graph labels its steps. */
function toolStepLabel({ seq, tool, status, rows }) {
  const what = status === 'ok' ? `${rows ?? 0} ${rows === 1 ? 'row' : 'rows'}` : status;
  return `Step ${seq} · ${tool} · ${what}`;
}

/**
 * The Ask history for the repo (the database is per repo), newest first,
 * each answer with its citations in order (each with its retrieval leg).
 * Investigate answers also carry their steps (listToolCalls, each with its
 * "Step N · tool · rows" label).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha?: string, limit?: number}} [opts]  commitSha: only answers about that commit
 */
export function listAnswers(db, { commitSha, limit = 50 } = {}) {
  const answers = db
    .prepare(
      `SELECT ${ANSWER_COLUMNS}
       FROM ai_answer
       WHERE (@commitSha IS NULL OR commit_sha = @commitSha)
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
    )
    .all({ commitSha: commitSha ?? null, limit: Math.max(1, Math.floor(limit)) });
  return withCitations(db, answers);
}

/**
 * One stored answer with its citations, in the same shape as listAnswers, or
 * null when there is none with that id ("Ask again with…", SEMRET-006).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} id
 */
export function getAnswer(db, id) {
  if (!Number.isInteger(id)) return null;
  const row = db.prepare(`SELECT ${ANSWER_COLUMNS} FROM ai_answer WHERE id = ?`).get(id);
  return row ? withCitations(db, [row])[0] : null;
}

/**
 * The steps of an investigate answer in order (TOOLS-007): [] for an Ask
 * answer. args and result are parsed back from their JSON.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} answerId
 */
export function listToolCalls(db, answerId) {
  if (!Number.isInteger(answerId)) return [];
  const parse = (text) => {
    if (typeof text !== 'string') return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  };
  return db
    .prepare(
      `SELECT seq, tool, args_json AS argsJson, status, rows, truncated, result_json AS resultJson,
              guard_decision AS guardDecision, guard_log_id AS guardLogId, duration_ms AS durationMs, created_at AS createdAt
       FROM ai_tool_call WHERE answer_id = ? ORDER BY seq`,
    )
    .all(answerId)
    .map(({ argsJson, resultJson, truncated, ...t }) => ({ ...t, truncated: truncated === 1, args: parse(argsJson), result: parse(resultJson) }));
}
