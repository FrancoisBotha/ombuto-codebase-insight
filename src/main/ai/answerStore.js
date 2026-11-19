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

const RETRIEVAL_MODES = ['lexical', 'semantic', 'hybrid'];

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, question: string, answerMd: string, provider: string, model: string,
 *          createdAt: number, guardLogId?: number|null, retrievalMode?: 'lexical'|'semantic'|'hybrid',
 *          citations: Array<{ordinal: number, path: string, blobSha: string|null, startLine: number, endLine: number, isValid: boolean}>}} answer
 * @returns {number} the ai_answer id
 */
export function insertAnswer(db, answer) {
  const { commitSha, question, answerMd, provider, model, createdAt, guardLogId = null, citations = [] } = answer;
  const retrievalMode = answer.retrievalMode ?? 'lexical';
  if (!provider || !model) throw new TypeError('insertAnswer: provider and model are required');
  if (!RETRIEVAL_MODES.includes(retrievalMode)) {
    throw new TypeError(`insertAnswer: retrievalMode must be one of ${RETRIEVAL_MODES.join(', ')}`);
  }
  const insertAnswerStmt = db.prepare(
    `INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at, guard_log_id, retrieval_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCitation = db.prepare(
    `INSERT INTO ai_citation (answer_id, ordinal, path, blob_sha, start_line, end_line, is_valid)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  return db.transaction(() => {
    const id = Number(insertAnswerStmt.run(commitSha, question, answerMd, provider, model, createdAt, guardLogId, retrievalMode).lastInsertRowid);
    for (const c of citations) {
      if (!c.blobSha) continue;
      insertCitation.run(id, c.ordinal, c.path, c.blobSha, c.startLine, c.endLine, c.isValid ? 1 : 0);
    }
    return id;
  })();
}

/**
 * The Ask history for the repo (the database is per repo), newest first,
 * each answer with its citations in order.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha?: string, limit?: number}} [opts]  commitSha: only answers about that commit
 */
export function listAnswers(db, { commitSha, limit = 50 } = {}) {
  const answers = db
    .prepare(
      `SELECT id, commit_sha AS commitSha, question, answer_md AS answerMd, provider, model,
              created_at AS createdAt, guard_log_id AS guardLogId,
              COALESCE(retrieval_mode, 'lexical') AS retrievalMode
       FROM ai_answer
       WHERE (@commitSha IS NULL OR commit_sha = @commitSha)
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
    )
    .all({ commitSha: commitSha ?? null, limit: Math.max(1, Math.floor(limit)) });
  const citationsStmt = db.prepare(
    `SELECT ordinal, path, blob_sha AS blobSha, start_line AS startLine, end_line AS endLine, is_valid AS isValid
     FROM ai_citation WHERE answer_id = ? ORDER BY ordinal`,
  );
  return answers.map((a) => ({
    ...a,
    citations: citationsStmt.all(a.id).map((c) => ({ ...c, isValid: c.isValid === 1 })),
  }));
}
