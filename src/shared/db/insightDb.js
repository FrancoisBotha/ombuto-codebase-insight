// Per-repo analysis database (insight.db): location, creation and opening.
//
// Shared by the main process (read-only queries) and the pipeline worker (the
// only writer, NFR-003). It deliberately does not import `electron`: callers
// inject the userData folder once with configureInsightDb(), or per call.
//
// The schema is docs/Data Model/Schema.ddl, executed verbatim. The code
// follows the file; nothing in here hand-copies DDL (see CLAUDE.md).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

/**
 * Bump when Schema.ddl changes shape. Unless MIGRATIONS has an in-place step for
 * the stored version, a writable open on a mismatch deletes and recreates insight.db (its data is all derived from
 * git), and a readonly open throws. 2: raw_function.cognitive (FNCPX-001). 3: metric_file churn/ownership/
 * quality columns nullable (FNCPX-003). 4: pipeline_run.exclusions / excluded_files (EXCL-002).
 * 5: metric_dead_code.possible_dynamic_use (CQUAL-003).
 * 6: report_snapshot test_file_count / source_file_count / untested_file_count (CQUAL-006).
 * 7: raw_advisory_query (DEPHL-004).
 * 8: ix_raw_blame_range_commit / ix_raw_commit_committer for snapshot pruning (TREND-003).
 * 9: raw_sql_statement, metric_sql_table / metric_sql_column / metric_sql_relation (CDIAG-002).
 * 10: raw_symbol visibility / type_text, raw_type_ref (CDIAG-003).
 * 11: raw_code_chunk (SEMRET-003).
 * 12: retrieval_mode on Ask answers (SEMRET-005).
 * 13: metric_type_edge, metric_type_ref_count (CDIAG-005).
 * 14: leg on Ask citations (SEMRET-006).
 * 15: raw_infra_node, raw_infra_link, metric_infra_edge (CDIAG-006).
 * 16: AI-assisted diagram storage and its citations; the diagram request kind (AIDIAG-002).
 * 17: raw_call (CALLG-001).
 * 18: metric_call_edge, metric_call_external, metric_call_count, metric_call_file (CALLG-003).
 * 19: raw_route (CALLG-004).
 * 20: raw_state_machine, raw_state_transition (STAPI-001).
 * 21: raw_status_assignment (STAPI-002).
 * 22: metric_state_machine, metric_state_transition (STAPI-003).
 * 23: raw_openapi_file, raw_openapi_operation, metric_route_doc (STAPI-007).
 * 24: report_snapshot.ownership_risks (OVHS-006).
 * 25: the Share Report's AI narrative storage (SHARE-006).
 * 26: raw_entry_point (FLOW-001).
 * 27: ai_code_map and codemap guard request kind (CMAP-001).
 * 28: metric_entry_point, metric_entry_point_cap, metric_entry_point_user (FLOW-002).
 * 29: metric_flow_entry_file, metric_flow_file, metric_flow_input (FLOW-003).
 * 30: pipeline_run.stage_switches (PIPE-004). Migrated in place from 29 (MIGRATIONS below).
 * 31: raw_route_skip, metric_rails_app (RAILS-003). Migrated in place from 30.
 * 32: raw_security_match (SECF-003). Migrated in place from 31, from the statements in Schema.ddl.
 * 33: metric_security_finding (SECF-007). Migrated in place from 32, from Schema.ddl.
 * 34: Investigate's tool-call steps table, the answer mode column and the tool guard request kind (TOOLS-007).
 *     Migrated in place from 33 by adding what Schema.ddl has and the database lacks.
 * 35: metric_call_edge.via, callback / lifecycle edges (RAILS-006). Migrated in place from 34.
 * 36: raw_egress_literal (EGRS-002). Migrated in place from 35 using Schema.ddl.
 * 37: metric_egress_site / destination / declared (EGRS-003). Migrated from 36.
 * 38: the phone-home audit table (EGRS-008). Migrated from 37 by adding what Schema.ddl has.
 * 41: metric_file.undocumented_exports dropped (DUPACC-008). Migrated in place from 40.
 * 42: verified duplication groups (DUPACC-004): shared_tokens, instance token/offset spans.
 *     Migrated from 41 by rebuilding the (derived) group tables from Schema.ddl.
 * 43: the user_ layer and its dismissal table (XLAP-007). Migrated from 42 by adding what Schema.ddl has.
 * 44: metric_file.inline_test_modules / inline_test_start_line / inline_test_end_line (TSAFE-007), so the
 *     Tests tab lists inline-tested Rust files without reading source text (NFR-044). Migrated from 43 by
 *     adding what Schema.ddl has; the columns are NULL until Transform runs again.
 * 45: raw_antipattern_match (XLAP-008). Migrated from 44 by adding what Schema.ddl has.
 * 46: metric_antipattern_finding (XLAP-009). Migrated from 45 by adding what Schema.ddl has.
 * 47: raw_antipattern_never_rejects (XLAP-018). Migrated from 46 by adding what Schema.ddl has.
 * 48: metric_module_edge.test_only (STRAC-002). Migrated from 47 by adding what Schema.ddl has.
 * 49: raw_author.mailmap_name / mailmap_email, metric_author, metric_file.machine_lines / assisted_lines
 *     (AUTHID-002). Migrated from 48 by adding what Schema.ddl has; all NULL or empty until the next run.
 * 50: metric_dependency.registry_status (DEPCK-001). Migrated from 49 by adding what Schema.ddl has; older
 *     rows read 'not_checked' (the safe reading) until the next run.
 * 51: raw_status_assignment.member_access (QFP-005). Migrated from 50 by adding what Schema.ddl has; the
 *     extractor version changed with it, so the next run re-parses every blob and fills it.
 * 52: metric_dependency_skipped_lockfile (DEPFX-001). Migrated from 51 by adding what Schema.ddl has; empty
 *     until deps_secrets runs again, which it does on every analysis.
 */
export const SCHEMA_VERSION = 52;

/**
 * In-place migrations, keyed by the version they upgrade from. A writable
 * open of a database at a listed version applies the steps up to
 * SCHEMA_VERSION instead of rebuilding, so additive changes keep the
 * analysis (and its slow embeddings) intact. Each step must leave the
 * database matching Schema.ddl; any other version mismatch still rebuilds.
 */
const MIGRATIONS = Object.freeze({
  // DEPFX-001: a new per-commit metric_ table; deps_secrets fills it on the next run.
  51: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // QFP-005: raw_status_assignment.member_access (DEFAULT 0). EXTRACT_VERSION changed with it, so the
  // next run re-parses every blob and fills it.
  50: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // DEPCK-001: metric_dependency.registry_status (DEFAULT 'not_checked'); deps_secrets fills it on the next run.
  49: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // AUTHID-002: nullable raw_author / metric_file columns and the metric_author
  // table; Extract history and Transform fill them on the next run.
  48: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // STRAC-002: metric_module_edge.test_only (DEFAULT 0); Transform fills it on the next run.
  47: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // XLAP-018: a new blob-keyed table. Its rows come from Extract files, and the
  // extractor version changed with it, so the next run re-parses every blob.
  46: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // XLAP-009: a new per-commit metric_ table; Transform fills it on the next run.
  45: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // XLAP-008: a new blob-keyed table. Its rows come from Extract files, and the
  // extractor version changed with it, so the next run re-parses every blob.
  44: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // TSAFE-007: three nullable metric_file columns; Transform fills them on the next run.
  43: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // XLAP-007: the first user_ table, empty until the user dismisses a finding.
  42: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // DUPACC-004: groups gain shared_tokens, instances exact token/offset spans,
  // and distinct copies can share a physical start line. Old groups lack
  // verified common regions: they are dropped for reanalysis, never promoted.
  41: (db, { ddl }) => {
    db.exec(`DELETE FROM metric_duplication_evidence;
      DELETE FROM metric_duplication_analysis;
      DROP TABLE metric_duplication_instance;
      DROP TABLE metric_duplication_cluster;`);
    createFromDdl(db, ddl, 'metric_duplication_cluster');
    createFromDdl(db, ddl, 'metric_duplication_instance');
  },
  // DUPACC-008: the undocumented-exports metric is gone. Drop its metric_file
  // column and keep the rows; a database built from the newer Schema.ddl but
  // stamped 40 has no column to drop.
  40: (db) => {
    const cols = db.prepare("SELECT name FROM pragma_table_info('metric_file')").pluck().all();
    if (cols.includes('undocumented_exports')) db.exec('ALTER TABLE metric_file DROP COLUMN undocumented_exports');
  },
  // DUPACC-002: preserve grammar-significant layout alongside source tokens.
  39: (db, { ddl }) => {
    // Candidate rows are derived. Rebuild the key so equal hashes at different
    // token positions on one physical line remain distinct occurrences.
    db.exec('DROP TABLE raw_fingerprint');
    createFromDdl(db, ddl, 'raw_fingerprint', ['ix_raw_fingerprint_hash']);
    addMissingFromDdl(db, ddl);
    db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('extract_version', 'duplication_tokens_required')").run();
  },
  // DUPACC-001: invalidate candidate-only results; never promote them to evidence.
  38: (db, { ddl }) => {
    addMissingFromDdl(db, ddl);
    db.exec(`DELETE FROM raw_fingerprint;
      DELETE FROM metric_duplication_instance;
      DELETE FROM metric_duplication_cluster;
      INSERT OR REPLACE INTO schema_meta(key, value) VALUES ('extract_version', 'duplication-reanalysis-required');`);
  },
  // EGRS-008: a new AI-layer table, taken from Schema.ddl so this shared module names no ai_* table (NFR-018).
  37: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // EGRS-003: commit-keyed inventory; snapshot deletion cascades to all three.
  36: (db, { ddl }) => {
    for (const suffix of ['site', 'destination', 'declared']) {
      createFromDdl(db, ddl, `metric_egress_${suffix}`, suffix === 'site' ? ['ix_metric_egress_site_commit'] : []);
    }
  },
  // EGRS-002: blob-keyed, sanitised destination evidence.
  35: (db, { ddl }) => createFromDdl(db, ddl, 'raw_egress_literal', []),
  // PIPE-004: old runs read as '{}', meaning every stage ran.
  29: (db) => db.exec("ALTER TABLE pipeline_run ADD COLUMN stage_switches TEXT NOT NULL DEFAULT '{}'"),
  // RAILS-003: two new tables, as in Schema.ddl (EXTRACT_VERSION 22 re-parses the repo to fill them).
  // IF NOT EXISTS so a database built from a newer Schema.ddl but stamped 30 still migrates.
  30: (db) =>
    db.exec(`
      CREATE TABLE IF NOT EXISTS raw_route_skip (
          id              INTEGER PRIMARY KEY,
          blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
          framework       TEXT NOT NULL,
          reason          TEXT NOT NULL,
          line            INTEGER NOT NULL,
          text            TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ix_raw_route_skip_blob ON raw_route_skip(blob_sha);
      CREATE TABLE IF NOT EXISTS metric_rails_app (
          commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
          app_root        TEXT NOT NULL,
          detected_via    TEXT NOT NULL,
          route_count     INTEGER NOT NULL,
          skipped_route_count INTEGER NOT NULL,
          resolved_constant_count INTEGER NOT NULL,
          unresolved_constant_count INTEGER NOT NULL,
          PRIMARY KEY (commit_sha, app_root)
      );`),
  // SECF-003: a new blob-keyed table. Its rows come from Extract files, and the
  // extractor version changed with it, so the next run re-parses every blob.
  31: (db, { ddl }) => createFromDdl(db, ddl, 'raw_security_match', ['ix_raw_security_match_blob']),
  // SECF-007: a new per-commit table; Transform fills it on the next run.
  32: (db, { ddl }) => createFromDdl(db, ddl, 'metric_security_finding', ['ix_metric_security_finding_commit']),
  // TOOLS-007: a new AI-layer table and a new column with a default (old answers read as 'ask'),
  // both taken from Schema.ddl so this shared module names no ai_* table (NFR-018). The new
  // guard request kind needs no change: the column is plain TEXT.
  33: (db, { ddl }) => addMissingFromDdl(db, ddl),
  // RAILS-006: metric_call_edge.via, NULL on existing rows (Transform adds the callback / lifecycle edges on the next run).
  34: (db) => {
    const cols = db.prepare("SELECT name FROM pragma_table_info('metric_call_edge')").pluck().all();
    if (!cols.includes('via')) db.exec('ALTER TABLE metric_call_edge ADD COLUMN via TEXT');
  },
});

/** A column line of a create-table block as an ADD COLUMN definition, or null for a table constraint. */
function columnDefinition(line) {
  const def = line.replace(/\s--.*$/, '').trim().replace(/,$/, '').trim();
  if (def === '' || /^(?:PRIMARY\s+KEY|UNIQUE|FOREIGN\s+KEY|CHECK|CONSTRAINT)\b/i.test(def)) return null;
  return def;
}

/**
 * Brings a database up to Schema.ddl additively: creates each table (with its
 * indexes) that the database lacks, and adds each column a table lacks, from
 * the statements in the file. Columns added this way need a default or must
 * be nullable (SQLite's ADD COLUMN rules).
 */
export function addMissingFromDdl(db, ddl) {
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  for (const m of ddl.matchAll(/^CREATE TABLE (\w+) \(\r?\n([\s\S]*?)^\);/gm)) {
    const [, table, body] = m;
    if (!exists.get(table)) {
      db.exec(ddlStatement(ddl, 'TABLE', table));
      for (const ix of ddl.matchAll(new RegExp(`^CREATE (?:UNIQUE )?INDEX (\\w+) ON ${table}\\(`, 'gm'))) db.exec(ddlStatement(ddl, 'INDEX', ix[1]));
      continue;
    }
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const line of body.split(/\r?\n/)) {
      const def = columnDefinition(line);
      const name = def?.match(/^(\w+)/)?.[1];
      if (name && !have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
    }
  }
}

/**
 * The `CREATE TABLE <name> (...);` or `CREATE INDEX <name> ...;` statement
 * from Schema.ddl, verbatim, so a migration never hand-copies DDL.
 */
export function ddlStatement(ddl, kind, name) {
  // A table ends at the `);` line (column comments may hold `;`); an index is one line.
  const re = kind === 'TABLE'
    ? new RegExp(`^CREATE TABLE ${name} \\([\\s\\S]*?^\\);`, 'm')
    : new RegExp(`^CREATE (?:UNIQUE )?INDEX ${name}\\b[^;\\n]*;`, 'm');
  const m = re.exec(ddl);
  if (!m) throw new Error(`insightDb: Schema.ddl has no ${kind} ${name}`);
  return m[0];
}

/** Creates a table and its indexes from Schema.ddl unless the table already exists. */
function createFromDdl(db, ddl, table, indexes = []) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) return;
  db.exec(ddlStatement(ddl, 'TABLE', table));
  for (const ix of indexes) db.exec(ddlStatement(ddl, 'INDEX', ix));
}

/**
 * Whether a writable open of a database stored at `fromVersion` would migrate
 * it in place (true) rather than rebuild it. False for the current version,
 * newer versions and anything that isn't an integer. Used by the read-only
 * database inventory (DBTAB-001) to say what the next open will do.
 */
export function canMigrateInPlace(fromVersion) {
  const v = Number(fromVersion);
  if (fromVersion === null || fromVersion === undefined || fromVersion === '') return false;
  if (!Number.isInteger(v) || v >= SCHEMA_VERSION) return false;
  for (let s = v; s < SCHEMA_VERSION; s++) if (typeof MIGRATIONS[s] !== 'function') return false;
  return true;
}

/** Applies MIGRATIONS from `fromVersion` up; false when there is no in-place path. */
export function migrateInPlace(db, fromVersion, ddlPath) {
  if (!canMigrateInPlace(fromVersion)) return false;
  let v = Number(fromVersion);
  let ddl = null;
  const env = {
    get ddl() {
      if (ddl === null) ddl = fs.readFileSync(ddlPath, 'utf8');
      return ddl;
    },
  };
  db.transaction(() => {
    for (; v < SCHEMA_VERSION; v++) MIGRATIONS[v](db, env);
    db.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
  })();
  return true;
}

export const DB_FILE_NAME = 'insight.db';
export const REPOS_DIR_NAME = 'repos';

export const DEFAULT_DDL_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/Data Model/Schema.ddl',
);

const config = {
  userDataPath: null,
  ddlPath: DEFAULT_DDL_PATH,
};

/**
 * Set process-wide defaults. Main calls this once with
 * `app.getPath('userData')`; the worker gets the same value from main.
 */
export function configureInsightDb({ userDataPath, ddlPath } = {}) {
  if (userDataPath !== undefined) config.userDataPath = userDataPath;
  if (ddlPath !== undefined) config.ddlPath = ddlPath;
  return { ...config };
}

function resolveUserDataPath(opts = {}) {
  const p = opts.userDataPath ?? config.userDataPath;
  if (!p) {
    throw new Error('insightDb: userDataPath is not configured; call configureInsightDb({ userDataPath }) first');
  }
  return p;
}

// --- repo identity ----------------------------------------------------------

/**
 * Canonical form of a repository path: absolute, `.`/`..` resolved, forward
 * slashes, no trailing slash. On Windows the result is also lower-cased, since
 * the filesystem is case-insensitive and C:\Repo and c:/repo/ are one checkout.
 */
export function normaliseRepoPath(repoPath, { platform = process.platform } = {}) {
  if (typeof repoPath !== 'string' || repoPath.trim() === '') {
    throw new TypeError('insightDb: repoPath must be a non-empty string');
  }
  const isWindows = platform === 'win32';
  const impl = isWindows ? path.win32 : path.posix;
  let p = impl.normalize(impl.resolve(repoPath.trim()));
  p = p.replace(/\\/g, '/');
  // Strip trailing separators, but keep a bare root ("/" or "c:/").
  p = p.replace(/\/+$/, '');
  if (isWindows) {
    p = p.toLowerCase();
    if (/^[a-z]:$/.test(p)) p += '/';
  } else if (p === '') {
    p = '/';
  }
  return p;
}

/** Stable id for a checkout: SHA-256 of the normalised path, first 32 hex chars. */
export function repoId(repoPath, opts = {}) {
  const normalised = normaliseRepoPath(repoPath, opts);
  return crypto.createHash('sha256').update(normalised, 'utf8').digest('hex').slice(0, 32);
}

const REPO_ID_RE = /^[0-9a-f]{16,64}$/;

function assertRepoId(id) {
  if (typeof id !== 'string' || !REPO_ID_RE.test(id)) {
    throw new TypeError(`insightDb: invalid repo id ${JSON.stringify(id)}`);
  }
}

// --- paths -------------------------------------------------------------------

/** `<userData>/repos` */
export function reposRootDir(opts = {}) {
  return path.join(resolveUserDataPath(opts), REPOS_DIR_NAME);
}

/** `<userData>/repos/<repo-id>` */
export function repoDataDir(id, opts = {}) {
  assertRepoId(id);
  return path.join(reposRootDir(opts), id);
}

/** `<userData>/repos/<repo-id>/insight.db` */
export function insightDbPath(id, opts = {}) {
  return path.join(repoDataDir(id, opts), DB_FILE_NAME);
}

/** Deletes the repo's whole data folder (database, WAL and shm files). */
export function removeRepoData(id, opts = {}) {
  const dir = repoDataDir(id, opts);
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- open / create -----------------------------------------------------------

function applyPragmas(db) {
  // journal_mode is persistent in the file; on a readonly connection the
  // pragma reports the stored mode (always 'wal' for databases we created).
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
}

function readMeta(db) {
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_meta'")
    .get();
  if (!hasMeta) return null;
  return Object.fromEntries(db.prepare('SELECT key, value FROM schema_meta').all().map((r) => [r.key, r.value]));
}

function createSchema(db, { id, repoRoot, ddlPath }) {
  const ddl = fs.readFileSync(ddlPath, 'utf8');
  const insertMeta = () => {
    const stmt = db.prepare('INSERT INTO schema_meta (key, value) VALUES (?, ?)');
    stmt.run('schema_version', String(SCHEMA_VERSION));
    stmt.run('repo_id', id);
    stmt.run('repo_root', repoRoot);
    stmt.run('created_at', String(Math.floor(Date.now() / 1000)));
  };
  db.transaction(() => {
    db.exec(ddl);
    insertMeta();
  })();
}

function checkVersion(meta, dbPath) {
  const found = meta?.schema_version;
  if (found !== String(SCHEMA_VERSION)) {
    throw new Error(
      `insightDb: schema version mismatch in ${dbPath}: found ${found ?? 'none'}, expected ${SCHEMA_VERSION}`,
    );
  }
}

/**
 * Open (or create) the insight.db for a repository.
 *
 * @param {string} repoPath  absolute path of the git work tree
 * @param {object} [options]
 * @param {boolean} [options.readonly=false]  open for main-process queries; never creates or
 *   deletes, and throws on a schema version mismatch. A writable open rebuilds a mismatched file.
 * @param {string}  [options.userDataPath]     overrides configureInsightDb()
 * @param {string}  [options.ddlPath]          overrides the Schema.ddl location
 * @returns {import('better-sqlite3').Database}
 */
export function openInsightDb(repoPath, options = {}) {
  const { readonly = false } = options;
  const ddlPath = options.ddlPath ?? config.ddlPath;
  const repoRoot = normaliseRepoPath(repoPath);
  const id = repoId(repoPath);
  const dbPath = insightDbPath(id, options);

  if (readonly) {
    if (!fs.existsSync(dbPath)) {
      throw new Error(`insightDb: no database for repo ${repoRoot} at ${dbPath}`);
    }
    const db = new Database(dbPath, { readonly: true });
    try {
      applyPragmas(db);
      checkVersion(readMeta(db), dbPath);
    } catch (err) {
      db.close();
      throw err;
    }
    return db;
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  let db = new Database(dbPath);
  try {
    applyPragmas(db);
    const meta = readMeta(db);
    if (meta === null) {
      createSchema(db, { id, repoRoot, ddlPath });
    } else if (meta.schema_version !== String(SCHEMA_VERSION) && !migrateInPlace(db, meta.schema_version, ddlPath)) {
      // insight.db holds only data derived from git, so an out-of-date file
      // with no in-place migration is discarded and rebuilt (OPINV-010).
      const found = meta.schema_version ?? 'none';
      db.close();
      try {
        deleteDbFiles(dbPath);
      } catch (err) {
        throw new Error(
          `insightDb: schema version mismatch in ${dbPath} (found ${found}, expected ${SCHEMA_VERSION}) and the old database could not be deleted: ${err?.message ?? err}`,
          { cause: err },
        );
      }
      db = new Database(dbPath);
      applyPragmas(db);
      createSchema(db, { id, repoRoot, ddlPath });
    }
  } catch (err) {
    if (db.open) db.close();
    throw err;
  }
  return db;
}

/** Removes a database file and its WAL/shared-memory companions. */
function deleteDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}
