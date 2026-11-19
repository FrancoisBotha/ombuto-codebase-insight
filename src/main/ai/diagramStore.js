// ai_diagram / ai_diagram_citation in insight.db (epic 18 AIDIAG-002, FR-127).
// Like the other ai_* tables these are named only inside src/main/ai/ (NFR-018).
//
// Each generation is one ai_diagram row with provider, model, commit, the
// skeleton's SHA-256, the validated JSON, how many items validation dropped and
// the guard_log id of the request (NULL for local providers). Results are
// keyed by (commit_sha, kind, scope_ref, skeleton_sha256): lookupDiagram()
// returns the latest result for the commit, kind and scope (and question),
// and marks it out of date when its skeleton hash is not the current one.

const COLUMNS = `id, commit_sha AS commitSha, kind, scope_ref AS scopeRef, question, skeleton_sha256 AS skeletonSha256,
  provider, model, created_at AS createdAt, diagram_json AS diagramJson, dropped_count AS droppedCount, guard_log_id AS guardLogId`;

/**
 * Writes one diagram and its citations. Returns the ai_diagram id.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, kind: string, scopeRef?: string, question?: string|null, skeletonSha256: string,
 *          provider: string, model: string, createdAt: number, diagram: object, droppedCount: number,
 *          guardLogId?: number|null,
 *          citations?: Array<{ordinal: number, targetId: string, path: string, blobSha: string, startLine: number, endLine: number}>}} row
 */
export function insertDiagram(db, row) {
  const { commitSha, kind, scopeRef = '', question = null, skeletonSha256, provider, model, createdAt, diagram, droppedCount = 0, guardLogId = null, citations = [] } = row;
  if (!commitSha || !kind || !skeletonSha256 || !provider || !model) {
    throw new TypeError('insertDiagram: commitSha, kind, skeletonSha256, provider and model are required');
  }
  return db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO ai_diagram (commit_sha, kind, scope_ref, question, skeleton_sha256, provider, model, created_at, diagram_json, dropped_count, guard_log_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(commitSha, kind, scopeRef, question, skeletonSha256, provider, model, createdAt, JSON.stringify(diagram), droppedCount, guardLogId).lastInsertRowid,
    );
    const insertCitation = db.prepare(
      `INSERT INTO ai_diagram_citation (diagram_id, ordinal, target_id, path, blob_sha, start_line, end_line, is_valid)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    for (const c of citations) insertCitation.run(id, c.ordinal, c.targetId, c.path, c.blobSha, c.startLine, c.endLine);
    return id;
  })();
}

function hydrate(db, row) {
  if (!row) return null;
  const { diagramJson, ...rest } = row;
  const citations = db
    .prepare(
      `SELECT ordinal, target_id AS targetId, path, blob_sha AS blobSha, start_line AS startLine, end_line AS endLine
       FROM ai_diagram_citation WHERE diagram_id = ? ORDER BY ordinal`,
    )
    .all(row.id);
  return { ...rest, diagram: JSON.parse(diagramJson), citations };
}

/** One stored diagram by id, with its citations, or null. */
export function getDiagram(db, id) {
  return hydrate(db, db.prepare(`SELECT ${COLUMNS} FROM ai_diagram WHERE id = ?`).get(id));
}

/**
 * The stored result for a diagram request: the one keyed by the current
 * skeleton hash if there is one, else the latest for the commit, kind and
 * scope (and question, for kind question) marked outOfDate. Null when nothing
 * is stored.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, kind: string, scopeRef?: string, question?: string|null, skeletonSha256: string}} key
 * @returns {(object & {outOfDate: boolean}) | null}
 */
export function lookupDiagram(db, { commitSha, kind, scopeRef = '', question = null, skeletonSha256 }) {
  const questionClause = kind === 'question' ? 'AND question IS ?' : '';
  const params = kind === 'question' ? [commitSha, kind, scopeRef, question] : [commitSha, kind, scopeRef];
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM ai_diagram
       WHERE commit_sha = ? AND kind = ? AND scope_ref = ? ${questionClause}
       ORDER BY (skeleton_sha256 = ?) DESC, created_at DESC, id DESC LIMIT 1`,
    )
    .get(...params, skeletonSha256 ?? '');
  const found = hydrate(db, row);
  return found ? { ...found, outOfDate: found.skeletonSha256 !== skeletonSha256 } : null;
}
