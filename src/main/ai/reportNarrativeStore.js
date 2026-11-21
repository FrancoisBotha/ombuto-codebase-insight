// ai_report_narrative in insight.db (epic 22 SHARE-006, FR-154). Like the
// other ai_* tables it is named only inside src/main/ai/ (NFR-018).
//
// One narrative per analysed commit and section set: the key is the SHA-256 of
// the selected sections (in report order, the narrative itself left out) and
// the include-names option, so the same choice exported again reuses the
// stored text and a different choice gets its own. Saving replaces the row
// (Regenerate).
import crypto from 'node:crypto';
import { normaliseReportSections, REPORT_SECTION_KEYS } from '../../shared/report/reportSections.js';

/**
 * The sections key of a report choice.
 *
 * @param {string[]} sections
 * @param {boolean} includeNames
 */
export function narrativeSectionsKey(sections, includeNames) {
  const keys = normaliseReportSections(sections, REPORT_SECTION_KEYS).filter((k) => k !== 'narrative');
  const canonical = JSON.stringify({ sections: keys, includeNames: includeNames === true });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

const COLUMNS = `commit_sha AS commitSha, sections_key AS sectionsKey, provider, model, text,
  guard_log_id AS guardLogId, created_at AS createdAt`;

/**
 * The stored narrative for a commit and sections key, or null.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} sectionsKey
 */
export function getNarrative(db, commitSha, sectionsKey) {
  return db.prepare(`SELECT ${COLUMNS} FROM ai_report_narrative WHERE commit_sha = ? AND sections_key = ?`).get(commitSha, sectionsKey) ?? null;
}

/**
 * Stores (or replaces) the narrative for a commit and sections key.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, sectionsKey: string, provider: string, model: string, text: string,
 *          guardLogId?: number|null, createdAt: number}} row
 */
export function saveNarrative(db, { commitSha, sectionsKey, provider, model, text, guardLogId = null, createdAt }) {
  if (!commitSha || !sectionsKey || !provider || !model || typeof text !== 'string' || text === '') {
    throw new TypeError('saveNarrative: commitSha, sectionsKey, provider, model and text are required');
  }
  db.prepare(
    `INSERT INTO ai_report_narrative (commit_sha, sections_key, provider, model, text, guard_log_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (commit_sha, sections_key) DO UPDATE SET
       provider = excluded.provider, model = excluded.model, text = excluded.text,
       guard_log_id = excluded.guard_log_id, created_at = excluded.created_at`,
  ).run(commitSha, sectionsKey, provider, model, text, Number.isInteger(guardLogId) ? guardLogId : null, createdAt);
  return getNarrative(db, commitSha, sectionsKey);
}
