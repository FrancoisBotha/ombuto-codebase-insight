// Extractor version (epic 17 FR-105, Architecture §3).
//
// What is stored is EXTRACTOR_VERSION: EXTRACT_VERSION plus the security rule
// and egress catalogue versions (SECF-003, EGRS-001), e.g.
// `22+security:javascript@1+python@1:3f9c0a1b2c3d`, and (XLAP-005) the
// anti-pattern rule, model and maturity versions. Extract files writes
// raw_security_match from the catalogue, so any rule change (even one nobody
// gave a new `version`) changes the stored value and re-matches every blob.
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
// 23 = security rule matches in raw_security_match, and the catalogue version
//      in the stored extractor version (SECF-003).
// 24 = Rails routes part 2: resources / resource, nesting, member /
//      collection, shallow, concerns, mount and draw(:name) files (RAILS-004).
// 25 = Rails initializer entry points (rule rails_initializer, with a synthetic
//      `__main__` caller) in raw_entry_point (RAILS-007).
import { loadCatalogues } from '../shared/security/catalogue.js';
import { loadCatalogues as loadEgressCatalogues } from '../shared/egress/catalogue.js';
import { loadAntipatternCatalogue } from '../shared/antipatterns/catalogue.js';

/** Version of what the extract stages write. Bump to force a full re-parse. */
// 26 = blob-keyed destination literals (EGRS-002).
// 27 = versioned duplication evidence boundary; rebuild raw/metric/report data.
// 28 = ordered source tokens and positioned, versioned duplication candidates.
// 29 = Rust free functions record raw_symbol.visibility (pub(crate) etc. as
//      package) for dead-code crate visibility (DEADC-006).
// 30 = JS / TS / TSX worker and service-worker script loads (new Worker,
//      new SharedWorker, serviceWorker.register) as dynamic raw_import rows (DEADC-011).
// 31 = Vue and Svelte <script> / <script setup> blocks parsed into raw_symbol,
//      raw_function, raw_import, raw_call and raw_fingerprint, with a synthetic
//      default export symbol for the component (DEADC-008).
// 32 = Python importlib.import_module / __import__ loads with a string literal in
//      raw_import (kind dynamic) (DEADC-010).
// 33 = TypeScript / TSX `export type * from` re-exports parse (the grammar lacks
//      them) and are recorded in raw_import as type_only (DEADC-014).
// 34 = anti-pattern rule matches in raw_antipattern_match (XLAP-008).
// 35 = raw_antipattern_match.anchor replaces local names by placeholders, so
//      renaming a local keeps a finding's fingerprint (XLAP-032, NFR-075).
// 36 = raw_antipattern_never_rejects: a blob's exports whose promise never
//      rejects, for floating-promise's cross-file excuse (XLAP-018).
// 37 = raw_fingerprint / raw_duplication_token rows carry duplication-v2
//      (DUPHL-001), so blobs parsed under v1 are fingerprinted again.
// 38 = raw_status_assignment.member_access: whether the assigned target is a
//      member access, for the inferred state machine precision rule (QFP-005).
// 39 = C blobs parsed into raw_symbol / raw_function (functions, struct / union /
//      enum, typedef, file-scope variables, function-like macros as kind macro),
//      and C files with macro-induced ERROR nodes kept as parsed with a
//      "parsed partially (macros)" parse_error (CCPP-002, epic 53 D2).
// 40 = C / C++ #include directives in raw_import (kinds include and
//      include_system) (CCPP-004).
// 41 = C++ blobs parsed into raw_symbol / raw_function (namespaces, classes,
//      structs, methods with out-of-line definitions qualified by their class,
//      templates, using-aliases, named lambdas; access-based is_exported and
//      visibility) (CCPP-003).
// 42 = C and C++ call sites in raw_call: free, qualified (`ns::f()`), `.` / `->`
//      and constructor calls (`new Foo()`, `Foo x()`, `Foo{}`) (CCPP-005).
// 43 = C struct / union and C++ class fields as field symbols, C++ bases (the
//      base clause as the class's type_text), method return types, member
//      prototype return types and friend classes, and C / C++ typedef aliases
//      in raw_type_ref (kind friend added) (CCPP-006).
// 44 = C / C++ entry points in raw_entry_point: c_main (main, wmain, WinMain,
//      wWinMain, with a synthetic symbol for one behind a calling-convention
//      macro), and CMake cmake_executable / cmake_test rows on CMakeLists.txt
//      and *.cmake blobs (CCPP-008).
export const EXTRACT_VERSION = 44;

/** Version of the bundled security rule catalogue (every rule file's content). */
export const SECURITY_CATALOGUE_VERSION = loadCatalogues().version;
export const EGRESS_CATALOGUE_VERSION = loadEgressCatalogues().version;
/**
 * Version of the anti-pattern rules, library models and maturity (XLAP-005,
 * epic 41 §3.3): `rules:…;models:…;maturity:…`. Any change to one of them
 * changes the stored extractor version, so every blob is re-matched.
 */
export const ANTIPATTERN_CATALOGUE_VERSION = loadAntipatternCatalogue().version;

/**
 * The stored extractor version for a given catalogue version.
 *
 * @param {string} catalogueVersion  from catalogue.js loadCatalogues().version
 * @param {string} egressVersion  from egress/catalogue.js loadCatalogues().version
 * @param {string} antipatternVersion  from antipatterns/catalogue.js loadAntipatternCatalogue().version
 * @returns {string}
 */
export function extractorVersion(
  catalogueVersion = SECURITY_CATALOGUE_VERSION,
  egressVersion = EGRESS_CATALOGUE_VERSION,
  antipatternVersion = ANTIPATTERN_CATALOGUE_VERSION,
) {
  return `${EXTRACT_VERSION}+security:${catalogueVersion}+egress:${egressVersion}+antipatterns:${antipatternVersion}`;
}

/** What schema_meta `extract_version` must hold for blob rows to be reused. */
export const EXTRACTOR_VERSION = extractorVersion(SECURITY_CATALOGUE_VERSION);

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
 * Records EXTRACTOR_VERSION in schema_meta (after a successful analysis).
 *
 * @param {import('better-sqlite3').Database} db
 */
export function recordExtractVersion(db) {
  db.prepare(
    'INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(EXTRACT_VERSION_KEY, EXTRACTOR_VERSION);
}
