// Rebuild from empty when the exclusions change (epic 15 FR-095, epic 14
// TREND-001).
//
// Extract files is incremental: a blob already in raw_blob is reused, and
// earlier commits' rows stay in the database. That is only sound while every
// run applies the same exclusions. A run whose exclusion set differs from the
// previous run's (pipeline_run.exclusions of the latest run, whatever its
// status) therefore starts from an empty database, so paths the new list
// excludes leave no raw_* row behind, and paths it no longer excludes are
// extracted in full.
//
// Main already removes the repo's data folder when the saved list differs
// from the last *completed* run's (src/main/repo/openRepo.js). This is the
// worker's own guard: it also covers a failed or cancelled run with another
// list, and any caller that starts a run without going through main.
import { exclusionsKey } from '../shared/files/pathExclusions.js';
import { EXTRACTOR_VERSION, storedExtractVersion } from './extractVersion.js';

/**
 * The exclusion patterns the latest pipeline_run applied, or null when the
 * database has no run yet (or the stored value is unreadable).
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {string[]|null}
 */
export function previousRunExclusions(db) {
  const row = db.prepare('SELECT exclusions FROM pipeline_run ORDER BY id DESC LIMIT 1').get();
  if (!row) return null;
  try {
    const list = JSON.parse(row.exclusions);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** True when a previous run exists and applied a different exclusion set. */
export function exclusionsChangedSinceLastRun(db, exclusions) {
  const previous = previousRunExclusions(db);
  return previous !== null && exclusionsKey(previous) !== exclusionsKey(exclusions);
}

/**
 * True for a user_* table (Architecture §3, epic 41 §7): user decisions such
 * as dismissals, not analysis data, so a rebuild carries them across.
 */
const isUserTable =(name) => name.startsWith('user_');

/**
 * Empties every analysis table, leaving the schema, schema_meta and the user_*
 * tables in place: a freshly created insight.db that already holds the user's
 * decisions (FR-105). user_* tables have no foreign keys in or out, so keeping
 * their rows never blocks the deletes. One transaction; foreign keys are
 * deferred to commit, by which point every analysis table is empty. FTS5
 * shadow tables are left to their virtual table, cleared with 'delete-all'.
 *
 * @param {import('better-sqlite3').Database} db
 */
export function clearAnalysisData(db) {
  const tables = db
    .prepare("SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
    .all();
  const plain = tables
    .filter((t) => t.type === 'table' && t.name !== 'schema_meta' && !isUserTable(t.name))
    .map((t) => t.name);
  const virtual = tables
    .filter((t) => t.type === 'virtual')
    .map((t) => ({ name: t.name, sql: db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").get(t.name)?.sql ?? '' }))
    .filter((t) => /\busing\s+fts5\b/i.test(t.sql))
    .map((t) => t.name);
  const quote = (name) => `"${name.replace(/"/g, '""')}"`;
  db.transaction(() => {
    db.pragma('defer_foreign_keys = ON');
    for (const name of plain) db.prepare(`DELETE FROM ${quote(name)}`).run();
    for (const name of virtual) db.prepare(`INSERT INTO ${quote(name)}(${quote(name)}) VALUES ('delete-all')`).run();
  })();
}

/**
 * Clears the database when `exclusions` differ from the previous run's.
 * Returns true when it did.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string[]} exclusions  the run's normalised patterns
 */
export function rebuildIfExclusionsChanged(db, exclusions) {
  if (!exclusionsChangedSinceLastRun(db, exclusions)) return false;
  clearAnalysisData(db);
  return true;
}

// Extractor version (epic 17 FR-105, src/worker/extractVersion.js): the same
// reasoning applies when the extractors change what they record. Reused blob
// rows would lack the new facts, so the run starts from an empty database.

/**
 * True when the database holds earlier analysis that was not made with
 * EXTRACTOR_VERSION (EXTRACT_VERSION plus the security catalogue version):
 * the stored extract_version differs, or is missing while a
 * pipeline_run exists. A fresh database (no run yet) has nothing to rebuild.
 *
 * @param {import('better-sqlite3').Database} db
 */
export function extractVersionChanged(db) {
  const stored = storedExtractVersion(db);
  if (stored === EXTRACTOR_VERSION) return false;
  if (stored !== null) return true;
  return db.prepare('SELECT 1 FROM pipeline_run LIMIT 1').get() !== undefined;
}

/**
 * Clears the database when it was analysed with another extractor version.
 * Returns true when it did. schema_meta is kept; the stage runner records the
 * new version once the run finishes.
 *
 * @param {import('better-sqlite3').Database} db
 */
export function rebuildIfExtractVersionChanged(db) {
  if (!extractVersionChanged(db)) return false;
  clearAnalysisData(db);
  return true;
}
