// Read-only inventory of the per-repo databases under <userData>/repos
// (epic 37 FR-204, NFR-071; DBTAB-001).
//
// One entry per folder whose name is a repo id (32 hex characters), with the
// folder's total size and, separately, a few statistics read straight off the
// database file:
//   - listDatabases() is the fast part: folders, sizes and recents data. With
//     { withStats: true } it also fills every row's statistics.
//   - databaseStats() fills one row, so the renderer can show the list at once
//     and fill rows as they arrive (a 1.3 GB file never blocks the list).
//
// The statistics come from a direct read-only SQLite open, not openInsightDb
// (whose readonly mode throws on a schema mismatch, and whose writable mode
// migrates or rebuilds). Nothing here migrates, writes or creates a file:
//   - A database with no -wal / -shm beside it (closed cleanly) is opened as
//     an immutable URI, so SQLite takes no locks and creates no -wal / -shm.
//   - A database whose -wal and -shm both exist (open in the app or the
//     worker) is opened plainly read-only; the files are already there, and a
//     read-only connection never checkpoints or deletes them.
// Only schema_meta is read, plus COUNTs on raw_snapshot and pipeline_run (both
// small); sizes come from the file system.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SCHEMA_VERSION, DB_FILE_NAME, REPOS_DIR_NAME, canMigrateInPlace } from '../../shared/db/insightDb.js';
import { EXTRACTOR_VERSION } from '../../worker/extractVersion.js';

import Database from 'better-sqlite3';

// better-sqlite3 accepts `file:` URIs (needed for immutable=1) only when this
// is set before its native addon loads. The addon loads lazily, on the first
// `new Database()`, which comes after every module has been evaluated. It
// changes nothing for plain file paths, which is all the rest of the app uses.
if (process.env.SQLITE_USE_URI === undefined) process.env.SQLITE_USE_URI = '1';

/** Every value `state` can take once a row's statistics are loaded. */
export const DATABASE_STATES = Object.freeze(['current', 'migrates_on_open', 'rebuilds_on_next_run', 'unreadable']);

export const MODELS_DIR_NAME = 'models';

const REPO_ID_FOLDER_RE = /^[0-9a-f]{32}$/;

/** True for a folder name that is a repo id: exactly 32 lowercase hex characters. */
export function isRepoIdFolderName(name) {
  return typeof name === 'string' && REPO_ID_FOLDER_RE.test(name);
}

function basenameOf(p) {
  const trimmed = String(p).replace(/[\\/]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return i >= 0 ? trimmed.slice(i + 1) : trimmed;
}

async function pathExists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Total size of every regular file under `dir` (recursive; symlinks are not followed). 0 when missing. */
export async function folderSize(dir) {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return folderSize(full);
      if (!entry.isFile()) return 0;
      try {
        return (await fsp.lstat(full)).size;
      } catch {
        return 0;
      }
    }),
  );
  return sizes.reduce((a, b) => a + b, 0);
}

function unreadable(error) {
  return {
    readable: false,
    repoRoot: null,
    snapshotCount: null,
    runCount: null,
    lastRunFinishedAt: null,
    schemaVersion: null,
    extractorVersion: null,
    state: 'unreadable',
    reason: null,
    error,
  };
}

function openReadOnly(dbFile) {
  const options = { readonly: true, fileMustExist: true, timeout: 1000 };
  if (fs.existsSync(`${dbFile}-wal`) && fs.existsSync(`${dbFile}-shm`)) {
    try {
      return new Database(dbFile, options);
    } catch {
      // e.g. a stale WAL index a read-only connection may not rebuild: read the main file as is.
    }
  }
  return new Database(`${pathToFileURL(dbFile).href}?mode=ro&immutable=1`, options);
}

function parseVersion(value) {
  if (value === undefined || value === null) return null;
  const n = Number(value);
  return Number.isInteger(n) && String(value).trim() !== '' ? n : value;
}

function toIso(seconds) {
  return typeof seconds === 'number' && Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

/** What the next open or run will do with a readable database, from its stored versions. */
function stateFor({ schemaVersion, extractorVersion, snapshotCount }, { currentSchema, currentExtractor, canMigrate }) {
  if (schemaVersion !== currentSchema) {
    const reason = { kind: 'schema', from: schemaVersion, to: currentSchema };
    return canMigrate(schemaVersion) ? { state: 'migrates_on_open', reason } : { state: 'rebuilds_on_next_run', reason };
  }
  // The stage runner re-parses everything when the stored extractor version
  // differs, or is missing from a database that already holds an analysis.
  if (extractorVersion !== currentExtractor && (extractorVersion !== null || (snapshotCount ?? 0) > 0)) {
    return { state: 'rebuilds_on_next_run', reason: { kind: 'extractor', from: extractorVersion, to: currentExtractor } };
  }
  return { state: 'current', reason: null };
}

/**
 * Statistics for one database file, read without migrating, writing or
 * creating anything. Never throws: a file that can't be read is `unreadable`.
 *
 * @param {string} dbFile  path of insight.db
 * @param {object} [options]  overrides for tests
 * @param {number} [options.schemaVersion=SCHEMA_VERSION]
 * @param {string} [options.extractorVersion=EXTRACTOR_VERSION]
 * @param {(v: unknown) => boolean} [options.canMigrate=canMigrateInPlace]
 */
export function readDatabaseStats(dbFile, options = {}) {
  const current = {
    currentSchema: options.schemaVersion ?? SCHEMA_VERSION,
    currentExtractor: options.extractorVersion ?? EXTRACTOR_VERSION,
    canMigrate: options.canMigrate ?? canMigrateInPlace,
  };
  if (!fs.existsSync(dbFile)) return unreadable(`no ${DB_FILE_NAME} in the folder`);

  let db;
  try {
    db = openReadOnly(dbFile);
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('schema_meta', 'raw_snapshot', 'pipeline_run')")
        .pluck()
        .all(),
    );
    if (!tables.has('schema_meta')) return unreadable('the database has no schema_meta table');
    const meta = Object.fromEntries(db.prepare('SELECT key, value FROM schema_meta').all().map((r) => [r.key, r.value]));
    const snapshotCount = tables.has('raw_snapshot') ? db.prepare('SELECT COUNT(*) FROM raw_snapshot').pluck().get() : null;
    const runs = tables.has('pipeline_run')
      ? db.prepare("SELECT COUNT(*) AS runCount, MAX(CASE WHEN status = 'done' THEN finished_at END) AS lastDone FROM pipeline_run").get()
      : { runCount: null, lastDone: null };

    const stored = {
      schemaVersion: parseVersion(meta.schema_version),
      extractorVersion: meta.extract_version ?? null,
      snapshotCount,
    };
    return {
      readable: true,
      repoRoot: meta.repo_root ?? null,
      snapshotCount,
      runCount: runs.runCount,
      lastRunFinishedAt: toIso(runs.lastDone),
      schemaVersion: stored.schemaVersion,
      extractorVersion: stored.extractorVersion,
      ...stateFor(stored, current),
      error: null,
    };
  } catch (err) {
    return unreadable(err?.message ?? String(err));
  } finally {
    if (db?.open) db.close();
  }
}

function recentsById(recents) {
  const map = new Map();
  for (const entry of Array.isArray(recents) ? recents : []) {
    if (entry && typeof entry.repoId === 'string') map.set(entry.repoId, entry);
  }
  return map;
}

/** The fast part of a row: folder, size and recents data; statistics still null. */
async function baseRow(reposDir, id, { recents, isOpen, isRunning }) {
  const dataDir = path.join(reposDir, id);
  const recent = recents.get(id) ?? null;
  const repoPath = recent?.path ?? null;
  const [sizeBytes, folderExists] = await Promise.all([folderSize(dataDir), repoPath ? pathExists(repoPath) : null]);
  return {
    repoId: id,
    name: recent ? recent.displayName || basenameOf(repoPath) : null,
    path: repoPath,
    tracked: recent !== null,
    folderExists,
    isOpen: Boolean(isOpen(id)),
    isRunning: Boolean(isRunning(id)),
    dataDir,
    dbPath: path.join(dataDir, DB_FILE_NAME),
    sizeBytes,
    statsLoaded: false,
    snapshotCount: null,
    runCount: null,
    lastRunFinishedAt: null,
    schemaVersion: null,
    extractorVersion: null,
    state: null,
    reason: null,
    error: null,
  };
}

/** Adds a row's statistics; an untracked row takes its name and path from schema_meta repo_root. */
async function withStatsFor(row, readStats) {
  const { repoRoot, readable: _readable, ...stats } = readStats(row.dbPath);
  const out = { ...row, ...stats, statsLoaded: true };
  if (!row.tracked && repoRoot) {
    out.name = basenameOf(repoRoot);
    out.path = repoRoot;
    out.folderExists = await pathExists(repoRoot);
  }
  return out;
}

function normaliseContext(options) {
  const { userDataPath, recents = [], isOpen = () => false, isRunning = () => false, readStats = readDatabaseStats } = options;
  if (typeof userDataPath !== 'string' || userDataPath === '') throw new TypeError('databaseInventory: userDataPath is required');
  return { userDataPath, reposDir: path.join(userDataPath, REPOS_DIR_NAME), recents: recentsById(recents), isOpen, isRunning, readStats };
}

/**
 * Every local repo database, largest first, with totals.
 *
 * @param {object} options
 * @param {string} options.userDataPath
 * @param {Array<{repoId: string, path: string, displayName: string}>} [options.recents]  recents.list()
 * @param {(repoId: string) => boolean} [options.isOpen]     the repo is open in the app
 * @param {(repoId: string) => boolean} [options.isRunning]  a worker run is in flight for it
 * @param {boolean} [options.withStats=false]  also read every row's statistics
 * @param {typeof readDatabaseStats} [options.readStats]  (tests)
 * @returns {Promise<{ databases: object[], totals: { count: number, databaseBytes: number, modelsBytes: number } }>}
 */
export async function listDatabases(options = {}) {
  const ctx = normaliseContext(options);
  let entries = [];
  try {
    entries = await fsp.readdir(ctx.reposDir, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const ids = entries.filter((e) => e.isDirectory() && isRepoIdFolderName(e.name)).map((e) => e.name);

  let databases = await Promise.all(ids.map((id) => baseRow(ctx.reposDir, id, ctx)));
  if (options.withStats === true) {
    const filled = [];
    for (const row of databases) filled.push(await withStatsFor(row, ctx.readStats));
    databases = filled;
  }
  databases.sort((a, b) => b.sizeBytes - a.sizeBytes || a.repoId.localeCompare(b.repoId));

  const modelsBytes = await folderSize(path.join(ctx.userDataPath, MODELS_DIR_NAME));
  return {
    databases,
    totals: {
      count: databases.length,
      databaseBytes: databases.reduce((sum, d) => sum + d.sizeBytes, 0),
      modelsBytes,
    },
  };
}

/**
 * One row with its statistics (the per-repo fill for the list).
 *
 * @param {object} options  as listDatabases, plus `repoId`
 * @returns {Promise<object>}
 */
export async function databaseStats(options = {}) {
  const { repoId } = options;
  if (!isRepoIdFolderName(repoId)) throw new TypeError(`databaseInventory: invalid repo id ${JSON.stringify(repoId)}`);
  const ctx = normaliseContext(options);
  const row = await baseRow(ctx.reposDir, repoId, ctx);
  return withStatsFor(row, ctx.readStats);
}
