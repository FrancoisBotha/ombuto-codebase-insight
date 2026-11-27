# Epic 40: Type Safety Scoring and Rust Inline Tests

Status: DONE
Owner: human
Created: 2026-11-27
Last Updated: 2026-11-27
Depends On: epic_07_CODE_QUALITY, epic_39_DEAD_CODE_ACCURACY

---

## 1. Purpose
One very common smell rule, and Rust tests written inside source files,
drag the quality score of Rust repositories far below what their code
deserves.

Audit on 2026-11-27, herdr at e8d7d97 (411 source files): quality
sub-score **54.7**.

- **Type Safety part = 0.** 8,544 findings (7,803 `rust/unwrap`, 722
  `rust/unsafe`) are 20.8 points per source file against a limit of 2
  (`healthScore.js` `QUALITY_LIMITS.smells`). Of the `unwrap` findings, 1,717
  are in test files and about 4,549 in inline `#[cfg(test)]` modules; 1,537
  are production code. Excluding tests alone still leaves the part at 0, because the score counts
  every occurrence: one common rule saturates it.
- **Tests part = 16.5.** 343 of 411 files are "untested", but 196 of them
  carry their own `#[cfg(test)]` module. `testMapping.js` only knows
  separate test files.

Modelled on stored findings, the changes below take the Type Safety part
from 0 to about 91 and the Tests part from 16.5 to about 64: quality from
54.7 to about 83, health up about 4 points.

**Working increment:** The user re-analyses herdr. Type Safety lists only
production findings; the stat strip and help say test code is not checked
and that each rule counts once per file toward the score. Tests shows files
with inline `#[cfg(test)]` modules as tested. Quality reads about 83, and
the trend chart marks the scoring change.

## 2. User Story
As a developer of a Rust (or any) codebase,
I want Type Safety and Tests to reflect real production risk and real test
coverage,
so that one idiomatic pattern doesn't sink my quality score.

## 3. Decisions (2026-11-27, user)
- **A.** Smell rules skip test code: test paths (`isTestPath`) and Rust
  inline `#[cfg(test)]` modules.
- **C.** The score counts each (file, rule) pair once, at its highest
  severity. The list still shows every occurrence.
- **Inline tests.** A Rust source file with a `#[cfg(test)]` module has a
  test.
- **Not doing:** lowering `rust/unwrap` to info (B). Re-evaluate after
  closeout.

## 4. Scope and Functional Requirements
1. **Baseline** (TSAFE-001). A script prints the quality parts and the
   inputs behind them for a stored `insight.db`; herdr-shaped fixtures
   cover each change.
2. **Shared Rust test-region helper** (TSAFE-002). One module returns the
   line ranges of `#[cfg(test)]` / `#[cfg(all(…test…))]` inline modules
   (not `not(test)`) from file text. `deadCode.js` (DEADC-002) uses it
   instead of its own logic.
3. **Smells skip test code** (TSAFE-003). `detectSmells` is not run on test
   paths. In Rust files, findings inside test regions are dropped.
4. **Inline tests count** (TSAFE-004). `mapTestsToSources` marks a Rust
   source file with a test region `has_test = 1`. The Tests tab and reports
   show why (for example "inline tests").
5. **Per-file-rule scoring** (TSAFE-005). The smells part uses
   Σ over distinct (path, rule) of `SMELL_POINTS[max severity]`, divided by
   source files, against the same limit. Bump `WEIGHTS_VERSION`, so trends
   show a scoring boundary (`trendQueries.js` comparability). Reports and
   the AI metrics tool state the definition.
6. **UI and help** (TSAFE-006). The Type Safety tab says test code is not
   checked and how the score counts. Tests shows inline-tested files.
   `quality.md`, `metrics.json` and `screenContext.js` match.

Out of scope: per-rule severity changes, new smell rules, suppressions,
non-Rust inline tests (Python doctests, D/Zig unittest blocks); create
tickets later if needed.

## 5. Non-Functional Requirements
- The test-region scan is linear in file length and runs once per Rust file
  per transform.
- No extraction change: everything here is transform or report work, so
  `EXTRACT_VERSION` is not bumped. Re-running transform and load-reporting
  refreshes existing snapshots.

## 6. Data Model Impact
None expected. `metric_smell` keeps one row per occurrence;
`metric_file.has_test` keeps its meaning (now also set by inline tests).
If a ticket adds a column (for example a has-test source), update
`Schema.ddl` in that ticket. TSAFE-007 did: `metric_file` gained
`inline_test_modules`, `inline_test_start_line` and `inline_test_end_line`
(schema version 44, migrated in place from 43), see §10.6.

## 7. Integration Impact
`src/worker/stages/transform.js` (steps 5b and 8),
`src/worker/transform/smells.js`, `testMapping.js`, `deadCode.js`;
`src/shared/report/healthScore.js`, `src/worker/report/providers.js`,
`src/worker/stages/loadReporting.js`, `src/main/queries/qualityQueries.js`,
`src/main/queries/trendQueries.js`, report renderers, `metricsTools.js`,
`src/renderer/lib/qualityModel.js`, `QualityView.vue`, help files.

## 8. Acceptance Criteria
- [x] herdr: no smell finding in a test file or `#[cfg(test)]` module; the
      Type Safety part is at least 85; files with inline tests have
      `has_test = 1`; quality at least 80. (§10.2, §10.3)
- [x] A file with 40 `unwrap` calls contributes the same score points as one
      with 1; the list still shows 40. (§10.5)
- [x] Non-Rust repositories (this repository, LibreChat, jefffinance) change
      only through test-path exclusion and per-file-rule counting; recorded.
      (§10.2)
- [x] Trend charts show a scoring boundary across the change. (§10.4)
- [x] UI, help, reports and AI context agree. They all read the inline-test
      facts Transform stores on `metric_file`, and the report model reads no
      source text (NFR-044). (§10.6)
- [x] Closeout records before/after parts per repository and regenerates the
      code map. (§10.2, §10.7)

## 9. Risks
- Per-file-rule counting hides "how bad" a file is in the score; the list and
  per-rule chips still show volume.
- A `#[cfg(test)]` module with one trivial test marks the file tested. This
  matches how a separate test file is treated (conventions, not coverage).
- Every repository's quality score shifts; the weights-version boundary
  prevents false trend changes.

## 10. Tickets and Closeout
TSAFE-001 … TSAFE-007 in the backlog (`epic_ref` this file). §10.8 lists
the follow-up tickets this closeout found.

### 10.1 Method (TSAFE-007, 2026-11-27)
- **Same input, two codes.** Each repository was analysed twice, headless,
  at the **same commit** and with the same analysis exclusions as its stored
  analysis, into a fresh throw-away `insight.db`: the Extract files,
  Transform and Load reporting stages (no history, blame, dependencies or AI,
  none of which feed the quality sub-score).
  - **Before:** the code at `de90804` (TSAFE-001: the baseline script and
    fixtures, no scoring change yet; `WEIGHTS_VERSION` `provisional-6`).
  - **After:** the epic 40 code at `a37e46c` (TSAFE-006, plus this ticket's
    test changes; `provisional-7`).
  So the difference is epic 40 alone. The stored app databases were not
  touched.
- **Parts:** `scripts/quality-baseline.mjs` of each code version on its own
  database (the before script scores with the before formula). The printed
  quality score matched the stored `report_subscore` score in every run.
- Exclusions: this repository `.ombutocode/`, `docs/`; jefffinance
  `.jeffcode/`, `.claude/`, `docs/`; herdr and LibreChat none.

### 10.2 Before / after quality parts

Quality parts are 0–100. Weights: duplication 0.25, dead code 0.15, Type
Safety (smells) 0.15, docs / TODOs 0.15, tests 0.30.

| Repository (commit) | Duplication | Dead code | Type Safety (smells) | Docs / TODOs | Tests | **Quality** |
|---|---|---|---|---|---|---|
| herdr (`e8d7d97`) | 94.1 → 94.1 | 74.7 → 74.7 | **0 → 90.1** | 100 → 100 | **16.5 → 64.5** | **54.7 → 82.6** |
| ombuto-codebase-insight (`512d053`) | 96.9 → 96.9 | 91.1 → 91.1 | 93.6 → 99.9 | 98.1 → 98.1 | 69.1 → 69.1 | 87.4 → 88.3 |
| LibreChat (`0003496`) | 99.3 → 99.3 | 89.9 → 89.9 | 52.1 → 97.4 | 99.3 → 99.3 | 50.7 → 50.7 | 76.2 → 83.0 |
| jefffinance (`788b35a`) | 57.3 → 57.3 | 97.8 → 97.8 | 100 → 100 | 100 → 100 | 71.9 → 71.9 | 80.6 → 80.6 |

Inputs behind the changed parts:

| Repository | Smell findings | Of them in test paths | Scored points per source file (limit 2) | Tested / source files |
|---|---|---|---|---|
| herdr | 8,544 → 1,977 | 1,789 → 0 | 20.79 (every finding) → 0.20 (81 file-rule pairs) | 68 → 265 of 411 |
| ombuto-codebase-insight | 91 → 4 | 87 → 0 | 0.13 → 0.003 (4 pairs) | 451 → 451 of 653 |
| LibreChat | 2,931 → 436 | 2,495 → 0 | 0.96 → 0.05 (201 pairs) | 1,474 → 1,474 of 2,908 |
| jefffinance | 0 → 0 | 0 → 0 | 0 → 0 | 64 → 64 of 89 |

- **herdr:** `rust/unwrap` 7,803 → 1,399 findings (234 → 38 files) and
  `rust/unsafe` 722 → 563 (57 → 38 files). Test files and inline
  `#[cfg(test)]` modules no longer produce findings, and the remaining
  1,977 production findings count as 81 file-rule pairs. 197 files became
  tested through their own `#[cfg(test)]` module.
- **Non-Rust repositories** changed only in the Type Safety part (test-path
  exclusion and per-file-rule counting). Tests, dead code, duplication and
  TODOs are identical. This repository's remaining 4 findings are 3
  `js/eslint-disable` (info) and 1 `ts/ts-ignore`. LibreChat lost most of its
  `ts/non-null-assertion` findings (2,195 → 210), which were in test files.
  jefffinance has no smells, so only the weights version changed.
- The epic's model (§1: Type Safety about 91, Tests about 64, quality about
  83) matches the measured 90.1, 64.5 and 82.6.

### 10.3 herdr against the §8 targets
- Type Safety part 90.1 (target at least 85) and quality 82.6 (target at
  least 80): **met**. No follow-up ticket is needed for the targets.
  Decision B (lowering `rust/unwrap` to info) is not needed.
- No smell finding lies in a test path (0 of 1,977), and none lies inside a
  `rustTestRegions` region. Every stored herdr Rust finding was checked
  against the regions of its file at `e8d7d97`: 0 hits.
- Of the 224 non-test Rust files with a `#[cfg(test)]` module, 223 have
  `has_test = 1`. The other one, `vendor/portable-pty/src/cmdbuilder.rs`, is
  vendored code with `has_test` NULL: it is not a source file, so it is
  neither tested nor untested.

### 10.4 Trend boundary in the running app
A jefffinance database with two snapshots, `3f80011` analysed by the before
code (`provisional-6`) and `788b35a` by the after code (`provisional-7`),
was opened in the built app (`npm run build`, Electron). The Overview
health score's trend reads "Not comparable since 27 Nov" with the ruler
marker (`ov-score-trend-boundary`). Its tip says "The health score formula
changed (provisional-6 → provisional-7), so scores before and after are not
comparable." Every sub-score row shows "Not comparable" instead of a better
or worse arrow. When a stored herdr analysis (`provisional-6`) is next
re-analysed, it shows the same boundary.

### 10.5 Tests and build
- TSAFE-001's last `it.fails` case (TSAFE-005: 40 `unwrap` calls score the
  same as 1) passed but was still marked `it.fails`. It is now a plain `it`
  (`tests/unit/worker/transform/smells.rustTestCode.test.js`). No `it.fails`
  case is left in that file.
- `tests/unit/scripts/qualityBaseline.test.js` (TSAFE-001) still asserted
  the before scoring (smells part 0, quality 55). It now asserts the
  TSAFE-005 rule: 7 pair points over 4 source files gives part 12.5 and
  quality 57.5.
- `npm run build` passes.
- Full `npx vitest run` on the closeout machine (Windows,
  `core.autocrlf=true`): 35 failing tests in 23 files before the two test
  fixes above, 32 in 22 after.
  - 31 of those 32 fail identically on the pre-epic commit `c5bf6de7`
    (DEADC-015): the classes §13.5 of epic 39 lists, such as help coverage
    and budgets, AI boundary and schema-version checks, the preload bridge,
    the MCP server, CRLF Ruby smell fixtures and `transform.test.js` row
    counts. They are outside epic 40.
  - The one epic 40 failure was `tests/unit/main/report/reportCanary.test.js`
    ("never reads raw_blob_content"). It is fixed in this ticket (§10.6)
    and passes, so the remaining failures are the 31 pre-existing ones.

### 10.6 Fixed: the report model read source text
`getInlineTestedFiles` (`src/main/queries/qualityQueries.js`, TSAFE-006)
found inline-tested files by reading `raw_blob_content` and re-running
`rustTestRegions`. `getQualityStats` calls it, so the report model read
stored source text, which NFR-044's no-source canary forbids.

TSAFE-007 fixes it at the source:
- Transform step 5b (`src/worker/stages/transform.js`) already computes the
  `rustTestRegions` of every Rust file for `has_test`. It now also stores,
  on each Rust source file's `metric_file` row, `inline_test_modules` (the
  number of inline test modules, 0 when none) and the first module's
  `inline_test_start_line` / `inline_test_end_line`. They are NULL for every
  other file.
- `getInlineTestedFiles` reads only those columns (`has_test = 1 AND
  inline_test_modules > 0`). The Tests tab, stat strip, help screen context
  and report model therefore read no source text.
- `Schema.ddl` has the three columns. `SCHEMA_VERSION` is 44, and version 43
  databases are migrated in place by adding the columns from `Schema.ddl`
  (`src/shared/db/insightDb.js`). Their values stay NULL, and the
  inline-tested list stays empty, until Transform runs again (re-analyse).
  Scores do not change: the quality part already used `has_test`.
- Tests: `tests/unit/main/queries/qualityQueries.inlineTests.test.js` checks
  the stored columns and that the Tests tab queries never name
  `raw_blob_content`. `reportCanary.test.js` passes again.

### 10.7 Code map
Regenerated in this ticket: `docs/Code Map/codemap.html`, `codemap.json`
and `codemap.lock`, written together from the current tree under the Code
Map skill rules (`docs/Skills/Insight/Code Map.md`). Since the last map
(`0773bfe`), every module fingerprint changed except `ext-grammars`,
`inference-host`, `insight-db`, `main-pipeline`, `main-settings`,
`mcp-server`, `resources-other` and `root-config`. The 20 nodes, edges and
flows are unchanged:
- every evidence path and symbol was re-checked against the source (none
  stale);
- the worker-transform node gained `rustTestRegions` (evidence and role);
- the new test files of epics 39 and 40 were added to the nodes they
  import.

After the §10.6 fix, the three files were re-stamped together against
`83fbcd5` (the master merge). The `insight-db`, `main-queries`,
`worker-pipeline`, `worker-transform` and `tests` fingerprints changed.
Every other fingerprint was recomputed and matched. Nodes, edges and flows
are unchanged, because the fix adds no module, import or flow.

### 10.8 Follow-up tickets (scope rule: not expanded here)
- ~~Store why a file is tested~~: done in TSAFE-007 (§10.6), so no ticket
  is needed.
- **Pre-existing full-suite failures** (§10.5). The 31 tests that already
  failed before this epic, as epic 39 §13.5 lists.
