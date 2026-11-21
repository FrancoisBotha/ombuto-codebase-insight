# Epic 27: Flow Reach & Chokepoints (Entry Points in Any Language)

Status: IMPLEMENTED (verified in the running app on jefffinance and ost-reactive-old, 2026-11-22)
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-22
Depends On: epic_03_HOTSPOTS, epic_06_MODULE_STRUCTURE, epic_15_ANALYSIS_EXCLUSIONS, epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_20_STATE_TEST_AND_API_DIAGRAMS, epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR

---

## 1. Purpose
Hotspots ranks files by churn × complexity. It doesn't say how much of the
system depends on a file. A file that most flows pass through is risky to
change even if it rarely changes. And a file that every path from a set of
entry points must pass through is a chokepoint: break it and all of those
flows break.

Insight already has the call graph (`metric_call_edge`, for TS/JS, Python,
Java, C#, Go and Rust) and the import graph (`metric_import_edge`). What's
missing:
- **Entry points other than HTTP routes.** Only HTTP routes in seven
  frameworks are detected today, so CLIs, workers, libraries and desktop
  apps show almost no flows.
- **A transform that walks the graphs from each entry point.**

This epic adds a general **entry point** model that works for any language
with call or import extraction, and computes, deterministically per commit:
- **Flow reach:** how many entry points reach a file.
- **Blast radius:** which entry points a file can affect.
- **Chokepoints:** files that every path from an entry point to most of its
  code passes through (dominators).

**Working increment:** On jefffinance, Hotspots gains a "Flow reach"
column. Sorting by it puts the shared service layer on top, with a tooltip
such as "Reached by 31 of 38 entry points (29 HTTP routes, 2 mains)".
Filtering to "Chokepoints" shows the files that dominate at least one entry
point. The file view's new Flows panel lists the entry points that reach the
file, grouped by kind, and links each HTTP route to its request flow
diagram.

## 2. User Story
As a developer about to change a file,
I want to know how many flows run through it and which ones,
So that I can judge the impact of a change and test the right paths.

## 3. Scope
- **In Scope:**
  - **Entry point model.** Every entry point has:
    - `kind`: one of main, http_route, cli_command, job, message, ipc,
      event, public_api, test or user;
    - the rule or framework that found it;
    - a label;
    - a path, a line and a handler symbol (null when it can't be resolved).

    Detected entry points are extracted per blob into `raw_entry_point`.
    HTTP routes stay in `raw_route`. Transform combines them into
    `metric_entry_point` per commit.
  - **Program mains (any language with a parser).**
    - Go: `func main` in `package main`.
    - Rust: `fn main` in `src/main.rs` and `src/bin/*.rs`.
    - Java: `public static void main(String[])`.
    - C#: `static Main`, and top-level statements in `Program.cs`.
    - Python: the `if __name__ == "__main__":` block, plus `__main__.py`.
      The block is the handler, and the calls in it are its edges.
    - TS/JS: files named by `main`, `bin` or `exports` in `package.json`,
      and Electron's main entry. The handler is the file's top-level code.
  - **Public API fallback (no framework rules).** An exported function or
    method (`raw_symbol.is_exported` = 1) with no incoming call edge from
    inside the repo is a `public_api` entry point. This covers libraries and
    anything the rules miss.
    - It is only applied to symbols that no other entry point reaches, so
      it doesn't double-count.
    - It's capped at 500 per repo. Above the cap, the largest by reach are
      kept, and the cap is shown.
  - **Tests.** Test functions in test files (`metric_file.is_test`) are
    `test` entry points. They are counted separately from production
    entry points everywhere; they answer "is this exercised?", not "what
    depends on this?".
  - **User-defined entry points.** Repository Settings gets an "Entry
    points" list where the user adds a file or a `path#symbol`. It is
    stored per repo and applied by transform, so changing it re-runs
    transform only.
  - **Reach.**
    - For each entry point, walk forward over `metric_call_edge` from the
      handler and collect the reached functions and their files.
    - Edges are split by strength:
      - **strong**: exact, import or typed_receiver;
      - **weak**: name_only.

      Reach is computed twice: strong edges only, and all edges.
    - **Import-level fallback.** When the entry point's file has no
      outgoing call edges (a language without call extraction, or
      top-level-only code), walk `metric_import_edge` from the entry file
      instead, and mark that entry point's reach `import`-level.
  - **Chokepoints (dominators).**
    - For each entry point, collapse its strong reachable subgraph to files
      and build the dominator tree rooted at the entry file, using the
      iterative Cooper–Harvey–Kennedy algorithm.
    - A file is a **chokepoint** of an entry point when it is not the entry
      file and it dominates at least half of that entry point's reached
      files. The threshold is a documented constant next to the transform.
  - **Stored per commit.**
    - `metric_flow_entry_file`: one row per entry point and reached file,
      with the level (call or import), whether it was reached by strong
      edges, and the count of files it dominates for that entry point.
    - `metric_flow_file`: per-file aggregates:
      - production entry points reached (strong and with weak edges);
      - test entry points reached;
      - entry points dominated;
      - the counts by kind;
      - an `approximate` flag when any of its reach is import-level or
        weak only.
  - **Exclusions** (Epic 15) apply. Excluded and vendored files are
    neither entry points nor reached.
  - **Extractor version.** Bumped for `raw_entry_point` (FR-105), so the
    next analysis rebuilds.
  - **Queries (IPC).**
    - `getFlowReach(path)`: the file's counts, and its entry points grouped
      by kind, with chokepoint marks and level.
    - `listFlowReach`: per-file aggregates for Hotspots.
    - `getEntryPoints`: all entry points, with their counts and reach size.
  - **UI.**
    - **Hotspots:**
      - a "Flow reach" column (production entry points, strong), sortable;
      - a tooltip with the total, the breakdown by kind and the weak-edge
        count;
      - a "Chokepoints only" filter;
      - an "untested" mark when the file's `has_test` = 0.
    - **File view:** a **Flows** panel showing:
      - "Reached by N of M entry points";
      - the entry points grouped by kind, each opening its handler, and
        HTTP routes also linking to their request flow diagram;
      - the chokepoint marks;
      - the tests that reach the file, listed separately;
      - an "approximate" note when it applies.
    - **Repository Settings:** the Entry points list.
  - **Help.** Glossary entries for Flow reach, Chokepoint, Entry point and
    Approximate reach (NFR-041). The Hotspots and file view help files are
    updated.
  - **More entry point families** (separate tickets, each adding rules to
    the parse stage):
    - **CLI commands:** commander and yargs (JS), click, typer and argparse
      sub-commands (Python), cobra (Go), clap (Rust), picocli (Java),
      System.CommandLine (C#).
    - **IPC and events:** Electron `ipcMain.handle` / `ipcMain.on`, and
      worker `parentPort.on('message')` / `onmessage` (JS).
    - **Jobs and messages:**
      - Spring `@Scheduled`, `@KafkaListener`, `@RabbitListener` and
        `@JmsListener`;
      - Celery `@task` / `@shared_task`;
      - NestJS `@Cron`, `@MessagePattern` and `@EventPattern`;
      - BullMQ `new Worker`;
      - .NET `BackgroundService` / `IHostedService`.
    - **More HTTP frameworks** (`raw_route`): Go `net/http` and gin, Rust
      axum, Django URLconf, Koa.
- **Out of Scope:**
  - Changing the hotspot score or the health score to include reach. That
    is a product call; reach is shown next to them.
  - Betweenness centrality.
  - Runtime tracing or coverage data.
  - Resolving dependency injection, reflection or event-bus dispatch. These
    paths are invisible, and the help says that reach is a lower bound.
  - A dedicated "Impact" screen. Possible follow-up: a key risk on Overview
    for "central and untested" files.

## 4. Functional Requirements
1. FR-167: Analysis detects entry points in every supported language:
   - program mains (Go, Rust, Java, C#, Python, TS/JS through
     `package.json`);
   - HTTP routes;
   - exported functions with no caller in the repo (public API, capped);
   - tests (as a separate kind);
   - entry points the user lists in Repository Settings.

   Each has a kind, a rule, a label, a location and a handler.
2. FR-168: For each commit, each file gets its flow reach: how many
   production entry points reach it through the call graph. It is given
   with strong edges only and including name-only edges, broken down by
   kind, with tests counted separately. Files in languages without call
   extraction use the import graph and are marked approximate.
3. FR-169: A file is marked a chokepoint for an entry point when every path
   from that entry point to at least half of its reached files passes
   through it (file-level dominator tree). Each file records how many entry
   points it is a chokepoint for.
4. FR-170: Hotspots shows a sortable Flow reach column with a breakdown
   tooltip, a "Chokepoints only" filter and an untested mark. The file view
   has a Flows panel listing the entry points that reach the file, by kind,
   with chokepoint marks, the tests that reach it, and links to handlers
   and request flow diagrams.
5. FR-171: Further entry point families are detected: CLI commands, IPC and
   event handlers, scheduled jobs and message consumers, and HTTP routes
   for Go (`net/http`, gin), Rust (axum), Django and Koa.

## 5. Non-Functional Requirements
- NFR-053: Flow reach is deterministic. The same commit, exclusions and
  user entry points always give identical `metric_flow_*` rows, and nothing
  in it uses AI. A test runs the transform twice on a fixture and compares
  the rows.
- NFR-054: The reach and dominator transform adds no more than 15% to
  Transform time on the reference repo. It is recomputed only when call
  edges, import edges, entry points or user entry points changed.
- NFR-055: Reach never claims more than the graph shows. Weak (name-only)
  reach is always reported separately, import-level reach is marked
  approximate, and the help states that dynamic dispatch, dependency
  injection and event buses can hide paths, so reach is a lower bound.

## 6. UI/UX Notes
- Column header: "Flow reach". Cell: "31 / 38", with a small bar.
  Chokepoint files get `mdi-source-branch-sync` and the tooltip "Chokepoint
  for 9 entry points".
- Flows panel: kind groups in a fixed order (HTTP routes, CLI commands,
  mains, jobs and messages, IPC and events, public API, user), then Tests,
  collapsed by default. Each row shows the label, its path:line and a
  chokepoint mark.
- The "approximate" note is muted text with a tooltip explaining
  import-level reach.

## 7. Data Model Impact
All changes go in `docs/Data Model/Schema.ddl` in the same ticket that
adds them.
- `raw_entry_point` (references `raw_blob` and `raw_symbol`): `id`,
  `blob_sha`, `kind`, `rule`, `label`, `handler_symbol_id` (nullable),
  `handler_text`, `line`.
- `metric_entry_point` (references `raw_snapshot`): `commit_sha`,
  `entry_id` (stable text id), `kind`, `rule`, `label`, `path`, `line`,
  `symbol_id` (nullable), `source` (raw_entry_point | raw_route |
  public_api | test | user) and `reach_files`.
- `metric_flow_entry_file`: `commit_sha`, `entry_id`, `path`, `level`
  (call | import), `strong`, `dominated_files`.
- `metric_flow_file`: `commit_sha`, `path`, `reach_prod`,
  `reach_prod_weak`, `reach_test`, `chokepoint_count`, `by_kind` (JSON
  counts) and `approximate`.
- `raw_route.framework` gains `gin`, `nethttp`, `axum`, `django` and
  `koa`.
- The user entry points are per-repo settings, not `insight.db` rows.

## 8. Integration Impact
- Worker:
  - `src/worker/parse/entryPoints/` with per-language rules for mains and
    each family;
  - `src/worker/parse/routes/` for the new frameworks;
  - `src/worker/transform/entryPoints.js` and
    `src/worker/transform/flowReach.js` (reach, dominators, import
    fallback).
- Main:
  - queries `getFlowReach`, `listFlowReach` and `getEntryPoints`;
  - the per-repo settings store for user entry points, with IPC.
- Renderer: the Hotspots view, the file view Flows panel, Repository
  Settings, `insightData.js`, and the glossary and help files.

## 9. Acceptance Criteria
- [ ] The application builds and runs. On jefffinance, Hotspots sorts by
      Flow reach, the tooltip shows the breakdown, and "Chokepoints only"
      filters. The file view's Flows panel lists entry points by kind.
- [ ] On fixture repos in Go, Rust, Java, C#, Python and TS/JS, mains and
      public API entry points are detected and reach is computed.
- [ ] A file in a language without call extraction is reached through
      imports and marked approximate.
- [ ] NFR-053 (determinism) and NFR-054 (time budget) tests pass.
- [ ] Each extra entry point family is detected on its fixtures.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Hub utilities dominate the ranking.** Loggers and formatters are
  reached by everything. Sorting is by reach, but the untested mark,
  churn and the chokepoint filter in the same table help separate
  "central" from "risky". Weighting is left to a later product call.
- **Public API noise.** Large libraries can have thousands of exports. The
  cap, and leaving out symbols already reached by other entry points, keep
  it bounded. Tune the cap after measuring on a real library repo.
- **Row volume.** `metric_flow_entry_file` is entry points × reached files.
  Measure on the reference repo; if it is too large, store only the
  per-file aggregates plus per-entry lists for chokepoints, and compute the
  per-file entry list on demand.
- **Top-level code** (Python `__main__` blocks, JS entry files) has no
  enclosing function in `raw_call`. The mains ticket must record those
  calls under a synthetic module-level caller, or fall back to imports.

## 11. Dependencies
- Used by epic_26_CODE_MAP: the Code Map prompt, its validation and its
  computed columns read the entry points and `metric_flow_*` tables, so
  this epic ships first.

- epic_19: call extraction and resolution (`metric_call_edge`),
  `raw_route` and request flow diagrams.
- epic_06: the import graph. epic_20: the test map (`has_test`).
- epic_03: the Hotspots screen. epic_15: exclusions. epic_21: glossary and
  help.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_27_FLOW_REACH_AND_CHOKEPOINTS.md

## 13. Implementation Notes
Tickets:
- FLOW-001: `raw_entry_point` and program mains in every language.
- FLOW-002: `metric_entry_point`, public API, tests and user entry points.
- FLOW-003: the reach, dominator and import fallback transform.
- FLOW-004: queries and glossary.
- FLOW-005: UI and closeout.
- FLOW-006: CLI commands.
- FLOW-007: IPC and events.
- FLOW-008: jobs and messages.
- FLOW-009: more HTTP frameworks.

FLOW-006 to FLOW-009 depend only on FLOW-001 and can run in any order
after it.

FLOW-003 measurements (2026-11-21, full pipeline, first run then an
unchanged re-run; `stats.flowReach` of the Transform stage):
- jefffinance (341 files, 3,295 call edges, 1,935 entry points): flow reach
  55 ms of 849 ms Transform (6.5%); 19 ms on the re-run (inputs unchanged,
  rows kept). `metric_flow_entry_file`: 5,397 rows.
- ombuto-codebase-insight (1,567 files, 9,851 call edges, 1,403 entry
  points): 171 ms of 2,758 ms Transform (6.2%); 58 ms on the re-run.
  `metric_flow_entry_file`: 17,423 rows.

Both are within NFR-054's 15%, and row volume is far below 1M, so the §10
fallback is not needed.
