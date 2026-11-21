# Epic 24: Code Quality Load Performance

Status: TICKETS
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-21
Depends On: epic_07_CODE_QUALITY

---

## 1. Purpose
The Code Quality screen is slow to open on larger repos. Every visit shows a
full-screen spinner until all six `quality:*` queries have answered. While
they run, the main process is blocked, so the whole app stops responding.

Measured on real `insight.db` files (2026-11-21, Node 24, warm cache):

| Query | 3,065 files, 1,527 clusters | 1,016 files, 410 clusters |
|---|---|---|
| `getDuplication` | **1,402 ms** | **668 ms** |
| `getQualityStats` | 73 ms | 57 ms |
| `getDocsTodos` | 48 ms | 34 ms |
| `getDeadCode`, `getSmells`, `getUntestedFiles` | < 25 ms each | < 25 ms each |

**Cause.** `getDuplication` computes token counts and similarity at query
time, which is by design (epic 7 §7). For every one of the up to 500
clusters, each instance loads its file's whole text from
`raw_blob_content` and splits the entire file into lines to take a few of
them (`sliceLines`). On the large repo that reads **528 MB** of text for
5,699 instances. Only **11 MB** of it is distinct (411 blobs), so each file
is read about 47 times.

The time breaks down as:

| Step | Time |
|---|---|
| Content fetch | 659 ms |
| Whole-file split | 547 ms |
| Tokenising | 116 ms |
| Similarity | 29 ms |
| Fetch without content | 13 ms |

A prototype reads each blob once per call and slices lines by precomputed
line-start offsets. It brought the query to **241 ms** (large repo) and
**139 ms** (mid repo), with byte-identical token counts and similarity.

The UX costs as much as the raw time:
- `QualityView.vue` awaits all six queries before it draws anything.
- Leaving the screen and coming back fetches everything again behind the
  spinner.
- The loading placeholder is three blank boxes, not the screen's layout.

**Working increment:** On the 3,065-file repo, opening Code Quality shows
the stat strip and tab pills almost at once. The active tab's rows follow
shortly after, with skeleton rows in its place while it loads. Going to
another screen and back shows the previous figures immediately. After a
re-analysis the figures update in place, without a spinner.

## 2. User Story
As a user opening Code Quality on a large repo,
I want the screen to appear quickly and fill in progressively,
So that I'm not left watching a spinner, and the app doesn't freeze while it loads.

## 3. Scope
- **In Scope:**
  - **Faster duplication query** (`src/main/queries/qualityQueries.js`).
    - Within one `getDuplication` call, fetch each blob's content once.
      Cache it per `blob_sha` for that call only, never across calls.
    - Slice instance lines using line-start offsets, not a whole-file
      `split('\n')`.
    - Leave the content join out of the per-cluster instance query.
    - Output is unchanged: same clusters, order, `tokenCount`,
      `similarity` and `kind`.
    - The Help screen context (`src/main/help/screenContext.js`) calls the
      same query and gets the speed-up for free.
  - **Stats first, then tabs.** The view fetches `quality:stats` first and
    draws the stat strip and the tab pills as soon as it arrives. Each
    tab's data then loads separately: the active tab first, then the
    others in the background. A tab that is still loading shows skeleton
    rows that match its layout (the clone table, finding rows, the two
    Docs panels, the Tests tiles and list). The unavailable state ("This
    commit hasn't been analysed yet") still comes from `stats.available`.
  - **Keep results across visits.** Keep the last Code Quality results in
    a renderer store, keyed by repo id and analysed commit (head SHA plus
    the finishing run). Coming back to the screen with the same key draws
    the kept results at once and fetches nothing. When the key changes
    (a run finishes, a re-analysis, a different repo), the kept figures
    stay on screen with a small "Updating…" note in the header until the
    new results replace them. They are cleared when the repo closes.
    Switching to a different repo never shows the old repo's figures.
  - **Layout-shaped placeholder.** Replace the three blank boxes with a
    skeleton of the real layout: six stat cells, the tab row with pill
    placeholders, and table rows. It reads "Loading code quality…".
  - **Cap rendered rows.** Each list draws at most 100 rows at first, with
    "Show 100 more" and "Show all N" buttons under it. N is the query's
    `total` when it exceeds the returned rows. Applies to duplication
    clusters, dead code, smells, TODOs, undocumented exports and untested
    files. Before choosing the cap, measure how long rendering the full
    500-cluster list takes. Record that number in the ticket notes.
- **Out of Scope:**
  - Storing token counts or similarity in `Schema.ddl` (precomputing in
    Transform). Consider it only if the query-time path is still too slow
    after this epic. That needs its own ticket and a schema change.
  - Moving the quality queries off the main process (a query worker).
    That would be an architecture change for all screens.
  - Virtualised scrolling.
  - Speeding up the other Code Quality queries, which already answer in
    under 75 ms.
  - Other screens. The same pattern may help them, but each needs its
    own measurement and its own epic.

## 4. Functional Requirements
1. FR-158: The Code Quality screen draws its stat strip and tab pills as
   soon as the stats query answers. Each tab loads its data separately and
   shows skeleton rows in its own layout while loading. Coming back to the
   screen for the same repo and analysed commit shows the kept results at
   once. When the analysed commit changes, the kept figures stay visible
   with an "Updating…" note until the new results replace them. Lists
   draw at most 100 rows at first, with Show more / Show all.

## 5. Non-Functional Requirements
1. NFR-047: On a typical laptop, on a repo of about 3,000 files with about
   1,500 duplication clusters, `getDuplication` (default limit 500)
   answers within 400 ms. The Code Quality stat strip is drawn within
   300 ms of opening the screen. A test runs the query on a generated
   fixture of that size against a fixed time budget, and the closeout
   records the time measured on a real repo.

## 6. UI/UX Notes
- Skeleton blocks use `var(--om-inset)` on `var(--om-card)`, with a gentle
  pulse. Leave the pulse out under `prefers-reduced-motion`.
- "Updating…" sits in the screen header, right-aligned, with
  `mdi-loading mdi-spin` in `var(--om-teal)` and the text in
  `--om-text-muted` at .7rem. Kept figures are not dimmed.
- The Show more / Show all buttons sit below the last row, centred, in the
  muted text style of the existing Test map link. "Show all" names the
  count: "Show all 1,527".
- Tab pills come from the stats query, so they are correct before the
  tab's rows have loaded.

## 7. Data Model Impact
- None. No table, column or index changes; `Schema.ddl` is untouched.

## 8. Integration Impact
- `src/main/queries/qualityQueries.js`: the `getDuplication` internals.
  The `sliceLines` helper is replaced by a line-offset slicer. The
  exported `codeTokens` and `tokenSimilarity` are unchanged.
- `src/renderer/views/QualityView.vue`: staged loading, per-tab states,
  skeletons, row caps and the "Updating…" note.
- New renderer store, or a slice of an existing one, for the kept results
  (for example `src/renderer/stores/qualityStore.js`). It is cleared
  wherever the repo store resets on repo close or switch.
- `src/renderer/lib/qualityModel.js`: row-cap helpers, if needed.
- Tests:
  - `tests/unit/` coverage for the query: identical output to the
    current implementation on a fixture with repeated files, and the
    time-budget test.
  - Renderer tests for the staged states, kept results and row caps.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] `getDuplication` returns identical results to the current
      implementation on the existing fixtures and on a fixture where many
      instances share files.
- [ ] `getDuplication` is within the NFR-047 budget on the generated
      fixture. The closeout records the time measured on a real repo of
      about 3,000 files.
- [ ] Opening Code Quality draws the stat strip before the tab data has
      loaded, and the active tab shows skeleton rows until its data
      arrives.
- [ ] Leaving and returning to Code Quality with an unchanged repo and
      commit shows results without a loading state and without new
      `quality:*` calls.
- [ ] After a re-analysis finishes, the previous figures stay visible with
      "Updating…" and are then replaced. Opening a different repo never
      shows the previous repo's figures.
- [ ] Lists longer than 100 rows show 100, plus working Show more and Show
      all buttons.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Timing tests are flaky under load.** MODST-009 had to stabilise one.
  Give the time-budget test a generous margin, and make it assert the
  per-blob read count, which is deterministic, as well as the time.
- **Memory.** The per-call blob cache holds each distinct blob's text once
  (11 MB on the large repo). That is far below today's 528 MB of transient
  strings. It must be dropped when the call returns.
- **Kept results going stale.** The cache key must change whenever the
  numbers could: head SHA, the finishing run and the exclusions rebuild
  (EXCL-003). Using the run id that finished is the simplest safe key.
- **Tab state.** `qtab` is a navigation-history location key (epic 23).
  Restoring it via Back must load that tab first.

## 11. Dependencies
- epic_07_CODE_QUALITY: the queries, IPC and screen being optimised.
- epic_23_NAVIGATION_HISTORY: `qtab` as a location key; Back restores the
  tab.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_24_CODE_QUALITY_LOAD_PERFORMANCE.md
- related: epic_07_CODE_QUALITY.md §7 (query-time similarity and tokens)

## 13. Implementation Notes
Suggested split (backend and frontend separate):
1. Duplication query: per-call blob cache, line-offset slicing, an
   identical-output test and the time-budget test (main only).
2. Staged loading: stats first, per-tab loading and skeletons, the
   layout-shaped placeholder (renderer).
3. Kept results across visits, keyed by repo and run, with the
   "Updating…" note (renderer; depends on 2).
4. Row caps with Show more / Show all, after measuring the full-list render
   time (renderer; depends on 2).
5. Closeout: measure on a real ~3,000-file repo, record the times and
   regenerate the code map.
