-- =============================================================================
-- Ombuto Codebase Insight: per-repo analysis database (SQLite, better-sqlite3)
-- Location: <userData>/repos/<repo-id>/insight.db   (WAL mode, foreign_keys ON)
-- Source:   docs/Architecture/Architecture.md §3
--
-- CANONICAL SCHEMA. Any ticket that adds, removes or changes a table, column
-- or index updates this file in the same ticket (see CLAUDE.md).
-- tests/unit/schema.test.js executes this file and enforces the layer rules.
--
-- Layers (each derived only from the layer(s) below it):
--   raw_*     extracted facts: files/blobs, parse output, git history,
--             lockfiles, registry/OSV lookups. No interpretation.
--   metric_*  transformed metrics, computed from raw_* (and earlier metric_*).
--   report_*  scores, hotspot ranking, risks, one snapshot per analysed commit.
--   ai_*      AI output, tagged with provider/model/commit. QUARANTINED:
--             nothing in raw_*/metric_*/report_* may reference ai_* or guard_log.
--   guard_log outbound AI request audit log (Architecture §5).
--   pipeline_*, schema_meta: bookkeeping for the ETL worker.
--   user_*    user decisions (e.g. finding dismissals, epic 41 §7). Written
--             only by user actions in the app, never by the ETL.
--             No foreign keys in or out: joined to findings by fingerprint
--             at read time (src/main/queries/antipatternDismissals.js).
--             Kept across extractor-version resets (FR-105: the reset path
--             carries them into the fresh database). Removed by Delete data
--             and Forget repository (epic 37), both deliberate deletions.
--
-- Keys: parse output is keyed by blob SHA and history by commit SHA, so
-- re-runs extract only new blobs/commits (incremental extraction). Metrics and
-- reports are keyed by the analysed commit (raw_snapshot.commit_sha).
--
-- Conventions: timestamps are INTEGER unix epoch seconds (*_at); booleans are
-- INTEGER 0/1 (is_*/has_*); JSON is stored as TEXT; line numbers are 1-based
-- and inclusive; paths are repo-relative with forward slashes.
--
-- Not stored here: settings and recent repos (electron-store), API keys
-- (Electron safeStorage). Secret values are never stored, only masked previews.
--
-- Viewer note: Ombuto Code's ER diagram parser reads this file with a regex.
-- Keep each table a plain create-table block, one column per line, with no
-- IF NOT EXISTS, no STRICT suffix, and no closing-paren-semicolon inside a
-- table body. Don't write example create-table statements in comments either:
-- the parser would pick them up as tables.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- -----------------------------------------------------------------------------
-- Bookkeeping
-- -----------------------------------------------------------------------------

-- extract_version is EXTRACT_VERSION (src/worker/extractVersion.js), written
-- after each successful run. A run that finds another value, or none while
-- pipeline_run has rows, starts from an empty database (FR-105).
CREATE TABLE schema_meta (
    key             TEXT PRIMARY KEY,       -- schema_version | repo_id | repo_root | created_at | extract_version
    value           TEXT NOT NULL
);

-- One row per analysed commit. Metrics and reports hang off this. Snapshots
-- are kept, and raw rows no snapshot references pruned, by the retention rule
-- in src/worker/snapshotRetention.js (Architecture §3, FR-088).
CREATE TABLE raw_snapshot (
    commit_sha      TEXT PRIMARY KEY,
    branch          TEXT,                   -- NULL when detached
    committed_at    INTEGER NOT NULL,
    analysed_at     INTEGER NOT NULL,
    history_since   INTEGER                 -- start of history window; NULL = full history
);

CREATE TABLE pipeline_run (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    started_at      INTEGER NOT NULL,
    finished_at     INTEGER,
    status          TEXT NOT NULL,          -- running | done | failed | cancelled
    error           TEXT,
    exclusions      TEXT NOT NULL DEFAULT '[]', -- JSON array of the normalised exclusion patterns applied (epic 15, FR-094)
    excluded_files  INTEGER,                -- tracked files at HEAD removed by exclusions; NULL until extract_files has counted them
    stage_switches  TEXT NOT NULL DEFAULT '{}' -- JSON {id: {state, fromCommit}} per stage switch (epic 32, PIPE-004); ids: extract_history | extract_blame | dependencies | secret_scan | ai_enrichment | embed_code; state: ran | off | carried (copied from fromCommit) | off_global; '{}' = an older run, all ran
);

CREATE TABLE pipeline_stage (
    run_id          INTEGER NOT NULL REFERENCES pipeline_run(id) ON DELETE CASCADE,
    stage           TEXT NOT NULL,          -- extract_files | extract_history | extract_blame | transform | deps_secrets | load_reporting | ai_enrichment | embed_code
    status          TEXT NOT NULL,          -- pending | running | done | failed | skipped
    started_at      INTEGER,
    finished_at     INTEGER,
    rows_written    INTEGER,
    error           TEXT,                   -- failure or skip reason (also 'Off for this repo' for a stage switched off, epic 32); on a done stage, a non-fatal warning
    PRIMARY KEY (run_id, stage)
);

-- -----------------------------------------------------------------------------
-- raw_*: files and parse output (stage 1, Extract files)
-- -----------------------------------------------------------------------------

CREATE TABLE raw_blob (
    blob_sha        TEXT PRIMARY KEY,
    language        TEXT,                   -- javascript | typescript | tsx | python | java | c_sharp | go | rust | sql | c | cpp (a .h file is c, or cpp when the analysed commit has any C++ source file, epic 53 D1) | vue | svelte (Vue / Svelte: the script blocks are parsed with the JS / TS grammar, DEADC-008); NULL = not parsed
    size_bytes      INTEGER NOT NULL,
    line_count      INTEGER NOT NULL,
    is_binary       INTEGER NOT NULL DEFAULT 0,
    is_generated    INTEGER NOT NULL DEFAULT 0,  -- minified, vendored or generated code
    parse_status    TEXT NOT NULL,          -- parsed | skipped | error (a C/C++ file with macro-induced syntax errors is parsed when a clean definition remains, epic 53 D2)
    parse_error     TEXT                    -- the error; for a parsed C/C++ file 'parsed partially (macros): …' (the Pipeline screen counts these), else NULL
);

-- Static destination evidence, sanitised before persistence (EGRS-002).
CREATE TABLE raw_egress_literal (
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    line            INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('url', 'host', 'ip', 'env_name', 'config_key', 'csp')),
    value           TEXT NOT NULL,
    host            TEXT,
    is_local        INTEGER NOT NULL DEFAULT 0 CHECK (is_local IN (0, 1)),
    PRIMARY KEY (blob_sha, line, kind, value)
);

-- File content, used for FTS and the file view. Text blobs only.
CREATE TABLE raw_blob_content (
    blob_sha        TEXT PRIMARY KEY REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    content         TEXT NOT NULL
);

-- The file tree of each analysed commit: path -> blob.
CREATE TABLE raw_tree_entry (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha),
    PRIMARY KEY (commit_sha, path)
);
CREATE INDEX ix_raw_tree_entry_blob ON raw_tree_entry(blob_sha);

-- Full-text index over file content (Ask retrieval, Architecture §4).
CREATE VIRTUAL TABLE raw_content_fts USING fts5(
    content,
    content = 'raw_blob_content',
    content_rowid = 'rowid',
    tokenize = "unicode61 tokenchars '_'"
);

CREATE TRIGGER trg_raw_blob_content_ai AFTER INSERT ON raw_blob_content BEGIN
    INSERT INTO raw_content_fts(rowid, content) VALUES (new.rowid, new.content);
END;

CREATE TRIGGER trg_raw_blob_content_ad AFTER DELETE ON raw_blob_content BEGIN
    INSERT INTO raw_content_fts(raw_content_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
END;

-- Declarations found by tree-sitter (classes, functions, methods, types, ...).
CREATE TABLE raw_symbol (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    parent_id       INTEGER REFERENCES raw_symbol(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,          -- class | interface | struct | union | enum | function | method | field | property | variable | type | typedef | module | namespace (C++) | macro (C/C++ function-like #define, no raw_function row) | table | view (SQL)
    name            TEXT NOT NULL,
    qualified_name  TEXT,                   -- e.g. Foo.bar; C++ net::http::Client::send (overloads share it)
    is_exported     INTEGER NOT NULL DEFAULT 0,
    has_doc         INTEGER NOT NULL DEFAULT 0,  -- preceded by a doc comment
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    visibility      TEXT,                   -- public | protected | private | package (Java package-private, C# internal, Rust pub(crate)) for class members; NULL = not a member, or a language without it
    type_text       TEXT                    -- field / property type or function / method return type as written; a C++ class / struct / union's base clause as written, access and virtual kept ('public Named, protected virtual Tracked', CCPP-006); NULL = not annotated
);
CREATE INDEX ix_raw_symbol_blob ON raw_symbol(blob_sha);
CREATE INDEX ix_raw_symbol_name ON raw_symbol(name);

-- Type references written in a symbol's declaration (CDIAG-003, FR-108):
-- a class's or interface's extends / implements (embeds for Go struct
-- embedding; mixin for Ruby include / extend / prepend, RUBY-005, whose
-- superclass is extends), and every named type inside a field's or property's type
-- (field_type) or a function's or method's return type (return_type). C and
-- C++ (CCPP-006): a C++ class's bases are extends, its `friend class X;`
-- declarations friend, and the return types of its member prototypes
-- return_type of the class; C struct / union and C++ class fields are
-- field_type; a typedef's aliased type is a field_type of the typedef (no
-- type relationship itself: Transform follows it for fields typed by the
-- typedef name). The target is the name as written ('Base',
-- 'models.Auditable', 'JSX.Element', 'ns::Counter'), without type arguments;
-- builtins and type parameters are left out. Rules per language in
-- src/worker/parse/languages/. Resolution to repo symbols is a transform's
-- job.
CREATE TABLE raw_type_ref (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    symbol_id       INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,  -- owning symbol
    kind            TEXT NOT NULL,          -- extends | implements | embeds | mixin | field_type | return_type | friend (C++)
    target_name     TEXT NOT NULL,          -- as written
    line            INTEGER NOT NULL
);
CREATE INDEX ix_raw_type_ref_blob ON raw_type_ref(blob_sha);
CREATE INDEX ix_raw_type_ref_symbol ON raw_type_ref(symbol_id);

-- Call sites (CALLG-001, FR-128): every call inside a function, method or
-- accessor body, owned by the innermost enclosing function / method /
-- property symbol (calls in an anonymous callback belong to the function
-- around it). Calls at module level, in class bodies outside a method (field
-- initialisers) and in decorators outside every function have no caller and
-- are not recorded. The callee is the name as written (`find` in
-- `this.repo.find(id)`), the receiver the expression before it as written
-- (`this.repo`; NULL for a plain call). Calls whose callee has no name (an
-- IIFE, a call of a call's result, a subscript) are skipped. Rules per
-- language in src/worker/parse/languages/. Resolution to repo symbols is a
-- transform's job. Ruby (RUBY-004) records two callees that are not the name
-- as written: `send(:x)` / `public_send` / `__send__` with a literal name is
-- a call to x, and `Foo.new` (kind new) is a call to initialize.
CREATE TABLE raw_call (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    caller_symbol_id INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,  -- enclosing function / method / property
    callee_name     TEXT NOT NULL,          -- as written, without receiver or arguments
    receiver_text   TEXT,                   -- as written (`this`, `self.repo`, `console`); NULL = no receiver; C++ qualified call `ns::f()`: the qualifier `ns` (`::` for the global scope)
    kind            TEXT NOT NULL,          -- call | method | new | await (await wins over call / method; the receiver still shows which); C/C++: call = no object (qualified calls included), method = through . or ->, new = constructor (new Foo(), Foo x(), Foo{})
    line            INTEGER NOT NULL        -- line of the callee name
);
CREATE INDEX ix_raw_call_blob ON raw_call(blob_sha);
CREATE INDEX ix_raw_call_caller ON raw_call(caller_symbol_id);
CREATE INDEX ix_raw_call_callee ON raw_call(callee_name);

-- HTTP routes a blob declares (CALLG-004, FR-130), one row per method and
-- full path: Express and Fastify (app.METHOD(path, handler), Express routers
-- mounted with use() and app.route() chains, fastify.route({...}), Fastify
-- plugins registered with a prefix) and NestJS (@Controller prefix combined
-- with @Get / @Post / ... on its methods). Prefixes are applied only when the
-- mount or registration is in the same file; a router or plugin mounted
-- from another file keeps the path relative to it. handler_symbol_id is the
-- handler when it is a named function or method declared in the same blob;
-- otherwise it is NULL and handler_text (always set) holds the handler's
-- source text: an inline function, or a name to resolve later. FLOW-009
-- adds Go net/http (HandleFunc / Handle, Go 1.22 "METHOD /path" patterns)
-- and gin (Group prefixes), Rust axum (route() chains, nest() prefixes),
-- Django URLconf (path() / re_path(), include() of lists in the same file;
-- class-based views as one row per HTTP method handler, or ALL with handler
-- text Cls.dispatch when the class is elsewhere) and Koa (@koa/router /
-- koa-router, prefix option and nested routers). RAILS-003 adds Rails
-- (framework rails): the config/routes.rb of each Rails app root that
-- Extract files detects in the commit (epic 31 §3), with the scope paths
-- applied; handler_text is controller#action with the controller module
-- applied (`admin/users#index`) and handler_symbol_id is always NULL (the
-- action is in another file). Rules per framework in
-- src/worker/parse/routes/.
CREATE TABLE raw_route (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    framework       TEXT NOT NULL,          -- express | fastify | nestjs | koa | spring | aspnetcore | fastapi | flask | django | nethttp | gin | axum | rails
    method          TEXT NOT NULL,          -- GET | POST | PUT | DELETE | PATCH | OPTIONS | HEAD | ALL
    path            TEXT NOT NULL,          -- full path with prefixes applied, leading slash, no trailing slash (`/api/users/:id`)
    handler_symbol_id INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- NULL = inline or not declared in this blob (always for rails: Transform resolves the controller action into metric_entry_point)
    handler_text    TEXT NOT NULL,          -- source text as written (`listUsers`, `UsersController.findOne`, an inline arrow), capped; rails: `admin/users#index`
    line            INTEGER NOT NULL        -- line of the method call or method decorator; rails: a route drawn from config/routes/<name>.rb has the line of the draw call
);
CREATE INDEX ix_raw_route_blob ON raw_route(blob_sha);
CREATE INDEX ix_raw_route_handler ON raw_route(handler_symbol_id);

-- Route declarations a rule skipped because they are dynamic (RAILS-003,
-- epic 31 §3 and NFR-062), one row per skipped route call, so Indexing can
-- show "N routes (M skipped as dynamic)". Rails only so far
-- (src/worker/parse/routes/rails.js): a route call under a loop (.each /
-- .times / for ...), under a conditional (if / unless / case / ?:, such as an
-- ENV check), with a computed path, handler or scope value (variable), or a
-- static call the rule cannot read (unreadable).
CREATE TABLE raw_route_skip (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    framework       TEXT NOT NULL,          -- rails
    reason          TEXT NOT NULL,          -- loop | conditional | variable | unreadable
    line            INTEGER NOT NULL,       -- line of the skipped route call (of the draw call for one in a drawn file)
    text            TEXT NOT NULL           -- first line of the call as written, capped
);
CREATE INDEX ix_raw_route_skip_blob ON raw_route_skip(blob_sha);

-- Entry points a blob declares other than HTTP routes (FLOW-001, epic 27
-- FR-167; HTTP routes stay in raw_route). FLOW-001 records program mains
-- (kind main): Go func main in package main, Rust fn main in src/main.rs and
-- src/bin/*.rs, Java public static void main(String[]), C# static Main and
-- top-level statements, the Python if __name__ == "__main__" block and
-- __main__.py, and the files a package.json names in main, bin and exports
-- (and its Electron main entry). FLOW-008 adds scheduled jobs (kind job:
-- Spring @Scheduled, Celery @app.task / @shared_task, NestJS @Cron /
-- @Interval, .NET BackgroundService.ExecuteAsync / IHostedService.StartAsync)
-- and message consumers (kind message: Spring @KafkaListener /
-- @RabbitListener / @JmsListener, NestJS @MessagePattern / @EventPattern,
-- BullMQ new Worker labelled with the queue name). package.json rows sit on the package.json
-- blob, with handler_text the entry file's path relative to the
-- package.json folder, resolved by Transform. Top-level code: the Python
-- __main__ block and __main__.py have a synthetic `__main__` function
-- symbol (raw_symbol, no raw_function row) that owns their calls in
-- raw_call. A NULL handler_symbol_id marks top-level code with no caller
-- symbol (C# top-level statements, package.json entry files): reach falls
-- back to the import graph from the entry file. FLOW-006 adds CLI commands
-- (kind cli_command, label the command name): commander and yargs, click,
-- typer and argparse sub-parsers with set_defaults(func=...), cobra, clap
-- derive subcommands matched to their match-arm dispatch, picocli and
-- System.CommandLine SetHandler. An inline CLI handler (lambda, closure)
-- points at the function holding it, which owns its calls; a handler that
-- does not resolve in the file keeps its reference in handler_text. A
-- BullMQ worker whose processor is inline or a separate file also has a
-- NULL handler. Ruby (RUBY-007): ruby_main is a top-level
-- `if __FILE__ == $0` / `$PROGRAM_NAME` block and ruby_bin a bin/ or exe/
-- script, both with a synthetic `__main__` symbol; a gemspec's executables
-- are ruby_bin rows on the gemspec blob, handler_text `<bindir>/<name>`
-- resolved by Transform. rake_task (Rakefile, *.rake; label the full task
-- name, `db:migrate`) and thor (desc + public method of a Thor subclass)
-- are cli_command rows. Rails (RAILS-007, epic 31): rails_initializer is
-- the top level of a config/initializers/*.rb file (kind main, synthetic
-- `__main__` symbol), written on the path alone and kept by Transform only
-- inside a detected Rails app root. active_job / sidekiq (`perform`, kind
-- job), action_mailer (public mailer methods, kind event) and action_cable
-- (public channel methods, kind message) belong to the same rule family but
-- need the repo's superclass chains, so Transform derives them from
-- raw_symbol and raw_type_ref straight into metric_entry_point
-- (src/worker/transform/railsFramework.js). C / C++ (CCPP-008, epic 53):
-- c_main is a file-scope main, wmain, WinMain or wWinMain definition (one
-- the symbol extractor drops, `int WINAPI WinMain(...)`, gets a synthetic
-- function symbol of that name); a CMakeLists.txt / *.cmake blob holds one
-- cmake_executable row (kind main, label `add_executable(<name>)`) per C /
-- C++ source an add_executable lists literally, handler_text its path
-- relative to the CMake file's folder (`/<path>` from the repo root), and a
-- cmake_test row (kind test, label `add_test(<name>)`) per add_test,
-- handler_text the command; Transform resolves both. Rules
-- per language in src/worker/parse/entryPoints/.
CREATE TABLE raw_entry_point (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    kind            TEXT NOT NULL,          -- main | http_route | cli_command | job | message | ipc | event | public_api | test | user
    rule            TEXT NOT NULL,          -- go_main | rust_main | java_main | csharp_main | csharp_top_level | python_main_block | python_main_module | package_main | package_bin | package_exports | electron_main | commander | yargs | click | typer | argparse | cobra | clap | picocli | system_commandline | spring_scheduled | spring_kafka_listener | spring_rabbit_listener | spring_jms_listener | celery_task | nestjs_cron | nestjs_interval | nestjs_message_pattern | nestjs_event_pattern | bullmq_worker | dotnet_background_service | dotnet_hosted_service | ruby_main | ruby_bin | rake_task | thor | rails_initializer | c_main | cmake_executable | cmake_test | active_job | sidekiq | action_mailer | action_cable (the last four derived by Transform, see above)
    label           TEXT NOT NULL,          -- shown in the UI (`func main`, `App.main`, `bin tool`, `Electron main`, a CLI command name, `kafka: orders`, a BullMQ queue name)
    handler_symbol_id INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- NULL = top-level code with no caller symbol (import-level fallback)
    handler_text    TEXT NOT NULL,          -- handler's qualified name, `<module>` for the blob's own top level, the package.json entry file, or an unresolved CLI handler as written
    line            INTEGER NOT NULL        -- line of the declaration, the first top-level statement, the package.json entry, the CLI command / handler registration, or the job / listener annotation or decorator
);
CREATE INDEX ix_raw_entry_point_blob ON raw_entry_point(blob_sha);
CREATE INDEX ix_raw_entry_point_handler ON raw_entry_point(handler_symbol_id);

-- State machines a blob declares (STAPI-001, epic 20 FR-136), read from
-- literal definitions only: XState createMachine / setup(...).createMachine /
-- Machine (TS, JS, TSX; Machine only when the file imports xstate) and Python
-- `transitions` Machine(...) and its extension classes (only when the file
-- imports transitions). name is the XState `id` or the transitions `name=`;
-- otherwise the model class (`self.machine = Machine(model=self, ...)`), the
-- variable the machine is assigned to, or `machine@L<line>`. Parts built
-- from non-literal values (variables, spreads, calls, computed keys) are
-- skipped; a machine whose whole config is not a literal is not recorded.
-- Rules in src/worker/parse/stateMachines/.
CREATE TABLE raw_state_machine (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    kind            TEXT NOT NULL,          -- xstate | transitions
    name            TEXT NOT NULL,          -- machine id / name (see above)
    initial_state   TEXT,                   -- NULL = not declared or not a literal
    state_names     TEXT NOT NULL,          -- JSON array in source order; nested XState states as dotted paths (`red.walk`)
    line            INTEGER NOT NULL        -- line of the createMachine / Machine call
);
CREATE INDEX ix_raw_state_machine_blob ON raw_state_machine(blob_sha);

-- One row per event, source and target of a declared machine. XState: each
-- `on` entry (string target, { target }, or an array of guarded
-- alternatives, one row each); targets resolved to dotted paths (sibling,
-- `.child`, `#id`); a root-level `on` has source '*'. transitions: each
-- [trigger, source, dest] list or { trigger, source, dest } dict / dict(...);
-- a list of sources gives one row per source, source '*' is kept as '*',
-- dest '=' becomes the source.
CREATE TABLE raw_state_transition (
    id              INTEGER PRIMARY KEY,
    machine_id      INTEGER NOT NULL REFERENCES raw_state_machine(id) ON DELETE CASCADE,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    event           TEXT NOT NULL,          -- XState event type / transitions trigger
    source_state    TEXT NOT NULL,          -- dotted state path, or '*' = any state
    target_state    TEXT,                   -- dotted state path; NULL = targetless (XState) or internal (dest None)
    line            INTEGER NOT NULL        -- line of the event key or of the list / dict entry
);
CREATE INDEX ix_raw_state_transition_machine ON raw_state_transition(machine_id);
CREATE INDEX ix_raw_state_transition_blob ON raw_state_transition(blob_sha);

-- Guarded status assignments a blob makes (STAPI-002, epic 20 FR-137), for
-- the inferred state machines the transform builds per enum and field. One
-- row per assignment of an enum member (`Status.PAID`, qualifier starting
-- with a capital) or a string literal to a field, when the assignment sits
-- under a guard on the same field (same receiver, `this` / `self` / none
-- treated alike): an if / elif test (==, ===, is, equals, ||, in,
-- [..].includes, EnumSet.of(..).contains, C# `is A or B`), a switch / match
-- case on the field (fall-through labels included; default / `_` skipped),
-- or an arm of a Java / C# switch expression on the field that is assigned
-- back to it. Java getStatus() / setStatus(x) count as the field `status`.
-- Assignments with no guard on the same field are not recorded. member_access
-- tells a field write from a bare (often local) name. TS, JS,
-- TSX, Python, Java and C#. Rules in src/worker/parse/statusAssignments/.
CREATE TABLE raw_status_assignment (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    enum_name       TEXT,                   -- qualifier of the assigned member (`OrderStatus`); NULL = string literal values
    field_name      TEXT NOT NULL,          -- field or property as written (`status`, `Status`)
    member_access   INTEGER NOT NULL DEFAULT 0,  -- 1 = target has a receiver (`this.status`, `self.state`, `o.status`) or is a Java setter call; 0 = a bare name (QFP-005)
    guard_values    TEXT NOT NULL,          -- JSON array of the guard's member names / strings, in source order
    assigned_value  TEXT NOT NULL,          -- member name (`PAID`) or string value
    function_name   TEXT,                   -- enclosing function / method; NULL = top level or anonymous
    line            INTEGER NOT NULL        -- line of the assignment (of the arm for a switch expression)
);
CREATE INDEX ix_raw_status_assignment_blob ON raw_status_assignment(blob_sha);

-- Security rule matches in a blob (SECF-003, epic 29 FR-174 / FR-177,
-- NFR-057). Extract files runs the bundled rule catalogue
-- (src/shared/security/rules/<catalogue>.json, matcher.js) against each
-- parsed blob: call and query rules for the blob's language, regex rules for
-- config files by path. One row per match. Locations, rule ids and evidence
-- kinds only, never source text; the UI reads lines from raw_blob_content.
-- symbol_id is the innermost raw_symbol of the blob whose lines contain the
-- match; NULL = top-level code. The catalogue version is part of the
-- extractor version (src/worker/extractVersion.js), so a rule change
-- re-matches every blob once.
CREATE TABLE raw_security_match (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    rule_id         TEXT NOT NULL,          -- catalogue rule id (`js-child-process-exec`, `py-sql-string`)
    start_line      INTEGER NOT NULL,       -- 1-based first line of the matched call / node
    end_line        INTEGER NOT NULL,       -- 1-based last line
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- enclosing symbol, NULL = top level
    arg_kind        TEXT,                   -- literal | nonliteral | interpolated | source; NULL = pattern-only match
    sanitised       INTEGER NOT NULL DEFAULT 0,  -- 1 = a sanitiser sits on the argument's path
    suppressed_inline INTEGER NOT NULL DEFAULT 0  -- 1 = `insight-ignore: <rule-id>` on the match's first line or the line above
);
CREATE INDEX ix_raw_security_match_blob ON raw_security_match(blob_sha);

-- Anti-pattern rule matches in a blob (XLAP-008, epic 41 §3.6 / §7, FR-207,
-- NFR-076). Extract files runs the anti-pattern engine
-- (src/shared/antipatterns/engine.js) on the tree it already parsed, for
-- every parsed blob whose language has a concept adapter (JS family, Python,
-- Ruby). Every rule runs whatever its maturity; Transform applies maturity,
-- the production-only filter and the other suppressions. One row per match.
-- Rule ids, locations, kinds and names only, never source text; the UI reads
-- lines from raw_blob_content. symbol_id is the raw_symbol of the enclosing
-- function; NULL = top-level code. The catalogue, model and maturity versions
-- are part of the extractor version (src/worker/extractVersion.js), so a rule
-- change re-matches every blob once.
CREATE TABLE raw_antipattern_match (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    rule_id         TEXT NOT NULL,          -- catalogue rule id (`async/floating-promise`)
    start_line      INTEGER NOT NULL,       -- 1-based first line of the matched construct
    end_line        INTEGER NOT NULL,       -- 1-based last line
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- enclosing function, NULL = top level
    evidence        TEXT NOT NULL,          -- JSON array of the matched and enclosing records: kinds and names only
    basis           TEXT NOT NULL CHECK (basis IN ('resolved', 'name')),  -- how the matched call was identified
    anchor          TEXT NOT NULL,          -- hash of the normalised evidence, line-independent (fingerprint input)
    suppressed_inline INTEGER NOT NULL DEFAULT 0  -- 1 = `insight-ignore: <rule-id>` on the match's first line or the line above
);
CREATE INDEX ix_raw_antipattern_match_blob ON raw_antipattern_match(blob_sha);

-- Exported functions of a blob whose promise never rejects (XLAP-018, epic 41
-- §3.5, labelling round 1: callee-never-rejects). Extract files asks the
-- anti-pattern concept adapter for the blob's export facts
-- (src/shared/antipatterns/concepts/index.js exportFacts; JS family only): an
-- exported async function whose every await is inside a try whose catch
-- doesn't throw, or an exported function returning only `p.then(ok, fail)`,
-- `p.catch(fn)`, `Promise.resolve(<literal>)` or such a same-file function.
-- Transform reads them for a rule's cross-file excuse
-- (antipatternFindings.js awaitedImportsNeverReject): a dropped call whose
-- callee awaits only these exports gives no finding. One row per name; names
-- only, never source text (NFR-076).
CREATE TABLE raw_antipattern_never_rejects (
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    name            TEXT NOT NULL,          -- the exported name (`getHealthScore`)
    PRIMARY KEY (blob_sha, name)
);

-- OpenAPI / Swagger files a blob holds (STAPI-007, epic 20 FR-142, NFR-040;
-- rules in src/worker/parse/openapi.js). A candidate is a .yml / .yaml blob
-- with `openapi:` or `swagger:` as a root key (read with the vendored
-- tree-sitter-yaml grammar), or a .json blob whose root object has an
-- "openapi" or "swagger" key (read with JSON.parse). One row per candidate.
-- A file over OPENAPI_MAX_BYTES (2 MiB), or a YAML file over
-- OPENAPI_MAX_YAML_LINES (32767, the YAML grammar's row limit), is not
-- parsed: status too_large, counted, no operations. A file that fails to
-- parse is status unparsed with the error. Local `#/...` $refs are
-- resolved; any other $ref (a URL or
-- another file) is skipped and counted in remote_ref_count. base_paths holds
-- the path prefixes routes are matched under: the path part of each
-- servers[].url (OpenAPI 3; host dropped, {variables} from their defaults)
-- or basePath (Swagger 2); '' = no prefix.
CREATE TABLE raw_openapi_file (
    blob_sha        TEXT PRIMARY KEY REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    format          TEXT NOT NULL,          -- openapi | swagger (the root key)
    spec_version    TEXT,                   -- value of the root key (`3.0.3`, `2.0`); NULL when too_large or unparsed
    status          TEXT NOT NULL,          -- parsed | too_large | unparsed
    base_paths      TEXT NOT NULL,          -- JSON array of path prefixes (`["/v1"]`, `[""]`); `[]` unless parsed
    operation_count INTEGER NOT NULL,       -- raw_openapi_operation rows of the blob
    remote_ref_count INTEGER NOT NULL,      -- $refs not starting with `#`, skipped
    error           TEXT                    -- unparsed: the parse error; too_large: which limit; NULL when parsed
);

-- Operations an OpenAPI / Swagger file declares (STAPI-007, FR-142): one row
-- per method (get, put, post, delete, options, head, patch, trace) under
-- `paths`, including path items and operations reached through a local $ref.
CREATE TABLE raw_openapi_operation (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    method          TEXT NOT NULL,          -- GET | PUT | POST | DELETE | OPTIONS | HEAD | PATCH | TRACE
    path            TEXT NOT NULL,          -- key under `paths` as written, without the base path (`/orders/{id}`)
    operation_id    TEXT,                   -- the operation's operationId; NULL = none written
    line            INTEGER NOT NULL        -- line of the method key (in the $ref target when referenced)
);
CREATE INDEX ix_raw_openapi_operation_blob ON raw_openapi_operation(blob_sha);

-- Raw complexity inputs per function/method symbol, counted from the AST so the
-- transform stage never re-parses. The per-language node lists are documented
-- in src/worker/parse/languages/.
CREATE TABLE raw_function (
    symbol_id       INTEGER PRIMARY KEY REFERENCES raw_symbol(id) ON DELETE CASCADE,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    param_count     INTEGER NOT NULL,
    line_count      INTEGER NOT NULL,
    decision_points INTEGER NOT NULL,       -- if / loop / case / catch / && / || / ?: nodes
    max_nesting     INTEGER NOT NULL,
    nesting_weight  INTEGER NOT NULL,       -- decision points weighted by nesting depth
    cognitive       INTEGER NOT NULL        -- SonarSource cognitive complexity, computed at parse time
);
CREATE INDEX ix_raw_function_blob ON raw_function(blob_sha);

-- Imports as written, one row per import statement (per language in
-- src/worker/parse/imports/). Ruby constant references (RAILS-001, epic 31
-- FR-184) are rows too, rather than a separate table: kind = 'constant',
-- specifier the constant path as written ('User', 'Admin::UsersController',
-- '::Foo'), and imported_names repurposed as the lexical nesting the
-- reference appears in (Ruby's Module.nesting, innermost first, e.g.
-- ["Admin::UsersController","Admin"]; [] at the top level). One row per
-- specifier and nesting per blob, at its first line. Only epic 31's Zeitwerk
-- resolver, inside detected Rails apps, turns them into metric_import_edge rows.
CREATE TABLE raw_import (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    specifier       TEXT NOT NULL,          -- as written: './util' | 'react' | 'java.util.List' | Ruby constant 'Admin::Users'
    kind            TEXT NOT NULL,          -- static | dynamic (JS import(), JS worker / service-worker scripts; Python importlib.import_module / __import__ with a string literal) | require | type_only | using | use | mod | extern_crate | require_relative | load (Ruby: require too) | constant (Ruby constant reference) | include (C / C++ #include "x") | include_system (C / C++ #include <x>)
    imported_names  TEXT,                   -- JSON array of names; NULL = whole module; for kind constant, the JSON array nesting (innermost first)
    line            INTEGER NOT NULL
);
CREATE INDEX ix_raw_import_blob ON raw_import(blob_sha);

CREATE TABLE raw_todo (
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    line            INTEGER NOT NULL,
    tag             TEXT NOT NULL,          -- TODO | FIXME | HACK | XXX
    text            TEXT NOT NULL,
    PRIMARY KEY (blob_sha, line)
);

-- Rolling hashes over normalised token windows, input to duplication clustering.
CREATE TABLE raw_fingerprint (
    start_token     INTEGER,
    end_token       INTEGER,
    algorithm_version TEXT NOT NULL DEFAULT 'legacy',
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    hash            INTEGER NOT NULL,
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    PRIMARY KEY (blob_sha, start_line, hash, start_token)
);
CREATE INDEX ix_raw_fingerprint_hash ON raw_fingerprint(hash);

-- Table DDL read from SQL blobs (CDIAG-002, FR-106; src/worker/parse/sqlDdl.js):
-- one row per create, alter action, rename or drop of a table, and one
-- 'unparsed' row per table statement that could not be read (counted, never
-- fatal). Other statements (INSERT, indexes, views, ...) are not stored.
-- detail is JSON, its shape per operation documented in sqlDdl.js: columns
-- (name, type, primaryKey, unique, notNull, references) and constraints
-- (primary_key | unique | foreign_key with columns and referenced table and
-- columns), each with its line.
CREATE TABLE raw_sql_statement (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL,       -- 0-based order of the row within the blob
    line            INTEGER NOT NULL,       -- line of the statement, or of the ALTER action
    operation       TEXT NOT NULL,          -- create_table | add_column | drop_column | alter_column | rename_column | add_constraint | drop_constraint | rename_table | drop_table | unparsed
    schema_name     TEXT,                   -- schema qualifier as written; NULL = none
    table_name      TEXT,                   -- unquoted name as written; NULL only for an unparsed row with no readable name
    detail          TEXT NOT NULL,          -- JSON; for unparsed, the error
    UNIQUE (blob_sha, ordinal)
);

-- Infrastructure read from YAML blobs with the vendored tree-sitter-yaml
-- grammar (CDIAG-006, FR-111; src/worker/parse/infra.js, where the rules are
-- documented): docker-compose*.yml / compose*.yaml services, top-level volumes
-- and networks, and Kubernetes Deployment, StatefulSet, Service, Ingress,
-- ConfigMap and Secret documents (every document of a multi-document file).
-- A candidate file that fails to parse (a Helm template, say) is skipped and
-- recorded as one 'unparsed' row, counted, never fatal. raw_blob.language and
-- parse_status are not touched, so Size & Inventory and code metrics stay as
-- they were. Values of environment variables and ConfigMap / Secret data are
-- never read or stored: detail keeps only their names.
-- detail is JSON: env (variable names), labels (pod template labels),
-- containers (name, image), keys (ConfigMap / Secret key names), build,
-- type; for unparsed, the error.
CREATE TABLE raw_infra_node (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL,       -- 0-based order of the row within the blob
    format          TEXT NOT NULL,          -- compose | kubernetes
    document        INTEGER NOT NULL,       -- 0-based YAML document within the file
    kind            TEXT NOT NULL,          -- compose: service | volume | network; kubernetes: deployment | statefulset | service | ingress | configmap | secret; unparsed
    name            TEXT,                   -- as written; NULL only for an unparsed row
    namespace       TEXT,                   -- Kubernetes metadata.namespace; NULL = none written
    image           TEXT,                   -- compose image, or the first container image of a workload
    ports           TEXT,                   -- JSON array of port strings (published:target/protocol); NULL = none
    line            INTEGER NOT NULL,       -- compose: the name key; kubernetes: the kind key; unparsed: the first error
    detail          TEXT NOT NULL,          -- JSON, names only (see above)
    UNIQUE (blob_sha, ordinal)
);

-- References from an infrastructure node, as written, resolved by Transform
-- into metric_infra_edge. Kinds: depends_on, volume (detail.type volume or
-- bind, detail.mount), network (compose service); selector (Service, target
-- k=v pairs sorted by key, detail.selector the map), backend (Ingress, target
-- the Service name, detail host / path / port), config (workload envFrom,
-- valueFrom key refs and volumes, detail.kind configmap or secret).
CREATE TABLE raw_infra_link (
    id              INTEGER PRIMARY KEY,
    node_id         INTEGER NOT NULL REFERENCES raw_infra_node(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,          -- depends_on | volume | network | selector | backend | config
    target          TEXT NOT NULL,          -- name as written (selector: k=v,k2=v2)
    line            INTEGER NOT NULL,
    detail          TEXT NOT NULL           -- JSON
);
CREATE INDEX ix_raw_infra_link_node ON raw_infra_link(node_id);

-- Code chunks and their embedding vectors (SEMRET-003, epic 16 FR-101;
-- chunked by src/worker/embed/chunker.js). Vectors are extracted facts about
-- a blob for one embedding model, so they are raw_*, keyed by blob SHA:
-- unchanged blobs are never re-embedded, and a blob already embedded with
-- the same model_id is skipped. One row per chunk: an outermost
-- function/class symbol, a window of a long symbol, or a line window over
-- lines no symbol covers. path is the path the blob had when it was chunked
-- (the first of its paths in that commit); start_line/end_line give the
-- citation. vector is little-endian float32 x dimensions
-- (src/shared/vectorBlob.js). Search is brute-force cosine in JS (SEMRET-001
-- decision), so there is no sqlite-vec virtual table.
CREATE TABLE raw_code_chunk (
    id              INTEGER PRIMARY KEY,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    symbol_name     TEXT,                   -- NULL for line windows
    chunk_kind      TEXT NOT NULL,          -- the raw_symbol kind (function | method | class | ...) or window
    model_id        TEXT NOT NULL,          -- embedding model registry id
    dimensions      INTEGER NOT NULL,
    vector          BLOB NOT NULL
);
CREATE INDEX ix_raw_code_chunk_blob_model ON raw_code_chunk(blob_sha, model_id);

-- -----------------------------------------------------------------------------
-- raw_*: git history (stage 2, Extract history)
-- -----------------------------------------------------------------------------

-- One row per exact (name, email) git records; what git says, never merged.
-- mailmap_name / mailmap_email are what `git check-mailmap` returns for it,
-- refreshed on every Extract history run (epic 46 FR-223). Identity is a
-- metric: see metric_author.
CREATE TABLE raw_author (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    email           TEXT NOT NULL,
    mailmap_name    TEXT,                   -- git check-mailmap name; NULL = not resolved yet
    mailmap_email   TEXT,                   -- git check-mailmap email; NULL = not resolved yet
    UNIQUE (name, email)
);

CREATE TABLE raw_commit (
    sha             TEXT PRIMARY KEY,
    author_id       INTEGER NOT NULL REFERENCES raw_author(id),
    committer_id    INTEGER NOT NULL REFERENCES raw_author(id),
    authored_at     INTEGER NOT NULL,
    committed_at    INTEGER NOT NULL,
    parent_shas     TEXT NOT NULL,          -- space-separated; more than one = merge; nearest kept ancestors when exclusions dropped a parent (EXCL-008)
    subject         TEXT NOT NULL,
    body            TEXT
);
CREATE INDEX ix_raw_commit_committed_at ON raw_commit(committed_at);
CREATE INDEX ix_raw_commit_author ON raw_commit(author_id);
-- Snapshot pruning (src/worker/snapshotRetention.js) deletes unreferenced
-- authors; this index keeps the committer foreign-key check from scanning.
CREATE INDEX ix_raw_commit_committer ON raw_commit(committer_id);

-- git log --numstat, one row per file per commit.
CREATE TABLE raw_commit_file (
    commit_sha      TEXT NOT NULL REFERENCES raw_commit(sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    old_path        TEXT,                   -- set on rename/copy
    change_type     TEXT NOT NULL,          -- A | M | D | R | C
    lines_added     INTEGER,                -- NULL for binary files
    lines_deleted   INTEGER,
    PRIMARY KEY (commit_sha, path)
);
CREATE INDEX ix_raw_commit_file_path ON raw_commit_file(path);

-- git blame of each analysed file version, as contiguous line ranges.
CREATE TABLE raw_blame_range (
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    start_line      INTEGER NOT NULL,
    line_count      INTEGER NOT NULL,
    commit_sha      TEXT NOT NULL REFERENCES raw_commit(sha),
    PRIMARY KEY (blob_sha, path, start_line)
);
-- Snapshot pruning deletes orphaned raw_commit rows; this index keeps the
-- commit_sha foreign-key check (and the "credited by blame" lookup) from scanning.
CREATE INDEX ix_raw_blame_range_commit ON raw_blame_range(commit_sha);

-- -----------------------------------------------------------------------------
-- raw_*: dependencies (stage 4, Extract dependencies)
-- -----------------------------------------------------------------------------

CREATE TABLE raw_lockfile (
    blob_sha        TEXT PRIMARY KEY REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems | conan | vcpkg
    format          TEXT NOT NULL           -- package-lock | yarn | pnpm | poetry | requirements | go.sum | cargo | nuget-lock | gradle | maven | gemfile-lock | conan-lock | vcpkg-manifest
);

CREATE TABLE raw_lockfile_entry (
    blob_sha        TEXT NOT NULL REFERENCES raw_lockfile(blob_sha) ON DELETE CASCADE,
    package         TEXT NOT NULL,
    version         TEXT NOT NULL,          -- '' when the file pins none (vcpkg-manifest port with no override)
    is_direct       INTEGER NOT NULL,
    is_dev          INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (blob_sha, package, version)
);

-- Registry lookups (only package names and versions leave the machine).
CREATE TABLE raw_package (
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems (no registry for conan or vcpkg)
    package         TEXT NOT NULL,
    latest_version  TEXT,
    fetched_at      INTEGER NOT NULL,
    PRIMARY KEY (ecosystem, package)
);

CREATE TABLE raw_package_version (
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems (no registry for conan or vcpkg)
    package         TEXT NOT NULL,
    version         TEXT NOT NULL,
    license         TEXT,                   -- SPDX expression as published
    is_deprecated   INTEGER NOT NULL DEFAULT 0,
    deprecation_msg TEXT,
    published_at    INTEGER,
    fetched_at      INTEGER NOT NULL,
    PRIMARY KEY (ecosystem, package, version)
);

-- OSV.dev advisories.
CREATE TABLE raw_advisory (
    id              TEXT PRIMARY KEY,       -- OSV id, e.g. GHSA-xxxx-xxxx-xxxx
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems | conan (no vcpkg: OSV has no vcpkg ecosystem)
    package         TEXT NOT NULL,
    summary         TEXT,
    severity        TEXT,                   -- low | moderate | high | critical
    cvss_score      REAL,
    affected        TEXT NOT NULL,          -- JSON: OSV affected ranges
    published_at    INTEGER,
    fetched_at      INTEGER NOT NULL
);
CREATE INDEX ix_raw_advisory_package ON raw_advisory(ecosystem, package);

-- One row per package version checked against OSV.dev (DEPHL-004). A row
-- means "checked"; a version with no row is not_checked (lookups off,
-- offline or failed). advisory_ids lists the OSV ids OSV returned for that
-- exact version ([] = none). fetched_at drives the freshness window in
-- src/worker/deps/advisoryLookups.js: re-runs skip versions fetched within it.
CREATE TABLE raw_advisory_query (
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems | conan (no vcpkg: OSV has no vcpkg ecosystem)
    package         TEXT NOT NULL,
    version         TEXT NOT NULL,
    advisory_ids    TEXT NOT NULL,          -- JSON array of raw_advisory ids
    fetched_at      INTEGER NOT NULL,
    PRIMARY KEY (ecosystem, package, version)
);

-- -----------------------------------------------------------------------------
-- metric_*: transformed metrics (stages 3 and 4)
-- -----------------------------------------------------------------------------

-- Written by the Transform stage (src/worker/stages/transform.js).
CREATE TABLE metric_function (
    symbol_id       INTEGER PRIMARY KEY REFERENCES raw_function(symbol_id) ON DELETE CASCADE,
    cyclomatic      INTEGER NOT NULL,       -- decision_points + 1
    cognitive       INTEGER NOT NULL,       -- copied from raw_function.cognitive
    band            TEXT NOT NULL           -- low (1..5) | moderate (6..10) | high (11..20) | very_high (21+)
);

-- One row per analysed (non-binary) file in the commit. The nullable count
-- columns are NULL until the epic that computes them runs (NULL = not
-- analysed yet, never a misleading zero): churn_* (epic 3), author_count,
-- bus_factor and ownership (epic 4), todo_count and has_test (epic 7).
-- There is no undocumented-exports count (dropped by DUPACC-008);
-- raw_symbol.has_doc is still extracted.
CREATE TABLE metric_file (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    module_path     TEXT NOT NULL,          -- folder-level module the file belongs to: its parent folder, '.' at the root
    language        TEXT,
    loc             INTEGER NOT NULL,       -- non-blank, non-comment lines
    function_count  INTEGER NOT NULL,       -- functions with no function or method ancestor (raw_symbol.parent_id walked through any symbol); nested functions are not counted (SCORE-001)
    complexity_sum  INTEGER NOT NULL,       -- sum of cyclomatic over the same non-nested functions; a nested function's decisions are already in its ancestor's cyclomatic
    complexity_max  INTEGER NOT NULL,       -- max cyclomatic over every function, nested ones included; 0 when the file has no functions
    churn_commits   INTEGER,                -- commits touching the file in the history window; NULL = not analysed yet
    churn_lines     INTEGER,                -- lines added + deleted in the window; NULL = not analysed yet
    first_commit_at INTEGER,
    last_commit_at  INTEGER,
    author_count    INTEGER,                -- human identities owning blamed lines (metric_author kind human); NULL = not analysed yet
    bus_factor      INTEGER,                -- fewest human identities owning >= 50% of human-owned lines; 0 = no human owner; NULL = not analysed yet
    top_owner_id    INTEGER REFERENCES raw_author(id), -- identity id (metric_author.identity_id) of the human owning most lines; NULL = no human owner
    top_owner_share REAL,                   -- 0..1 of the human-owned lines; NULL = no human owner
    todo_count      INTEGER,                -- raw_todo rows of the blob; NULL = not analysed (unparsed, generated or vendored)
    is_test         INTEGER NOT NULL,       -- from path conventions (test folders, *.test.*, *_test.*, ...)
    has_test        INTEGER,                -- a test maps to it by name or imports it, or reaches its C / C++ header pair (rules: src/worker/transform/testMapping.js); NULL = not analysed (test, non-code, generated or vendored file)
    inline_test_modules    INTEGER,         -- Rust #[cfg(test)] modules with a body (src/worker/transform/rustTestRegions.js) in a Rust source file; with has_test = 1 the file is tested by inline tests; NULL = not a Rust source file or not analysed
    inline_test_start_line INTEGER,         -- first line of the first inline test module; NULL when inline_test_modules is 0 or NULL
    inline_test_end_line   INTEGER,         -- last line of the first inline test module; NULL when inline_test_modules is 0 or NULL
    machine_lines   INTEGER,                -- blamed lines whose author identity is a bot or agent (epic 46 FR-226); NULL = no blame
    assisted_lines  INTEGER,                -- blamed lines of a human commit with an agent Co-authored-by trailer; NULL = no blame
    PRIMARY KEY (commit_sha, path)
);
CREATE INDEX ix_metric_file_module ON metric_file(commit_sha, module_path);

-- Line ownership from blame, per file and identity (epic 46 FR-225). Bot and
-- agent identities keep their rows here but are never a file's top owner.
-- Snapshots analysed before epic 46 keep their per-record rows.
CREATE TABLE metric_ownership (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    author_id       INTEGER NOT NULL REFERENCES raw_author(id), -- identity id (metric_author.identity_id), human, bot or agent
    lines_owned     INTEGER NOT NULL,
    commit_count    INTEGER NOT NULL,
    share           REAL NOT NULL,          -- 0..1: human identity over the file's human-owned lines; bot / agent over all blamed lines
    PRIMARY KEY (commit_sha, path, author_id)
);

-- Author identity (epic 46 FR-224): one row per raw_author row, mapping it
-- to its identity, the lowest raw_author.id of its merge group. Not
-- commit-keyed: every Transform rewrites the table whole.
CREATE TABLE metric_author (
    author_id       INTEGER PRIMARY KEY REFERENCES raw_author(id) ON DELETE CASCADE,
    identity_id     INTEGER NOT NULL REFERENCES raw_author(id), -- lowest raw_author.id of the group; = author_id for the identity itself
    kind            TEXT NOT NULL,          -- human | bot | agent (agent wins over bot)
    merge_rule      TEXT NOT NULL,          -- none | mailmap | email | noreply | alias
    display_name    TEXT NOT NULL           -- the identity's mailmap name, else its group's name with the most commits
);
CREATE INDEX ix_metric_author_identity ON metric_author(identity_id);

-- Imports resolved to files inside the repo. In detected Rails apps, Ruby
-- constant references (raw_import kind constant) resolved by Zeitwerk naming
-- count too (RAILS-002, src/worker/transform/imports/rubyConstants.js).
CREATE TABLE metric_import_edge (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    from_path       TEXT NOT NULL,
    to_path         TEXT NOT NULL,
    import_count    INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, from_path, to_path)
);
CREATE INDEX ix_metric_import_edge_to ON metric_import_edge(commit_sha, to_path);

-- The per-commit Rails detection record (RAILS-003, epic 31 §6 and §7), one
-- row per Rails app root detected in the commit's tree
-- (src/worker/transform/imports/railsApps.js), for the Indexing note "Rails
-- app detected at <root> · N routes (M skipped as dynamic) · K constants
-- unresolved". Chosen over pipeline_run details so it is kept per snapshot
-- and is queryable like the other metric_* rows. Routes and skips are the
-- raw_route (framework rails) and raw_route_skip rows of the app's routes
-- files; constant counts are the Zeitwerk resolver's (RAILS-002). Written by
-- Transform, replaced wholesale per commit.
CREATE TABLE metric_rails_app (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    app_root        TEXT NOT NULL,          -- folder of the app, '' = repo root
    detected_via    TEXT NOT NULL,          -- JSON array of gemfile_lock | application_rb
    route_count     INTEGER NOT NULL,       -- rails raw_route rows of the app's routes files
    skipped_route_count INTEGER NOT NULL,   -- rails raw_route_skip rows of the app's routes files
    resolved_constant_count INTEGER NOT NULL,   -- in-app constant references resolved to a file
    unresolved_constant_count INTEGER NOT NULL, -- constant references left unresolved (gems, stdlib, non-default Zeitwerk setups)
    PRIMARY KEY (commit_sha, app_root)
);

-- Folder-level modules of the module graph. A module is the folder made of a
-- file's first MODULE_DEPTH (2) folders (src/worker/transform/modules.js), so
-- it can be an ancestor of metric_file.module_path; root files are in '.'.
-- Only a folder holding at least one code file (file role source or test) is
-- a module (epic 48 FR-236): a file of a folder without code has no
-- metric_module row, and readers joining on module_path must allow for that.
-- file_count, loc and bus_factor count the code files only; lockfiles,
-- manifests, docs, config, data, snapshots and generated files add nothing.
-- The structure sub-score weights modules by this code loc.
-- fan_in, fan_out, instability and cycle_id count production module edges
-- only (metric_module_edge.test_only = 0).
CREATE TABLE metric_module (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    module_path     TEXT NOT NULL,
    file_count      INTEGER NOT NULL,       -- code (source or test) files in the module
    loc             INTEGER NOT NULL,       -- lines of code of those code files
    fan_in          INTEGER NOT NULL,       -- modules depending on this one
    fan_out         INTEGER NOT NULL,       -- modules this one depends on
    instability     REAL,                   -- fan_out / (fan_in + fan_out); NULL when both are 0
    bus_factor      INTEGER NOT NULL,       -- over human-owned blamed lines summed per identity; 0 = no ownership data or no human owner
    cycle_id        INTEGER,                -- strongly connected component id; NULL = not in a cycle
    PRIMARY KEY (commit_sha, module_path)
);

-- Module dependency edges. test_only = 1 when every import edge behind the
-- module edge has a test file (file role test) at its from or to end; such
-- edges are stored for display but take no part in metric_cycle, cycle_id,
-- in_cycle, fan_in, fan_out or instability (epic 48 FR-235).
CREATE TABLE metric_module_edge (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    from_module     TEXT NOT NULL,
    to_module       TEXT NOT NULL,
    import_count    INTEGER NOT NULL,
    in_cycle        INTEGER NOT NULL DEFAULT 0, -- 0 on every test_only edge
    test_only       INTEGER NOT NULL DEFAULT 0, -- 1 = only test-file imports behind this edge
    PRIMARY KEY (commit_sha, from_module, to_module)
);

-- Import cycles between modules: strongly connected components of more than
-- one module over the production edges (metric_module_edge.test_only = 0).
CREATE TABLE metric_cycle (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    cycle_id        INTEGER NOT NULL,
    module_count    INTEGER NOT NULL,
    edge_count      INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, cycle_id)
);

-- Files that change together. path_a < path_b so each pair is stored once.
-- Code files only (STRAC-006): both ends are fileRole 'source' or 'test';
-- manifests, lockfiles, snapshots, docs, config and data are not paired.
-- Hidden coupling is a pair of two 'source' files with has_import_edge = 0.
CREATE TABLE metric_cochange (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path_a          TEXT NOT NULL,
    path_b          TEXT NOT NULL,
    co_commits      INTEGER NOT NULL,
    support         REAL NOT NULL,          -- co_commits / commits in window
    confidence      REAL NOT NULL,          -- co_commits / min(commits touching a, commits touching b)
    has_import_edge INTEGER NOT NULL,       -- 0 = hidden coupling
    PRIMARY KEY (commit_sha, path_a, path_b),
    CHECK (path_a < path_b)
);

-- DUPACC-004: one group per verified common token region. shared_tokens is the
-- matched-token size of that region (eligibility and ranking); line_count is
-- the longest instance's physical span, display only. cluster_id ranks groups
-- within one analysis and is not a stable identity across analyses.
CREATE TABLE metric_duplication_cluster (
    algorithm_version TEXT NOT NULL DEFAULT 'legacy',
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    cluster_id      INTEGER NOT NULL,
    shared_tokens   INTEGER NOT NULL DEFAULT 0,
    line_count      INTEGER NOT NULL,
    instance_count  INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, cluster_id)
);

-- One row per instance of a group: the half-open token range [start_token,
-- end_token) and source offsets [start_offset, end_offset) of exactly the
-- common region (no whole-line extension), plus its physical lines for display.
-- Distinct copies may share a start line, so the token start is in the key.
CREATE TABLE metric_duplication_instance (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    cluster_id      INTEGER NOT NULL,
    path            TEXT NOT NULL,
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    start_token     INTEGER NOT NULL DEFAULT -1,
    end_token       INTEGER,
    start_offset    INTEGER,
    end_offset      INTEGER,
    PRIMARY KEY (commit_sha, cluster_id, path, start_line, start_token)
);

-- DUPACC-001: ordered source tokens, zero-based UTF-16 half-open offsets.
-- Literal spelling and interpolation syntax are retained; comments/layout are absent.
CREATE TABLE raw_duplication_token (
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    algorithm_version TEXT NOT NULL,
    token_index     INTEGER NOT NULL CHECK (token_index >= 0),
    kind            TEXT NOT NULL CHECK (kind IN ('identifier', 'literal', 'syntax')),
    text            TEXT NOT NULL,
    start_offset    INTEGER NOT NULL CHECK (start_offset >= 0),
    end_offset      INTEGER NOT NULL CHECK (end_offset > start_offset),
    start_line      INTEGER NOT NULL CHECK (start_line >= 1),
    end_line        INTEGER NOT NULL CHECK (end_line >= start_line),
    PRIMARY KEY (blob_sha, algorithm_version, token_index)
);

-- Grammar ancestry distinguishes significant layout and implicit statement boundaries.
-- Legacy token rows without this companion evidence cannot verify.
CREATE TABLE raw_duplication_syntax (
    blob_sha        TEXT NOT NULL,
    algorithm_version TEXT NOT NULL,
    token_index     INTEGER NOT NULL,
    context         TEXT NOT NULL,
    PRIMARY KEY (blob_sha, algorithm_version, token_index),
    FOREIGN KEY (blob_sha, algorithm_version, token_index) REFERENCES raw_duplication_token(blob_sha, algorithm_version, token_index) ON DELETE CASCADE
);

-- Each member is paired directly with the same anchor common region.
-- A-B / B-C connectivity alone is never evidence of an A-B-C common region.
CREATE TABLE metric_duplication_evidence (
    commit_sha      TEXT NOT NULL,
    cluster_id      INTEGER NOT NULL,
    evidence_id     INTEGER NOT NULL,
    algorithm_version TEXT NOT NULL,
    anchor_path     TEXT NOT NULL,
    member_path     TEXT NOT NULL,
    anchor_blob     TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    member_blob     TEXT NOT NULL REFERENCES raw_blob(blob_sha) ON DELETE CASCADE,
    anchor_start    INTEGER NOT NULL CHECK (anchor_start >= 0),
    member_start    INTEGER NOT NULL CHECK (member_start >= 0),
    shared_tokens   INTEGER NOT NULL CHECK (shared_tokens >= 50),
    match_kind      TEXT NOT NULL CHECK (match_kind IN ('exact', 'structural', 'changed_literal')),
    identifier_map  TEXT NOT NULL DEFAULT '{}',
    literal_changes TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (commit_sha, cluster_id, evidence_id),
    FOREIGN KEY (commit_sha, cluster_id) REFERENCES metric_duplication_cluster(commit_sha, cluster_id) ON DELETE CASCADE
);

CREATE TABLE metric_duplication_analysis (
    commit_sha      TEXT PRIMARY KEY REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    algorithm_version TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('complete', 'incomplete', 'unavailable')),
    candidate_count INTEGER NOT NULL CHECK (candidate_count >= 0),
    verified_count  INTEGER NOT NULL CHECK (verified_count >= 0),
    skipped_count   INTEGER NOT NULL CHECK (skipped_count >= 0),
    eligible_files  INTEGER NOT NULL CHECK (eligible_files >= 0),
    eligible_lines  INTEGER NOT NULL CHECK (eligible_lines >= 0),
    reason          TEXT,
    CHECK (status <> 'complete' OR skipped_count = 0)
);

-- Likely dead code (src/worker/transform/deadCode.js). Static analysis cannot
-- see reflection, dynamic imports or framework entry points, so findings are
-- "likely", and possible_dynamic_use marks an unreferenced export whose file
-- is reached by a dynamic import, a `*` re-export or a whole-module import.
-- Inside a detected Rails app (RAILS-007) it also marks framework-invoked
-- code, never likely dead: public controller methods, helper_method targets,
-- public app/helpers methods, perform, mailer and channel methods, the
-- framework hooks (to_param, as_json, to_s, ...), and unimported framework
-- files (src/worker/transform/railsFramework.js).
-- A symbol finding goes with its symbol when Extract files re-parses the blob
-- (as metric_function does); Transform then rewrites the commit's findings.
CREATE TABLE metric_dead_code (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE CASCADE,  -- NULL for whole-file findings
    reason          TEXT NOT NULL,          -- unreferenced_export | unimported_file | unused_private | test_only_use
    possible_dynamic_use INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX ix_metric_dead_code_commit ON metric_dead_code(commit_sha, path);

CREATE TABLE metric_smell (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    line            INTEGER NOT NULL,
    language        TEXT NOT NULL,
    rule_id         TEXT NOT NULL,          -- e.g. js/long-parameter-list
    severity        TEXT NOT NULL,          -- info | warning | error
    message         TEXT NOT NULL
);
CREATE INDEX ix_metric_smell_commit ON metric_smell(commit_sha, path);

-- Effective SQL schema at the commit (CDIAG-002, FR-107): the commit's
-- raw_sql_statement rows replayed in path then line order
-- (src/worker/transform/sqlSchema.js, where the replay rules are documented).
-- Files under generated or vendored paths are left out. Every row names the
-- statement that last defined it (statement_id, with its path and line for
-- click-through); like metric_function, a row goes with its statement when
-- Extract files re-parses the blob, and Transform rewrites the commit's rows.
-- Table names are unquoted as last written; matching is case-insensitive.
CREATE TABLE metric_sql_table (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    table_name      TEXT NOT NULL,
    schema_name     TEXT,                   -- schema qualifier as written; NULL = none
    path            TEXT NOT NULL,          -- file of the statement that created or last renamed the table
    line            INTEGER NOT NULL,
    statement_id    INTEGER NOT NULL REFERENCES raw_sql_statement(id) ON DELETE CASCADE,
    PRIMARY KEY (commit_sha, table_name)
);

CREATE TABLE metric_sql_column (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    table_name      TEXT NOT NULL,          -- metric_sql_table.table_name
    column_name     TEXT NOT NULL,
    position        INTEGER NOT NULL,       -- 1-based order in the table
    data_type       TEXT,                   -- declared type text, e.g. varchar(255); NULL = none declared (SQLite)
    is_primary_key  INTEGER NOT NULL,
    is_unique       INTEGER NOT NULL,       -- a single-column UNIQUE constraint covers it
    is_not_null     INTEGER NOT NULL,       -- declared NOT NULL or in the primary key
    path            TEXT NOT NULL,          -- file of the statement that last defined or changed the column
    line            INTEGER NOT NULL,
    statement_id    INTEGER NOT NULL REFERENCES raw_sql_statement(id) ON DELETE CASCADE,
    PRIMARY KEY (commit_sha, table_name, column_name)
);

-- Foreign keys. Resolved when the target table and columns exist in the
-- effective schema; REFERENCES without columns targets the primary key.
CREATE TABLE metric_sql_relation (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    relation_id     INTEGER NOT NULL,       -- 1-based, ordered by from_table then declaration
    constraint_name TEXT,                   -- NULL = unnamed
    from_table      TEXT NOT NULL,
    from_columns    TEXT NOT NULL,          -- JSON array
    to_table        TEXT NOT NULL,          -- as resolved, or as written when unresolved
    to_columns      TEXT,                   -- JSON array; NULL = unresolved with no columns written
    is_resolved     INTEGER NOT NULL,
    path            TEXT NOT NULL,          -- file of the statement that declared the key
    line            INTEGER NOT NULL,
    statement_id    INTEGER NOT NULL REFERENCES raw_sql_statement(id) ON DELETE CASCADE,
    PRIMARY KEY (commit_sha, relation_id)
);

-- Type edges between repo symbols at the commit (CDIAG-005, FR-110): the
-- commit's raw_type_ref rows resolved through the same file, then resolved
-- imports, then the module (src/worker/transform/typeEdges.js, where the
-- resolution and kind-mapping rules are documented). from_symbol_id is the
-- type that owns the reference (a field's or method's class); to_symbol_id
-- the type it names. Kind: extends | implements | association (embeds map to
-- extends or implements, Ruby mixins to implements, field and return types
-- and C++ friends to association). Repeated
-- references of one kind between two types are one row. References that
-- resolve to no repo symbol are external: never stored as edges, only counted
-- in metric_type_ref_count. A row goes with its symbols when Extract files
-- re-parses a blob; Transform rewrites the commit's rows.
CREATE TABLE metric_type_edge (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    from_symbol_id  INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,
    to_symbol_id    INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,          -- extends | implements | association
    ref_count       INTEGER NOT NULL,       -- raw_type_ref rows behind the edge
    from_path       TEXT NOT NULL,          -- file of from_symbol_id
    to_path         TEXT NOT NULL,          -- file of to_symbol_id
    line            INTEGER NOT NULL,       -- first reference's line in from_path
    PRIMARY KEY (commit_sha, from_symbol_id, to_symbol_id, kind)
);
CREATE INDEX ix_metric_type_edge_to ON metric_type_edge(commit_sha, to_symbol_id);

-- Type references per module (metric_module's folder-level module of the
-- owning type's file), for the class diagram's "N type references
-- unresolved" note. Only modules with at least one type reference have a row.
CREATE TABLE metric_type_ref_count (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    module_path     TEXT NOT NULL,
    ref_count       INTEGER NOT NULL,       -- type references considered
    resolved_count  INTEGER NOT NULL,       -- resolved to a repo symbol
    external_count  INTEGER NOT NULL,       -- resolved to nothing (external, never guessed)
    PRIMARY KEY (commit_sha, module_path)
);

-- Infrastructure edges at the commit (CDIAG-006, FR-111): the commit's
-- raw_infra_link rows resolved to raw_infra_node rows
-- (src/worker/transform/infraEdges.js, where the rules are documented).
-- Compose depends_on, named volumes and networks resolve within the file,
-- then other compose files in the same folder; bind mounts make no edge.
-- Service selectors resolve to every Deployment / StatefulSet whose pod
-- template labels hold all the selector pairs, Ingress backends to Services
-- and config references to ConfigMaps / Secrets, by name, in the same
-- namespace (a missing namespace matches any). A selector or name that
-- resolves to nothing is one unresolved row (to_node_id NULL). Files under
-- generated or vendored paths are left out. Rows go with their nodes when
-- Extract files re-parses a blob; Transform rewrites the commit's rows.
CREATE TABLE metric_infra_edge (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    edge_id         INTEGER NOT NULL,       -- 1-based, ordered by from_path, line, link, then target path
    kind            TEXT NOT NULL,          -- raw_infra_link.kind: depends_on | volume | network | selector | backend | config
    from_node_id    INTEGER NOT NULL REFERENCES raw_infra_node(id) ON DELETE CASCADE,
    to_node_id      INTEGER REFERENCES raw_infra_node(id) ON DELETE CASCADE,
    target          TEXT NOT NULL,          -- raw_infra_link.target as written
    is_resolved     INTEGER NOT NULL,       -- 0 = to_node_id NULL
    from_path       TEXT NOT NULL,          -- file of from_node_id
    to_path         TEXT,                   -- file of to_node_id; NULL = unresolved
    line            INTEGER NOT NULL,       -- the link's line in from_path
    link_id         INTEGER NOT NULL REFERENCES raw_infra_link(id) ON DELETE CASCADE,
    PRIMARY KEY (commit_sha, edge_id)
);

-- Call graph at the commit (CALLG-003, FR-129): the commit's raw_call rows
-- resolved to repo functions (src/worker/transform/callEdges.js, where the
-- rules are documented). Resolution kinds, strongest first:
--   exact           same file, this / self / super / Self members, static or
--                   qualified calls on a type, Java and Go same-package calls
--   import          a name or module brought in by a resolved import
--                   (metric_import_edge's per-import resolutions with
--                   raw_import.imported_names)
--   typed_receiver  a receiver typed by Epic 17 field and return types (an
--                   interface type goes to its single implementation)
--   name_only       exactly one repo function of that name in scope (same
--                   folder, then the module); never a guess between several
--                   (NFR-038)
-- Rails framework edges (RAILS-006, epic 31 FR-186), inside detected Rails
-- app roots only, with no raw_call behind them (call_count 1). Both are weak:
-- flow reach walks them with name_only edges (flowReach.js), and the call
-- graph draws them in the weak (dotted) style with via as the tooltip:
--   callback        a controller action to a before_action / after_action /
--                   around_action method that applies to it (only: / except:,
--                   skip_*_action, inherited from repo superclasses and
--                   concerns)
--   lifecycle       a model's <lifecycle> node, which is the model's class
--                   symbol (from_symbol_id), to a method named by an Active
--                   Record callback or validation (before_save :x,
--                   after_commit :y, validate :z, if: / unless: conditions)
-- A framework edge is never stored where a call edge joins the same two
-- symbols, and is recomputed on every run.
-- Repeated calls from one function to another are one row with call_count,
-- the strongest kind and the first line. Recursion is a self-edge. Calls that
-- resolve to nothing are counted in metric_call_count, never stored as
-- edges. Files under generated or vendored paths are left out. Rows go with
-- their symbols when Extract files re-parses a blob; Transform rewrites the
-- commit's rows, reusing a file's rows from an earlier snapshot when nothing
-- its resolution read has changed (metric_call_file, NFR-037).
CREATE TABLE metric_call_edge (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    from_symbol_id  INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,  -- calling function / method / property; a model class for lifecycle
    to_symbol_id    INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,  -- called function / method, or a type for a constructor call with no constructor symbol
    call_count      INTEGER NOT NULL,       -- raw_call rows behind the edge (1 for callback / lifecycle)
    resolution      TEXT NOT NULL,          -- exact | import | typed_receiver | name_only (strongest of the calls) | callback | lifecycle (weak Rails framework edges, RAILS-006)
    from_path       TEXT NOT NULL,          -- file of from_symbol_id
    to_path         TEXT NOT NULL,          -- file of to_symbol_id
    line            INTEGER NOT NULL,       -- first call's line in from_path (callback / lifecycle: the declaration's line when it is in from_path, else from_symbol_id's first line)
    via             TEXT,                   -- callback / lifecycle: the declaration as written, e.g. 'before_action :authenticate', 'validate :email_domain_allowed'; NULL for calls
    PRIMARY KEY (commit_sha, from_symbol_id, to_symbol_id)
);
CREATE INDEX ix_metric_call_edge_to ON metric_call_edge(commit_sha, to_symbol_id);

-- External-service inventory (EGRS-003). Replaced per snapshot, and removed
-- by snapshot retention via CASCADE. Flags are calculated by queries, never
-- persisted. Sites use SQLite row identity: two calls can have the same API,
-- line and destination. symbol_id is NULL for module-level execution.
CREATE TABLE metric_egress_site (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    line            INTEGER NOT NULL,
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE CASCADE,
    capability      TEXT NOT NULL,
    package         TEXT,
    api             TEXT NOT NULL,
    destination_key TEXT NOT NULL,
    destination_source TEXT NOT NULL CHECK (destination_source IN ('literal', 'constant', 'config', 'env', 'dynamic')),
    env_name        TEXT,
    confidence      TEXT NOT NULL CHECK (confidence IN ('confirmed', 'likely', 'possible')),
    runs_when       TEXT NOT NULL CHECK (runs_when IN ('startup', 'background', 'user', 'unknown')),
    entry_ids       TEXT NOT NULL,
    identity_reads  TEXT NOT NULL           -- JSON array of identity API names
);
CREATE INDEX ix_metric_egress_site_commit ON metric_egress_site(commit_sha, path, line);

CREATE TABLE metric_egress_destination (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    destination_key TEXT NOT NULL,
    host            TEXT,
    service_label   TEXT,
    capabilities    TEXT NOT NULL,
    site_count      INTEGER NOT NULL,
    runs_when       TEXT NOT NULL,
    has_identity_reads INTEGER NOT NULL,
    is_local        INTEGER NOT NULL,
    installed_unseen INTEGER NOT NULL,
    package         TEXT,
    confidence      TEXT NOT NULL CHECK (confidence IN ('confirmed', 'likely', 'possible')), -- strongest site evidence; possible for installed_unseen
    PRIMARY KEY (commit_sha, destination_key)
);

CREATE TABLE metric_egress_declared (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    source          TEXT NOT NULL CHECK (source IN ('infra', 'csp', 'env_name')),
    name            TEXT NOT NULL,
    path            TEXT NOT NULL,
    line            INTEGER NOT NULL,
    detail          TEXT NOT NULL,
    PRIMARY KEY (commit_sha, source, name, path, line)
);

-- Calls into external packages (CALLG-003, FR-129). Settled as a separate
-- table rather than a column on metric_call_edge: an external call has no
-- target symbol, and keeping to_symbol_id NOT NULL keeps the call graph a
-- plain symbol-to-symbol join. A call is external when its callee or its
-- receiver's first name is bound by an import that resolves to no repo file
-- and does not look local, or its receiver's declared type is such a name.
-- package is the package as imported: the npm package name (`lodash`,
-- `@scope/pkg`), Python's top-level module, the Java package, the C#
-- namespace, the Go import path or the Rust crate.
CREATE TABLE metric_call_external (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    from_symbol_id  INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,
    package         TEXT NOT NULL,
    call_count      INTEGER NOT NULL,
    from_path       TEXT NOT NULL,
    line            INTEGER NOT NULL,       -- first call's line in from_path
    PRIMARY KEY (commit_sha, from_symbol_id, package)
);

-- Call counts per calling function (CALLG-003, FR-129), for "12 of 87 calls
-- unresolved" footers. One row per function with at least one raw_call;
-- call_count = resolved_count + external_count + unresolved_count.
CREATE TABLE metric_call_count (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    symbol_id       INTEGER NOT NULL REFERENCES raw_symbol(id) ON DELETE CASCADE,
    path            TEXT NOT NULL,          -- file of symbol_id
    call_count      INTEGER NOT NULL,       -- raw_call rows of the function
    resolved_count  INTEGER NOT NULL,       -- calls behind metric_call_edge rows
    external_count  INTEGER NOT NULL,       -- calls behind metric_call_external rows
    unresolved_count INTEGER NOT NULL,      -- resolved to nothing (or ambiguous), never guessed
    PRIMARY KEY (commit_sha, symbol_id)
);
CREATE INDEX ix_metric_call_count_path ON metric_call_count(commit_sha, path);

-- What each file's call resolution read (CALLG-003, NFR-037). input_key
-- hashes the file's blob, its resolved imports with their targets' blobs and
-- the blobs of the files in its module; deps is a JSON object of the other
-- facts it read (a file's blob, a type's supertypes, an interface's
-- implementations, a member's resolved type) with their values. A later
-- run reuses the file's call rows from this snapshot when its blob,
-- input_key and every deps value are unchanged, and resolves it again
-- otherwise.
CREATE TABLE metric_call_file (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    blob_sha        TEXT NOT NULL,
    input_key       TEXT NOT NULL,          -- sha1 hex; 'duplicate:' prefixed when another caller file has the same blob (its rows are that file's)
    deps            TEXT NOT NULL DEFAULT '{}',  -- JSON object: fact key -> value
    PRIMARY KEY (commit_sha, path)
);

-- State machines of a commit (STAPI-003, epic 20 FR-137 / FR-138), declared
-- and inferred together. Declared machines (inferred = 0) copy
-- raw_state_machine / raw_state_transition. Inferred machines (inferred = 1)
-- group raw_status_assignment rows per enum_name and field_name across the
-- commit's files; one is written only when the group has at least
-- MIN_INFERRED_TRANSITIONS (2) assignments (NFR-039). States come from the
-- enum's members (raw_symbol enum / class of that name, members read from its
-- declaration), else from SQL CHECK / enum values for the field or enum
-- (the commit's SQL files), else from the values the assignments use.
-- A machine whose states come only from the values the assignments use
-- (state_source = 'observed') is written only when the assigned target is a
-- member access (raw_status_assignment.member_access = 1 on any of its rows)
-- or the field name matches STATUS_NAME_PATTERN (status, state, phase, stage,
-- step, mode or lifecycle as the whole name or a camel-case / snake-case
-- part), it has at least MIN_INFERRED_STATES (3) distinct states, and every
-- state is longer than one character (QFP-005, epic 51 FR-253). Enum- and
-- SQL-backed machines skip that rule.
-- Generated and vendored files are left out. Rules in
-- src/worker/transform/stateMachines.js.
CREATE TABLE metric_state_machine (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    machine_id      INTEGER NOT NULL,       -- 1-based within the commit: declared by path and line, then inferred by name
    inferred        INTEGER NOT NULL,       -- 0 = declared (XState / transitions), 1 = inferred from guarded status assignments
    kind            TEXT NOT NULL,          -- xstate | transitions (declared) | status (inferred)
    name            TEXT NOT NULL,          -- declared machine name; inferred: `<enum>.<field>`, or the field for string values
    enum_name       TEXT,                   -- inferred: raw_status_assignment.enum_name; NULL = declared or string values
    field_name      TEXT,                   -- inferred: raw_status_assignment.field_name; NULL = declared
    initial_state   TEXT,                   -- NULL = not declared (always NULL when inferred)
    states          TEXT NOT NULL,          -- JSON array of state names in declaration order
    isolated_states TEXT NOT NULL,          -- JSON array: states with no incoming and no outgoing transition (flagged in the diagram)
    state_source    TEXT NOT NULL,          -- declared | enum | sql | observed (where the states came from)
    states_path     TEXT,                   -- file declaring the enum or SQL values; NULL = declared or observed
    states_line     INTEGER,
    assignment_count INTEGER,               -- inferred: raw_status_assignment rows behind the machine; NULL = declared
    path            TEXT NOT NULL,          -- declared: the definition's file; inferred: file of the first transition
    line            INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, machine_id)
);

-- One row per transition of a metric_state_machine. Declared: one per
-- raw_state_transition (label = event). Inferred: one per guard value of each
-- assignment, guard value -> assigned value (label = enclosing function).
-- Source '*' = any state (declared root-level events; inferred guards with no
-- value); it counts as outgoing for every state when flagging isolated ones.
CREATE TABLE metric_state_transition (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    machine_id      INTEGER NOT NULL,       -- metric_state_machine.machine_id
    transition_id   INTEGER NOT NULL,       -- 1-based within the machine, in source order
    inferred        INTEGER NOT NULL,       -- same as the machine's
    source_state    TEXT NOT NULL,          -- state name, or '*' = any state
    target_state    TEXT,                   -- NULL = targetless / internal (declared only)
    label           TEXT,                   -- event (declared) or function (inferred); NULL = top-level or anonymous function
    label_kind      TEXT NOT NULL,          -- event | function
    path            TEXT NOT NULL,
    line            INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, machine_id, transition_id)
);

-- Detected routes compared with the commit's OpenAPI operations (STAPI-007,
-- epic 20 FR-142; rules in src/worker/transform/routeDocs.js). A route and
-- an operation match when the method is equal (an ALL route takes any
-- method) and the normalised paths are equal: parameters written as {id},
-- :id or <id> (types and constraints ignored) are one, case, doubled and
-- trailing slashes are ignored, and the operation path is tried under each
-- of its file's base paths (servers / basePath) and then bare, for routes
-- whose prefix is mounted in another file. One row per raw_route of the
-- commit: documented (with the first matching operation by spec file and
-- line) or undocumented; plus one declared_not_found row per operation no
-- route matches, its path shown under the file's first base path. Rows are
-- written only when the commit has at least one parsed OpenAPI file. Files
-- under generated or vendored paths are left out on both sides.
CREATE TABLE metric_route_doc (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    status          TEXT NOT NULL,          -- documented | undocumented | declared_not_found
    method          TEXT NOT NULL,          -- the route's method; declared_not_found: the operation's
    path            TEXT NOT NULL,          -- the route's path as detected; declared_not_found: base path + operation path
    route_id        INTEGER REFERENCES raw_route(id) ON DELETE CASCADE,  -- NULL = declared_not_found
    route_file      TEXT,                   -- file of route_id
    openapi_operation_id INTEGER REFERENCES raw_openapi_operation(id) ON DELETE CASCADE,  -- NULL = undocumented
    openapi_file    TEXT                    -- file of openapi_operation_id
);
CREATE INDEX ix_metric_route_doc_commit ON metric_route_doc(commit_sha, status);
CREATE INDEX ix_metric_route_doc_route ON metric_route_doc(route_id);
CREATE INDEX ix_metric_route_doc_operation ON metric_route_doc(openapi_operation_id);

-- Entry points of a commit (FLOW-002, epic 27 FR-167), every source in one
-- table. Rules in src/worker/transform/entryPoints.js:
--   raw_entry_point  program mains (kind main); package.json entries are
--                    resolved to the entry file like Node would, and are
--                    dropped when no commit file matches. Also the Rails
--                    jobs, mailers and channels (RAILS-007) derived from
--                    superclass chains in detected Rails app roots, and
--                    rails_initializer rows of those app roots only. CMake
--                    add_executable targets (cmake_executable, CCPP-008):
--                    on the main of their listed sources (which replaces
--                    that file's c_main row), else on each listed source's
--                    top-level code
--   raw_route        HTTP routes (kind http_route, rule = framework, label
--                    `METHOD /path`); a NULL handler is looked up by name in
--                    the route's own file. A rails route (RAILS-005) in a
--                    detected Rails app resolves `controller#action` to the
--                    controller's action method by Zeitwerk naming, inherited
--                    from a repo superclass or mixin when the class lacks it
--                    (src/worker/transform/railsRouteHandlers.js); the row's
--                    path, line and symbol_id are then the handler's. An
--                    unresolved handler or a mount route stays on the routes
--                    file with a NULL symbol_id
--   user             the repo's "Entry points" setting (kind user): a file
--                    (its top-level code) or path#symbol (qualified name,
--                    then a unique plain name). How each one resolved is in
--                    metric_entry_point_user
--   test             test functions in metric_file.is_test files that no
--                    other function there calls (kind test); a JS / TS test
--                    file, whose tests are anonymous callbacks, is one
--                    file-level entry point. C / C++ test files: their
--                    GoogleTest / Catch2 / doctest / Boost.Test macro tests
--                    and Unity / CMocka runner registrations instead, and
--                    CMake add_test rows (rule cmake_test) on the target
--                    their command runs (CCPP-008)
--   public_api       exported (raw_symbol.is_exported = 1) functions and
--                    methods with no incoming metric_call_edge from another
--                    production function (tests and recursion are ignored)
--                    that no main, route or user entry point reaches,
--                    capped at PUBLIC_API_CAP (500): the largest by
--                    reach_files are kept, the cap is in metric_entry_point_cap
-- entry_id is stable across runs: kind:path#<symbol qualified name>, with
-- `<module>` for top-level code, or kind:path:<line> when there is no symbol;
-- HTTP routes add ` METHOD /path`, CMake entries ` add_executable(<name>)`
-- or ` add_test(<name>)`. Excluded (Epic 15), generated and
-- vendored files give no entry points. reach_files counts the distinct files
-- reached (the entry file included): forward over metric_call_edge from the
-- handler, or over metric_import_edge from the entry file when there is no
-- handler symbol or the file has no outgoing call edge.
CREATE TABLE metric_entry_point (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    entry_id        TEXT NOT NULL,          -- stable text id (see above)
    kind            TEXT NOT NULL,          -- main | http_route | cli_command | job | message | ipc | event | public_api | test | user
    rule            TEXT NOT NULL,          -- raw_entry_point.rule | the route framework | test_function | test_file | exported_no_caller | user_file | user_symbol
    label           TEXT NOT NULL,          -- shown in the UI; for user entry points the entry as saved
    path            TEXT NOT NULL,          -- file of the handler (the entry file for top-level code)
    line            INTEGER NOT NULL,       -- declaration line; 1 for a file's top-level code
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- handler; NULL = top-level code or an inline handler
    source          TEXT NOT NULL,          -- raw_entry_point | raw_route | public_api | test | user
    reach_files     INTEGER NOT NULL,       -- distinct files reached, the entry file included
    PRIMARY KEY (commit_sha, entry_id)
);
CREATE INDEX ix_metric_entry_point_kind ON metric_entry_point(commit_sha, kind);

-- Caps applied to an entry point source per commit (FLOW-002), for the UI's
-- "500 of 1,234 shown" note. One public_api row per commit, written even
-- when nothing was capped (kept = candidates).
CREATE TABLE metric_entry_point_cap (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    source          TEXT NOT NULL,          -- public_api
    cap_limit       INTEGER NOT NULL,       -- PUBLIC_API_CAP at the time
    candidates      INTEGER NOT NULL,       -- entry points the rule found
    kept            INTEGER NOT NULL,       -- rows written to metric_entry_point (min(candidates, cap_limit))
    PRIMARY KEY (commit_sha, source)
);

-- How each user entry point (the repo's "Entry points" setting, applied by
-- Transform from START_RUN.userEntryPoints) resolved in the commit
-- (FLOW-002). Unknown paths and symbols are kept in the setting and
-- reported here, never dropped silently.
CREATE TABLE metric_entry_point_user (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    spec            TEXT NOT NULL,          -- `path` or `path#symbol`, as saved (normalised)
    position        INTEGER NOT NULL,       -- 0-based order in the setting
    status          TEXT NOT NULL,          -- resolved | unknown_path | unknown_symbol | ambiguous_symbol | excluded
    entry_id        TEXT,                   -- metric_entry_point.entry_id when resolved; NULL otherwise
    PRIMARY KEY (commit_sha, spec)
);

-- Flow reach per entry point and reached file (FLOW-003, epic 27 FR-168 /
-- FR-169). Rules in src/worker/transform/flowReach.js. For each
-- metric_entry_point the transform walks forward from the handler over
-- metric_call_edge twice: strong edges only (exact, import, typed_receiver)
-- and all edges (adds name_only). One row per file reached by either walk,
-- the entry file included; strong = 0 when only weak edges reach it. When
-- the entry point has no handler symbol, or its file has no outgoing call
-- edge, metric_import_edge is walked from the entry file instead (level
-- import, strong = 1, approximate). dominated_files is the number of other
-- reached files the file dominates in the entry point's strong reachable
-- subgraph collapsed to files, rooted at the entry file (iterative
-- Cooper-Harvey-Kennedy; the import graph for level import); 0 for weak
-- rows. A file is a chokepoint of the entry point when it is not the entry
-- file and dominated_files >= CHOKEPOINT_SHARE (0.5) x the entry point's
-- strongly reached files other than the entry file. Excluded, generated and
-- vendored files are never reached.
CREATE TABLE metric_flow_entry_file (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    entry_id        TEXT NOT NULL,          -- metric_entry_point.entry_id
    path            TEXT NOT NULL,          -- reached file
    level           TEXT NOT NULL,          -- call | import
    strong          INTEGER NOT NULL,       -- 1 = reached through strong edges (or imports), 0 = through name_only edges only
    dominated_files INTEGER NOT NULL,       -- other reached files this file dominates for the entry point
    PRIMARY KEY (commit_sha, entry_id, path)
);
CREATE INDEX ix_metric_flow_entry_file_path ON metric_flow_entry_file(commit_sha, path);

-- Flow reach per file (FLOW-003, epic 27 FR-168 / FR-169, NFR-055): the
-- metric_flow_entry_file rows aggregated, one row per reached file (a file
-- no entry point reaches has no row). Production counts leave out kind
-- test; test entry points count only into reach_test.
CREATE TABLE metric_flow_file (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    reach_prod      INTEGER NOT NULL,       -- production entry points reaching it strongly (or through imports)
    reach_prod_weak INTEGER NOT NULL,       -- production entry points reaching it, name_only edges included (>= reach_prod)
    reach_test      INTEGER NOT NULL,       -- test entry points reaching it strongly (or through imports)
    chokepoint_count INTEGER NOT NULL,      -- production entry points it is a chokepoint for
    by_kind         TEXT NOT NULL,          -- JSON object kind -> count of the reach_prod entry points, keys sorted
    approximate     INTEGER NOT NULL,       -- 1 when any entry point (tests included) reaches it import-level or through weak edges only
    PRIMARY KEY (commit_sha, path)
);

-- What the commit's flow reach read (FLOW-003, NFR-054). input_key hashes
-- the commit's entry points (user entry points included, as resolved),
-- call edges with their resolution and import edges, over live files only.
-- Transform keeps this commit's metric_flow_* rows when the key is
-- unchanged, copies another snapshot's rows when it has the same key, and
-- recomputes otherwise.
CREATE TABLE metric_flow_input (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    input_key       TEXT NOT NULL,          -- sha1 hex
    entry_points    INTEGER NOT NULL,       -- entry points walked
    entry_file_rows INTEGER NOT NULL,       -- metric_flow_entry_file rows written (row volume, epic 27 §10)
    PRIMARY KEY (commit_sha)
);

-- Security findings per commit (SECF-007, epic 29 FR-175 / FR-177, NFR-057):
-- one row per raw_security_match of a commit file (a blob at two paths gives
-- two rows), ranked by the evidence ladder in
-- src/worker/transform/securityFindings.js, where the rules are documented.
-- A literal-argument match is dropped unless its rule's predicate asks for
-- literals. Reach comes from metric_flow_entry_file and strong
-- metric_call_edge rows (epic 27): without them reach is none and
-- confidence stops at a same-function request source. Generated, vendored
-- and excluded files give no rows. Locations, rule ids and evidence kinds
-- only, never source text.
CREATE TABLE metric_security_finding (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    start_line      INTEGER NOT NULL,       -- 1-based, from raw_security_match
    end_line        INTEGER NOT NULL,
    rule_id         TEXT NOT NULL,          -- catalogue rule id (`js-child-process-exec`)
    language        TEXT NOT NULL,          -- raw_blob.language; the rule's catalogue id when the blob has none (config files)
    cwe             TEXT NOT NULL,          -- JSON array of the rule's CWE ids, e.g. ["CWE-89"]
    owasp           TEXT NOT NULL,          -- OWASP Top 10 (2021) category A01 to A10
    severity        TEXT NOT NULL,          -- low | medium | high | critical (the rule's)
    confidence      TEXT NOT NULL,          -- low | medium | high (the evidence ladder)
    evidence        TEXT NOT NULL,          -- JSON array of evidence kinds: pattern | literal | nonliteral | interpolated | source, then reach, then sanitiser
    entry_points_reached INTEGER NOT NULL,  -- production entry points (every kind but test) reaching the enclosing function; 0 = none or no flow data
    reach           TEXT NOT NULL,          -- call (a call walk reaches the function) | import (file-level only) | none
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- enclosing symbol from raw_security_match; NULL = top level
    suppressed      INTEGER NOT NULL DEFAULT 0,  -- 1 = suppressed, kept and counted
    suppression     TEXT                    -- inline | repo; NULL when not suppressed
);
CREATE INDEX ix_metric_security_finding_commit ON metric_security_finding(commit_sha, path);

-- Anti-pattern findings per commit (XLAP-009, epic 41 §3.6 / §7, FR-207,
-- NFR-075, NFR-076): one row per raw_antipattern_match of a production
-- commit file (a blob at two paths gives two rows), built in
-- src/worker/transform/antipatternFindings.js, where the rules are
-- documented. Test paths, generated / vendored / minified files and the
-- fixtures, examples, samples, scripts, migrations, e2e, demos, benchmarks,
-- mocks, testdata and docs folders give no rows. A construct a security rule
-- also reports (same path and lines in metric_security_finding) gives no row.
-- Reach is computed as for metric_security_finding (epic 27). fingerprint
-- hashes the rule id, the enclosing function's file-qualified name, the
-- match's anchor and the anchor's ordinal in that function; never lines.
-- Dismissals (user_finding_dismissal) are not applied here: readers apply
-- them by fingerprint. Kinds and names only, never source text.
CREATE TABLE metric_antipattern_finding (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    start_line      INTEGER NOT NULL,       -- 1-based, from raw_antipattern_match
    end_line        INTEGER NOT NULL,
    rule_id         TEXT NOT NULL,          -- catalogue rule id (`async/floating-promise`)
    theme           TEXT NOT NULL,          -- async | performance | logic | collections | error-handling
    category        TEXT NOT NULL,          -- correctness | reliability | performance
    language        TEXT NOT NULL,          -- raw_blob.language
    severity        TEXT NOT NULL,          -- warning | error (the rule's)
    maturity        TEXT NOT NULL,          -- audit | warning | default (maturity.json, rule × language)
    confidence      TEXT NOT NULL,          -- high | medium (medium = a call identified by name only)
    evidence        TEXT NOT NULL,          -- JSON array of the matched and enclosing records (kinds and names); a noise-budget summary row ends with {"kind":"noise_budget","findings":N,"budget":B}
    entry_points_reached INTEGER NOT NULL,  -- production entry points (every kind but test) reaching the enclosing function; 0 = none or no flow data
    reach           TEXT NOT NULL,          -- call | import | none
    symbol_id       INTEGER REFERENCES raw_symbol(id) ON DELETE SET NULL,  -- enclosing function from raw_antipattern_match; NULL = top level
    fingerprint     TEXT NOT NULL,          -- sha256 hex (first 32), line-independent; user_finding_dismissal joins on it
    suppressed      INTEGER NOT NULL DEFAULT 0,  -- 1 = suppressed, kept and counted
    suppression     TEXT                    -- inline | repo | noise_budget; NULL when not suppressed (a noise-budget summary row is not suppressed)
);
CREATE INDEX ix_metric_antipattern_finding_commit ON metric_antipattern_finding(commit_sha, path);

CREATE TABLE metric_dependency (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    lockfile_path   TEXT NOT NULL,
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems | conan | vcpkg
    package         TEXT NOT NULL,
    version         TEXT NOT NULL,          -- '' when the lockfile entry has none (vcpkg)
    is_direct       INTEGER NOT NULL,
    is_dev          INTEGER NOT NULL,
    check_status    TEXT NOT NULL,          -- checked | not_checked: the advisory (OSV) answer only (offline or lookups disabled)
    registry_status TEXT NOT NULL DEFAULT 'not_checked',  -- checked | not_checked: lookups on and fresh raw_package + raw_package_version (used version) rows; not_checked = latest_version to license_flag are NULL
    latest_version  TEXT,
    is_outdated     INTEGER,
    major_behind    INTEGER,
    is_deprecated   INTEGER,
    license         TEXT,
    license_flag    TEXT,                   -- ok | copyleft | unknown | none
    advisory_count  INTEGER NOT NULL DEFAULT 0,
    max_severity    TEXT,
    PRIMARY KEY (commit_sha, lockfile_path, package, version)
);

CREATE TABLE metric_dependency_advisory (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    ecosystem       TEXT NOT NULL,          -- npm | pypi | maven | nuget | go | crates | rubygems | conan (no vcpkg: OSV has no vcpkg ecosystem)
    package         TEXT NOT NULL,
    version         TEXT NOT NULL,
    advisory_id     TEXT NOT NULL REFERENCES raw_advisory(id),
    PRIMARY KEY (commit_sha, ecosystem, package, version, advisory_id)
);

-- Lockfiles the dependency check left out because they sit in test code
-- (DEPFX-001, epic 52 FR-257): the fileRoles test rule, isTestPath or a
-- __mocks__ / __fixtures__ / fixtures / testdata folder anywhere in the path.
-- They are not parsed and have no metric_dependency rows; the Dependencies
-- screen and the report state their count. Vendored lockfiles (node_modules/,
-- vendor/ …) are not listed here. Replaced per commit by the dependency transform.
CREATE TABLE metric_dependency_skipped_lockfile (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    lockfile_path   TEXT NOT NULL,
    PRIMARY KEY (commit_sha, lockfile_path)
);

-- Committed secrets. Never stores the secret value.
CREATE TABLE metric_secret_finding (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    path            TEXT NOT NULL,
    line            INTEGER NOT NULL,
    rule_id         TEXT NOT NULL,          -- e.g. aws-access-key | generic-high-entropy
    masked_preview  TEXT NOT NULL,          -- e.g. AKIA************WXYZ
    entropy         REAL,
    first_seen_sha  TEXT REFERENCES raw_commit(sha)
);
CREATE INDEX ix_metric_secret_finding_commit ON metric_secret_finding(commit_sha, path);

-- -----------------------------------------------------------------------------
-- report_*: reporting (stage 5, Load reporting). One snapshot per analysed
-- commit; trends come from comparing snapshots.
-- -----------------------------------------------------------------------------

CREATE TABLE report_snapshot (
    commit_sha      TEXT PRIMARY KEY REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    generated_at    INTEGER NOT NULL,
    health_score    REAL NOT NULL,          -- 0..100
    weights_version TEXT NOT NULL,          -- id of the scoring formula (Architecture §6: weights are open)
    file_count      INTEGER NOT NULL,       -- every analysed file (metric_file rows), whatever its role
    loc             INTEGER NOT NULL,       -- sum of metric_file.loc over files with fileRole source, and fileRole test in a programming language (SOURCE_LANGUAGES); lockfiles, manifests, snapshots, docs, config, data, generated files and test data (JSON or YAML fixtures under a test folder) add nothing (SCORE-005, SCORE-008)
    commit_count    INTEGER NOT NULL,
    author_count    INTEGER NOT NULL,       -- distinct human identities of reachable commits (raw_commit.author_id joined to metric_author; bots and agents left out)
    active_author_count INTEGER NOT NULL,   -- human identities with commits in the last 90 days
    languages       TEXT NOT NULL,          -- JSON: {"typescript": 41200, ...} loc per language over the same files as loc (files without a language left out)
    test_file_count INTEGER NOT NULL,       -- Coverage measure (not line coverage): metric_file rows with is_test = 1
    source_file_count INTEGER NOT NULL,     -- metric_file rows with has_test NOT NULL (files that can have a test)
    untested_file_count INTEGER NOT NULL,   -- metric_file rows with has_test = 0
    ownership_risks INTEGER NOT NULL DEFAULT 1  -- single-owner (bus factor 1) and no-human-owner (bus factor 0) source files: 1 = counted as risks, 0 = not counted (per-repo setting; 'auto' = 0 with at most one human identity)
);

-- The health score's sub-scores. Keys are not fixed yet (Architecture §6).
CREATE TABLE report_subscore (
    commit_sha      TEXT NOT NULL REFERENCES report_snapshot(commit_sha) ON DELETE CASCADE,
    score_key       TEXT NOT NULL,
    score           REAL NOT NULL,          -- 0..100
    weight          REAL NOT NULL,          -- share of the health score (renormalised over the sub-scores present); 0 = information only: stored and shown, not scored (SCORE-003)
    detail          TEXT,                   -- JSON: inputs behind the score
    PRIMARY KEY (commit_sha, score_key)
);

-- The stored churn x complexity ranking. Scope: files with fileRole source only (no tests, docs, config, data or generated files), with known churn and bus factor and score > 0 (SCORE-006).
CREATE TABLE report_hotspot (
    commit_sha      TEXT NOT NULL REFERENCES report_snapshot(commit_sha) ON DELETE CASCADE,
    rank            INTEGER NOT NULL,       -- 1-based over the source files in scope; the row count is the "N ranked files"
    path            TEXT NOT NULL,          -- a fileRole source file
    score           REAL NOT NULL,          -- churn_commits x complexity_sum; always > 0
    churn_commits   INTEGER NOT NULL,
    complexity_sum  INTEGER NOT NULL,
    bus_factor      INTEGER NOT NULL,       -- metric_file.bus_factor: human identities; 0 = no human owner
    top_owner_id    INTEGER REFERENCES raw_author(id), -- identity id of the human top owner; NULL = no human owner
    reason          TEXT NOT NULL,          -- short computed explanation, never AI text
    PRIMARY KEY (commit_sha, rank),
    UNIQUE (commit_sha, path)
);

CREATE TABLE report_risk (
    commit_sha      TEXT NOT NULL REFERENCES report_snapshot(commit_sha) ON DELETE CASCADE,
    rank            INTEGER NOT NULL,
    category        TEXT NOT NULL,          -- complexity | ownership | structure | quality | dependency | secret | security
    severity        TEXT NOT NULL,          -- low | medium | high | critical
    title           TEXT NOT NULL,
    detail          TEXT NOT NULL,
    target_kind     TEXT NOT NULL,          -- file | module | package | secret | cycle | security_finding
    target_ref      TEXT NOT NULL,          -- path, module path, package@version, row id, or path:start-end (security_finding)
    PRIMARY KEY (commit_sha, rank)
);

-- -----------------------------------------------------------------------------
-- guard_log: every outbound request to a remote AI provider (Architecture §5)
-- -----------------------------------------------------------------------------

CREATE TABLE guard_log (
    id              INTEGER PRIMARY KEY,
    created_at      INTEGER NOT NULL,
    provider        TEXT NOT NULL,          -- openrouter | anthropic | openai | cli:claude | cli:codex | cli:gemini | ollama
    model           TEXT,
    request_kind    TEXT NOT NULL,          -- ask | explain | summary | diagram | help | codemap | tool (an Investigate tool result, TOOLS-007) | egress_audit (EGRS-008)
    payload_sha256  TEXT NOT NULL,
    payload_bytes   INTEGER NOT NULL,
    findings        TEXT NOT NULL,          -- JSON array of {tier, rule, action, span, message}; never the flagged text
    action          TEXT NOT NULL,          -- sent | redacted | warned_sent | blocked | cancelled | failed | failed_closed | bypassed
    sent_text       TEXT                    -- full sent payload, only if the user enables it
);
CREATE INDEX ix_guard_log_created ON guard_log(created_at);

-- -----------------------------------------------------------------------------
-- ai_*: optional AI output (stage 6 and on-demand). Display only. May reference
-- raw_*; must never be referenced by raw_*, metric_* or report_*.
-- -----------------------------------------------------------------------------

-- Agent-generated code maps and their computed snapshot locks (epic 26).
CREATE TABLE ai_code_map (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    mode            TEXT NOT NULL CHECK (mode IN ('full', 'update')),
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,       -- unix seconds
    duration_ms     INTEGER NOT NULL,
    worktree_dirty  INTEGER NOT NULL CHECK (worktree_dirty IN (0, 1)),
    status          TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
    map_json        TEXT NOT NULL,          -- validated map plus its computed object (window.CODEMAP); '{}' for failed runs
    map_html        TEXT,                   -- NULL when missing or over 2 MB
    lock_json       TEXT NOT NULL,          -- app-computed module fingerprints
    validation_json TEXT NOT NULL,          -- drops, marks and checks with reasons; the parse or schema error of a failed run
    dropped_count   INTEGER NOT NULL DEFAULT 0,
    raw_output      TEXT,                   -- retained for failed runs
    guard_log_id    INTEGER REFERENCES guard_log(id)
);
CREATE INDEX ix_ai_code_map_commit_created ON ai_code_map(commit_sha, created_at);

-- Phone-home audits (EGRS-008, epic 35 §3 and §7): one row per run, on demand.
-- Each claim cites path:line and carries the verdict the app gave it against
-- the code and the static inventory. Only verified claims change a destination
-- (at read time); nothing outside ai_* references this table.
CREATE TABLE ai_egress_audit (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    provider        TEXT NOT NULL,          -- llm:<provider id> (the LLM provider) | cli:claude | cli:gemini
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,       -- unix seconds
    status          TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
    summary_md      TEXT NOT NULL,          -- the model's summary; the error of a failed run
    claims_json     TEXT NOT NULL,          -- JSON array of claims {type, cite, path, line, destination, host, literal, api, statement, verdict, reason}; '[]' for failed runs
    raw_output      TEXT,                   -- retained for failed runs only
    guard_log_id    INTEGER REFERENCES guard_log(id)  -- NULL for a local LLM provider
);
CREATE INDEX ix_ai_egress_audit_commit ON ai_egress_audit(commit_sha, created_at);

CREATE TABLE ai_module_summary (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    module_path     TEXT NOT NULL,
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    summary_md      TEXT NOT NULL,
    guard_log_id    INTEGER REFERENCES guard_log(id)  -- NULL for local (Ollama) requests
);
CREATE INDEX ix_ai_module_summary_module ON ai_module_summary(commit_sha, module_path);

CREATE TABLE ai_answer (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    question        TEXT NOT NULL,
    answer_md       TEXT NOT NULL,
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    guard_log_id    INTEGER REFERENCES guard_log(id),
    retrieval_mode  TEXT NOT NULL DEFAULT 'lexical' CHECK (retrieval_mode IN ('lexical', 'semantic', 'hybrid')),  -- the Ask retrieval mode the answer used (SEMRET-005); answers from before epic 16 read as lexical; investigate answers retrieve nothing and store lexical
    mode            TEXT NOT NULL DEFAULT 'ask' CHECK (mode IN ('ask', 'investigate'))  -- ask: fixed retrieval; investigate: the model called Insight tools, its steps are in ai_tool_call (TOOLS-007)
);

-- The tool calls (steps) of an Investigate answer (epic 36 TOOLS-007), in call order.
CREATE TABLE ai_tool_call (
    answer_id       INTEGER NOT NULL REFERENCES ai_answer(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,       -- the step number, 1-based; the answer cites it as [step:N]
    tool            TEXT NOT NULL,          -- the tool name the model called (unknown names are kept)
    args_json       TEXT NOT NULL,          -- the arguments as the model sent them, JSON
    status          TEXT NOT NULL CHECK (status IN ('ok', 'error', 'timeout', 'rejected', 'withheld')),
    rows            INTEGER,                -- result rows; NULL when the call returned no rows (error, timeout, rejected)
    truncated       INTEGER NOT NULL DEFAULT 0,  -- 1 when the tool capped its rows or the tool-output budget cut the result
    result_json     TEXT,                   -- the tool's result (or error) as returned, capped; JSON
    guard_decision  TEXT CHECK (guard_decision IN ('sent', 'redacted', 'withheld')),  -- the outbound guard on the result; NULL for local providers (no guard)
    guard_log_id    INTEGER REFERENCES guard_log(id),  -- the guard_log row (request_kind tool) of the result; NULL for local providers
    duration_ms     INTEGER NOT NULL,
    created_at      INTEGER NOT NULL,
    PRIMARY KEY (answer_id, seq)
);

-- Citations in an answer, checked against real lines in raw_* before storing.
CREATE TABLE ai_citation (
    answer_id       INTEGER NOT NULL REFERENCES ai_answer(id) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL,
    path            TEXT NOT NULL,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha),
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    is_valid        INTEGER NOT NULL,       -- 0 = model cited lines that do not exist
    leg             TEXT CHECK (leg IN ('lexical', 'semantic', 'lexical+semantic')),  -- the retrieval leg(s) of the snippets the citation overlaps (SEMRET-006); NULL when it overlaps none, or from before epic 16
    PRIMARY KEY (answer_id, ordinal)
);

CREATE TABLE ai_explanation (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    target_kind     TEXT NOT NULL,          -- hotspot | commit | risk | activity | egress
    target_ref      TEXT NOT NULL,          -- path, commit sha, risk rank, for activity the window in days such as 14d, or for egress the destination_key (EGRS-007)
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    body_md         TEXT NOT NULL,
    guard_log_id    INTEGER REFERENCES guard_log(id)
);
CREATE INDEX ix_ai_explanation_target ON ai_explanation(commit_sha, target_kind, target_ref);

-- AI-assisted diagrams (epic 18 AIDIAG-002, FR-120, FR-121, FR-127). The code
-- builds a skeleton (elements and edges with stable IDs, each tied to real
-- lines); the model only groups, names, orders and labels it, and the
-- validator drops any ID not in the skeleton. One row per generation, looked
-- up by (commit_sha, kind, scope_ref, skeleton_sha256): a stored row whose
-- skeleton hash differs from the current skeleton is shown as out of date.
CREATE TABLE ai_diagram (
    id              INTEGER PRIMARY KEY,
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('sequence', 'c4', 'domain', 'annotation', 'question')),
    scope_ref       TEXT NOT NULL DEFAULT '',  -- route, function, computed diagram id or module scope; '' for the whole repo
    question        TEXT,                   -- the question, for kind question; NULL otherwise
    skeleton_sha256 TEXT NOT NULL,          -- SHA-256 of the canonical skeleton JSON the model was given
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    created_at      INTEGER NOT NULL,
    diagram_json    TEXT NOT NULL,          -- the validated output JSON (only skeleton IDs remain)
    dropped_count   INTEGER NOT NULL DEFAULT 0,  -- elements, edges, members, label targets and citations validation dropped
    guard_log_id    INTEGER REFERENCES guard_log(id)  -- the request that produced it; NULL for local providers
);
CREATE INDEX ix_ai_diagram_key ON ai_diagram(commit_sha, kind, scope_ref, skeleton_sha256);

-- Citations in a diagram, checked against real lines in raw_* before storing
-- (citations that do not resolve are dropped, so is_valid is 1 for every row).
CREATE TABLE ai_diagram_citation (
    diagram_id      INTEGER NOT NULL REFERENCES ai_diagram(id) ON DELETE CASCADE,
    ordinal         INTEGER NOT NULL,
    target_id       TEXT NOT NULL,          -- the skeleton element or edge ID the citation supports
    path            TEXT NOT NULL,
    blob_sha        TEXT NOT NULL REFERENCES raw_blob(blob_sha),
    start_line      INTEGER NOT NULL,
    end_line        INTEGER NOT NULL,
    is_valid        INTEGER NOT NULL,
    PRIMARY KEY (diagram_id, ordinal)
);

-- The Share Report's AI narrative (epic 22 SHARE-006, FR-154): 3-5 sentences
-- written from the serialised report model only (never code or secret
-- values). One row per analysed commit and section set, so exporting again
-- reuses it; Regenerate replaces the row.
CREATE TABLE ai_report_narrative (
    commit_sha      TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
    sections_key    TEXT NOT NULL,          -- SHA-256 of the selected sections (the narrative itself left out) and the include-names option
    provider        TEXT NOT NULL,
    model           TEXT NOT NULL,
    text            TEXT NOT NULL,          -- the validated narrative (plain text)
    guard_log_id    INTEGER REFERENCES guard_log(id),  -- the request that produced it; NULL for local providers
    created_at      INTEGER NOT NULL,
    PRIMARY KEY (commit_sha, sections_key)
);

-- -----------------------------------------------------------------------------
-- User decisions (user_*: see the header; Architecture §3)
-- -----------------------------------------------------------------------------

-- Findings the user dismissed, by finding fingerprint, so a dismissal survives
-- re-analysis and code moves: anti-pattern findings (epic 41 FR-211, XLAP-007;
-- metric_antipattern_finding.fingerprint) and secret findings (epic 51
-- FR-255, QFP-007; metric_secret_finding has no fingerprint column: it is the
-- SHA-256 hex of rule id, path and masked preview, computed when read, never
-- the value or the line). rule_id is the catalogue or secret rule id.
-- Read only through src/main/queries/antipatternDismissals.js. The *_at_dismissal
-- columns record where the finding was; commit_sha_at_dismissal is plain text,
-- not a foreign key, because snapshots are pruned and reset (FR-088, FR-105).
CREATE TABLE user_finding_dismissal (
    fingerprint     TEXT PRIMARY KEY,
    rule_id         TEXT NOT NULL,
    reason          TEXT NOT NULL CHECK (reason IN ('not_a_problem', 'intended')),
    path_at_dismissal TEXT NOT NULL,
    dismissed_at    INTEGER NOT NULL,
    commit_sha_at_dismissal TEXT NOT NULL
);
