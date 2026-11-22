// The Insight tools' dedicated read-only connection (TOOLS-001, epic 36 §3.1).
//
// Tools never get the pipeline worker's writer or the main process's query
// connection: each caller opens this one. It is readonly at two levels:
// - the file is opened with `readonly: true, fileMustExist: true`, so the
//   connection can't write and never creates a database;
// - `PRAGMA query_only = ON` refuses writes on top (temp tables included).
//
// Only modules in src/main/ai/tools/ import this file; a boundary test
// (tests/unit/main/ai/tools/toolsDb.test.js) fails otherwise.
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { insightDbPath, repoId, SCHEMA_VERSION } from '../../../shared/db/insightDb.js';

/**
 * Opens the repo's insight.db for the tools.
 *
 * @param {string} repoPath  the repository work tree (resolved to insight.db as insightDb.js does)
 * @param {{userDataPath?: string}} [options]  overrides configureInsightDb()
 * @returns {import('better-sqlite3').Database}
 */
export function openToolsDb(repoPath, options = {}) {
  const dbPath = insightDbPath(repoId(repoPath), options);
  if (!fs.existsSync(dbPath)) throw new Error(`Insight tools: no analysis database for ${repoPath}`);
  return openToolsDbFile(dbPath);
}

/**
 * Opens an insight.db file for the tools, as openToolsDb does. The run_sql
 * query host (queryHost.js) opens the file of the caller's tools connection
 * with it.
 *
 * @param {string} dbPath
 * @returns {import('better-sqlite3').Database}
 */
export function openToolsDbFile(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    const version = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get()?.value;
    if (version !== String(SCHEMA_VERSION)) {
      throw new Error(`Insight tools: schema version ${version ?? 'none'} in ${dbPath}, expected ${SCHEMA_VERSION}; re-analyse the repository`);
    }
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** True for a connection opened by openToolsDb: readonly and query_only. */
export function isToolsConnection(db) {
  if (!db || db.open !== true || db.readonly !== true) return false;
  try {
    return db.pragma('query_only', { simple: true }) === 1;
  } catch {
    return false;
  }
}
