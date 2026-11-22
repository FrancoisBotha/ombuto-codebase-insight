// Extractor version (epic 17 FR-105, Architecture §3).
//
// Extraction is incremental: parsed rows are keyed by blob SHA and reused, so
// an extractor that starts recording new facts would never see blobs it
// already parsed. EXTRACT_VERSION is the one place that says what the
// extractors produce. After each successful run the stage runner writes it to
// schema_meta key `extract_version`; a run that starts with a different (or
// missing) stored value starts from an empty database
// (src/worker/exclusionsRebuild.js), so the whole repo is parsed again once.
//
// Bump EXTRACT_VERSION in any ticket that changes what extraction writes for
// a blob or commit (new columns, new kinds, new raw_* tables).
//
// History: 1 = baseline (CDIAG-001). 2 = SQL DDL in raw_sql_statement (CDIAG-002).
// 3 = class fields / properties, visibility, type_text and raw_type_ref (CDIAG-003).
// 4 = the same for Java, C#, Go and Rust (CDIAG-004).
// 5 = docker-compose and Kubernetes infrastructure in raw_infra_node / raw_infra_link (CDIAG-006).
// 6 = call sites for TS/JS/TSX and Python in raw_call (CALLG-001), and for
//     Java, C#, Go and Rust (CALLG-002: version 6 had not been released yet,
//     so it was reused rather than bumped again).
// 7 = HTTP routes for Express, Fastify and NestJS in raw_route (CALLG-004).
// 8 = HTTP routes for Spring, ASP.NET Core, FastAPI and Flask (CALLG-005).
// 9 = declared state machines (XState, Python transitions) in
//     raw_state_machine / raw_state_transition (STAPI-001).
// 10 = guarded status assignments (TS/JS, Python, Java, C#) in
//      raw_status_assignment (STAPI-002).
// 11 = OpenAPI / Swagger files and operations in raw_openapi_file /
//      raw_openapi_operation (STAPI-007).
// 12 = program-main entry points in raw_entry_point, and the synthetic
//      `__main__` caller symbol of Python __main__ blocks and __main__.py
//      (FLOW-001).
// 13 = CLI command entry points (kind cli_command) in raw_entry_point:
//      commander, yargs, click, typer, argparse, cobra, clap, picocli and
//      System.CommandLine (FLOW-006).
// 14 = IPC (Electron ipcMain.handle / on) and worker message handler entry
//      points in raw_entry_point for TS / JS / TSX (FLOW-007).
// 15 = HTTP routes for Go net/http and gin, Rust axum, Django URLconf and
//      Koa in raw_route (FLOW-009).
// 16 = scheduled job and message consumer entry points in raw_entry_point
//      (Spring, Celery, NestJS, BullMQ, .NET hosted services) (FLOW-008).
// 17 = Ruby blobs parsed into raw_symbol / raw_function (classes, modules,
//      methods, constants; `::` / `#` / `.` qualified names) (RUBY-002).
// 18 = Ruby require_relative / require / load in raw_import (kinds
//      require_relative, require, load) (RUBY-003).
// 19 = Ruby call sites in raw_call (RUBY-004).
// 20 = Ruby attr_* fields and superclass / include / extend / prepend type
//      references in raw_symbol / raw_type_ref (RUBY-005).
// 21 = Ruby constant references with their lexical nesting in raw_import
//      (kind constant) (RAILS-001).
// 22 = Rails routes (framework rails) in raw_route for the config/routes.rb of
//      detected Rails app roots, and skipped dynamic routes in raw_route_skip
//      (RAILS-003).

/** Version of what the extract stages write. Bump to force a full re-parse. */
export const EXTRACT_VERSION = 22;

/** schema_meta key holding the version the database was last analysed with. */
export const EXTRACT_VERSION_KEY = 'extract_version';

/** Shown on Indexing (RUN_STARTED.rebuildReason) when the version changed. */
export const EXTRACT_UPGRADE_REASON =
  'The extractor was upgraded, so the whole repo is being re-parsed once. Later analyses are incremental again.';

/**
 * The stored extract_version, or null when the database has none.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {string|null}
 */
export function storedExtractVersion(db) {
  const row = db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(EXTRACT_VERSION_KEY);
  return row ? row.value : null;
}

/**
 * Records EXTRACT_VERSION in schema_meta (after a successful analysis).
 *
 * @param {import('better-sqlite3').Database} db
 */
export function recordExtractVersion(db) {
  db.prepare(
    'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(EXTRACT_VERSION_KEY, String(EXTRACT_VERSION));
}
