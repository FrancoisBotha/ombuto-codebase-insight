# Epic 54: Complexity Load Performance

Status: TICKETS
Owner: human
Created: 2026-12-03
Last Updated: 2026-12-03
Depends On: epic_02_FUNCTION_COMPLEXITY, epic_14_FAST_REANALYSIS_AND_TRENDS

---

## 1. Purpose
The Complexity screen takes seconds to minutes to open on larger repos. It
shows "Loading…" until the `complexity:summary` query answers. That query
runs on the main process, so the whole app is frozen while it runs.

Measured on the real `insight.db` files on the owner's machine (2026-12-03,
Node 24, best of three, 10 / 20 thresholds, table limit 100):

| Repo | Files at HEAD | Functions | `getComplexity` | `getComplexityDeltas` |
|---|---|---|---|---|
| `dcaeaf` | 4,915 | 22,985 | **134,815 ms** | no previous snapshot |
| `465062` | 3,113 | 11,970 | **41,595 ms** | no previous snapshot |
| `3b0024` | 2,306 | 14,196 | **40,170 ms** | 71 ms |
| `6a04aa` | 973 | 3,630 | **4,056 ms** | no previous snapshot |
| `65620e` | 1,195 | 3,229 | **2,190 ms** | no previous snapshot |
| `cecc51` | 361 | 3,706 | 1,171 ms | no previous snapshot |
| `add8d1` | 589 | 2,016 | 1,014 ms | no previous snapshot |
| `10cc20` | 213 | 2,961 | 514 ms | no previous snapshot |

The time grows with files × functions, not with either alone.

**Cause.** One statement holds nearly all of the time: Average CC by
Module. Per statement on `6a04aa` (3,630 functions):

| Statement | Time |
|---|---|
| Stat strip aggregate | 6 ms |
| Percentile (run twice) | 5 ms each |
| Histogram | 5 ms |
| Long tail | 4 ms |
| **Average CC by module** | **4,314 ms** |
| Most complex functions | 5 ms |

Every statement in `getComplexity`
(`src/main/queries/complexityQueries.js`) starts from the same `fn` CTE:
a four-table join grouped by symbol, one row per function of the commit.
The module statement joins `fn` to `metric_file` on
`f.path = fn.path`. `fn.path` is `min(t.path)`, an aggregate, so the join
has no index to use on the `fn` side. SQLite's plan puts `metric_file` in
the outer loop and scans `fn` for every file:

```
CO-ROUTINE fn
SEARCH f USING INDEX ix_metric_file_module (commit_sha=?)
SCAN fn
```

Because `fn` is a co-routine, the four-table join and its GROUP BY are
re-run for each of the commit's files: 4,860 times on `dcaeaf`.

Three smaller costs sit on top:
- The `fn` CTE is rebuilt for each of the seven statements.
- Changing the thresholds preset re-runs all seven.
- The in-app Help context (`src/main/help/screenContext.js`) calls the
  same `getComplexity`, so asking Help about this screen freezes the app
  for the same time.

**Prototype.** Read the `fn` rows once, read `path → module_path` from
`metric_file` once, and compute the stat strip, percentiles, histogram,
long tail, module averages and top functions in JavaScript. The module
list was identical to the SQL result on all three repos tested.

| Repo | Functions | Today | Single pass, whole screen |
|---|---|---|---|
| `dcaeaf` | 22,985 | 134,815 ms | **51 ms** |
| `3b0024` | 14,196 | 40,170 ms | **32 ms** |
| `6a04aa` | 3,630 | 4,056 ms | **11 ms** |

Marking the CTE `MATERIALIZED` alone is not enough: the plan still scans
`fn` once per file (5,449 ms on `dcaeaf`).

**Working increment:** On the 22,985-function repo, opening Complexity
shows the full screen in well under a second, switching between 10 / 20
and 15 / 30 is instant, and the app stays responsive throughout. Every
figure on the screen is the same as before.

## Results (CXPERF-004, 2026-12-03)

Measured after CXPERF-001 and CXPERF-002, on the real 22,985-function repo
(`dcaeaf`, HEAD `0003496`), Node 24.22.3, SQLite 3.54.1, table limit 100,
best of three. Evidence and scripts: `docs/ScratchPad/cxperf-004-real-repo/`.

| `getComplexity` on `dcaeaf` | Before | After (best of three) |
|---|---|---|
| 10 / 20 | 134,815 ms | **54.2 ms** |
| 15 / 30 | (same query) | **54.5 ms** |
| Help context limits (50 functions, 10 modules), 10 / 20 | (same query) | 52.9 ms |
| Help context limits, 15 / 30 | (same query) | 52.6 ms |

Both presets are well within the NFR-084 budget of 300 ms. After the app
re-analysed the repo (the saved `insight.db` was schema 30, the app expects
52), the times were 56.7 ms and 47.4 ms.

**Same figures.** The pre-CXPERF-001 `getComplexity` was run on the same
database for both presets. Its whole result (stat strip, histogram, long
tail, module list, function table) was deep-equal to the new result. It
took 133,556 ms and 133,311 ms. Stat strip at 10 / 20: 22,985 functions in
3,491 files, median CC 2, P90 CC 9, 1,894 over 10, 770 over 20 (15 / 30:
1,123 and 408).

**Running app** (Electron, the repo opened in an isolated profile, driven
over the DevTools protocol). "Main stall" is the worst round trip of a
trivial IPC call sent every 5 ms meanwhile.

| Action | Time to full screen | Main stall | Worst frame gap |
|---|---|---|---|
| Open Complexity | 162 ms | 99 ms | 94 ms |
| Switch 10 / 20 ↔ 15 / 30 (four switches) | 70–86 ms | 48–60 ms | 17–22 ms |
| Help context for Complexity (three calls) | 53–59 ms each | 52 ms | 17 ms |

## 2. User Story
As a user opening Complexity on a large repo,
I want the screen to appear at once,
So that I can use it, and the rest of the app, without waiting on a frozen window.

## 3. Scope
- **In Scope:**
  - **Single-pass query** (`src/main/queries/complexityQueries.js`).
    - `getComplexity` reads the commit's function rows once and the
      commit's `path → module_path` map once.
    - It derives everything else in JavaScript: the stat strip (count,
      distinct files, over-warn, over-critical), the nearest-rank median
      and P90, the histogram, the long tail, Average CC by Module and the
      most complex functions.
    - Output is unchanged: the same object shape, values, ordering and
      limits. That includes each list's tie-break order, and dropping
      functions whose file has no `metric_file` row from the module
      averages only.
    - `getFileMetrics` is not touched.
    - The Help screen context calls the same function and gets the
      speed-up for free.
  - **Regression guard.** A test fixture of about 5,000 files and 20,000
    functions, generated in the test, with:
    - an identical-output check against the current SQL implementation,
      kept in the test file as the reference;
    - a time-budget test (NFR-084);
    - a deterministic check that does not depend on wall-clock time: the
      number of statements `getComplexity` prepares does not grow with
      the number of files.
  - **Selection without a rebuild** (`src/renderer/views/ComplexityView.vue`).
    Today one `computed` builds the whole screen model, so clicking a
    table row or a filter pill rebuilds the stat strip, histogram, long
    tail, module list, every row and a map over up to 1,000 delta rows.
    Split it so the panels that depend only on the query result are not
    rebuilt when only the selection or the filter changes. No visual
    change.
  - **Sweep of the other screen queries.** Time every read query the
    screens call (`src/main/queries/*.js`) on the largest local repo and
    record the times in the ticket notes. Any query over 500 ms gets its
    own follow-up ticket; it is not fixed inside this epic.
- **Out of Scope:**
  - Moving queries off the main process (a query worker). That is an
    architecture change for all screens. After this epic the query takes
    tens of milliseconds, so it is not needed here.
  - Staged loading, skeletons and kept results across visits (the epic 24
    pattern). They are not worth their complexity for a query that
    answers in about 50 ms. Reconsider only if the screen is still slow
    after this epic.
  - Computing the thresholds toggle in the renderer. With the query fixed,
    the round trip is fast enough.
  - Running `ANALYZE` at the end of the pipeline. None of the databases
    has planner statistics (`sqlite_stat1`), which is part of why the plan
    is bad. It would change every query's plan, so it needs its own
    measurement and its own epic.
  - New indexes or columns. `Schema.ddl` is untouched.
  - Fixing other slow queries found by the sweep.
  - The metrics the screen shows as "Not measured".

## 4. Functional Requirements
1. FR-263: The Complexity screen shows the same figures, lists and order
   as before for any commit and either thresholds preset. Selecting a row
   or a filter does not rebuild the panels that do not depend on it.

## 5. Non-Functional Requirements
1. NFR-084: On a typical laptop, on a commit of about 5,000 files and
   20,000 functions, `getComplexity` (limit 100) answers within 300 ms.
   Its cost grows linearly with the number of functions and does not grow
   with files × functions. A test runs the query on a generated fixture of
   that size against the budget, and the closeout records the time
   measured on the real 22,985-function repo.

## 6. UI/UX Notes
- No visual change. The existing "Loading…" state stays; it should now be
  barely visible.

## 7. Data Model Impact
- None. No table, column or index changes; `Schema.ddl` is untouched.

## 8. Integration Impact
- `src/main/queries/complexityQueries.js`: the `getComplexity` internals.
  The exports (`COMPLEXITY_BUCKETS`, `DEFAULT_THRESHOLDS`,
  `resolveThresholds`, `severityOf`, the limits) are unchanged.
- `src/main/main.js` (`complexity:summary`) and
  `src/main/help/screenContext.js`: callers, no change expected.
- `src/renderer/views/ComplexityView.vue`: the view model split.
- Tests:
  - `tests/unit/main/queries/complexityQueries.test.js`: must pass
    unchanged.
  - A new perf test beside it, in the style of
    `qualityQueries.duplication.perf.test.js`.
  - The existing `ComplexityView` renderer tests must pass unchanged.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] `getComplexity` returns identical results to the current
      implementation on the existing fixtures and on the generated large
      fixture, for both thresholds presets and for non-default `limit`,
      `moduleLimit` and `tailLimit`.
- [ ] `getComplexity` is within the NFR-084 budget on the generated
      fixture, and the statement-count check passes.
- [ ] The closeout records the time on the real 22,985-function repo
      (today: 134,815 ms).
- [ ] Opening Complexity on that repo, and switching thresholds, does not
      freeze the app.
- [ ] Selecting a row or a filter does not rebuild the stat strip,
      histogram, long tail or module list (asserted in a renderer test).
- [ ] The sweep's times are recorded, and a follow-up ticket exists for
      each query over 500 ms.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Ordering parity.** SQLite orders `path` by UTF-8 bytes; JavaScript
  string comparison orders by UTF-16 code units. They differ only for
  paths with characters outside the Basic Multilingual Plane. Compare by
  code point, or by UTF-8 bytes, and cover it with a test path.
- **Tie-breaks.** Each list has its own ORDER BY (long tail: excess, path,
  start line; modules: average, function count, module path; top
  functions: cyclomatic, cognitive, path, start line). The identical-output
  test must include ties on every key.
- **Blob at two paths.** A blob tracked at two paths yields one function
  row at the first path (`min(t.path)`). Keep that rule in the single
  read. No existing test covers it, so the first ticket adds one.
- **Memory.** One row per function is held for the length of the call:
  about 23,000 small objects on the largest repo. It must not be kept
  after the call returns.
- **Timing tests are flaky under load.** Follow CQPERF-001: best of three
  runs, a generous margin, and the deterministic check beside it.
- **Other callers of the same join.** `getComplexityDeltas`
  (`trendQueries.js`) uses a similar join without the `metric_file` step
  and measured 71 ms for two snapshots of 14,000 functions. It is covered
  by the sweep, not changed here.

## 11. Dependencies
- epic_02_FUNCTION_COMPLEXITY: the query, IPC and screen being optimised.
- epic_14_FAST_REANALYSIS_AND_TRENDS: the Δ column and Rising filter the
  view model carries.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_54_COMPLEXITY_LOAD_PERFORMANCE.md
- related: epic_24_CODE_QUALITY_LOAD_PERFORMANCE.md (the same kind of fix
  for Code Quality)

## 13. Implementation Notes
Suggested split (backend and frontend separate). Suggested ticket prefix:
CXPERF.
1. Single-pass `getComplexity`, with the identical-output test, the
   time-budget test and the statement-count check (main only).
2. Split the Complexity view model so selection and filter changes do not
   rebuild the query-only panels (renderer; independent of 1).
3. Sweep: time every screen query on the largest local repo, record the
   times and open follow-up tickets (no code change).
4. Closeout: measure on the real 22,985-function repo, record the time and
   regenerate the code map (depends on 1 and 2).
