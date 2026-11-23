# Epic 32: Analysis Pipeline Screen

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-23
Depends On: epic_01_OPEN_AND_INVENTORY, epic_14_FAST_REANALYSIS_AND_TRENDS

---

## 1. Purpose
The Indexing screen (`src/renderer/views/IndexingView.vue`) is the only place
that shows how the pipeline ran, but the user can only reach it while a run
is in flight:
- It has no sidebar or palette entry. Opening a repo without a snapshot,
  ⌘R and the sidebar refresh button navigate to it.
- When the run completes, `repoStore.handleEvent` sends the user to
  Overview, so the stage table disappears just as it becomes complete.
- Every run executes every stage. Slow stages, above all **Embed code** (a
  first embedding can take about 15 minutes on CPU, epic 16 NFR-029) and
  **AI enrichment**, run on every re-analysis. The only way to skip them is
  to turn the feature off globally in Settings, and today that also clears
  results. For example, `secretScan === false` deletes the commit's secret
  findings.

This epic makes the screen a permanent **Analysis Pipeline** entry in the
side menu, showing the last run at any time. Each stage that can run
independently gets an on/off switch for this repo. **A switch only decides
whether the stage runs. Turning it off never removes data:** the stage's
last results stay in use until the user turns it back on and re-runs.

**Working increment:** On an analysed repo, the user opens **Analysis
Pipeline** from the sidebar and sees the last run. Embed code took 9
minutes. They switch **Embed code** off and press ⌘R after a pull. The run
skips Embed code with "Off for this repo", and Ask keeps working from the
existing index. Later the user switches Embed code back on and presses ⌘R,
and the index catches up.

## 2. User Story
As a user who re-analyses one repository often,
I want to switch slow, independent pipeline stages off for this repo
without losing their results,
So that routine re-analysis is quick and I choose when those stages run
again.

## 3. Scope
- **In Scope:**
  - **Side menu entry.**
    - Add an `Analysis Pipeline` item (icon `mdi-pipe`, or `mdi-cogs` if
      `pipe` reads poorly at sidebar size) in a new last group,
      **Pipeline**, after Share. It opens the existing `indexing` screen.
    - The screen id stays `indexing`, so navigation history (epic 23) and
      existing tests keep working.
    - Append it to `NAV` after `report`, so ⌘1–⌘9 stay as they are. It has
      no number shortcut.
    - Add it to the command palette as "Analysis Pipeline". The collapsed
      rail shows the icon with its tooltip.
    - While a run is in flight, the item shows a small spinner badge.
  - **The screen at rest.**
    - Title "Analysis Pipeline".
    - The sub line gives the repo path and branch @ SHA, then either
      "running · started 2m ago" or "last run finished 3h ago · took
      4m 12s".
    - With no run in flight, the stage table shows the open commit's last
      run from `pipeline_run` / `pipeline_stage`. For each stage it shows
      the status, rows written, the skip or failure reason and the
      **duration** (from `started_at` / `finished_at`).
    - The event log reads "No run in progress" until a run starts. "Start
      exploring now" shows only while a run is in flight.
    - The header's **Re-run** button is the usual incremental re-analysis
      (⌘R, `repoStore.reanalyse`).
  - **No jump to Overview.** The run-complete redirect to Overview applies
    only to a repo's **first** analysis, when it was opened without a
    snapshot. A re-run leaves the user where they are.
  - **Stage switches.** Each stage row in the table carries an on/off
    switch, but only for stages that can run independently (the table
    below). Other rows show `mdi-lock-outline` with the reason. Changing a
    switch applies from the next run; the screen shows "Applies from the
    next run" until then.

    | Stage | Switch | Why |
    |---|---|---|
    | Extract files | No | Every other stage reads its `raw_*` rows (tree, blobs, symbols, imports). |
    | Extract history | **Yes** | It reads nothing from other stages. Commits already extracted stay in `raw_commit` (not tied to a snapshot), so churn, co-change and hotspots use the history up to the last time it ran. Transform and Reporting already handle missing history (epic 3 FR-023). |
    | Extract blame | **Yes, while Extract history is on** | It needs `raw_commit` rows for the commits it blames. Lines blamed to a missing commit are dropped. Blame ranges are keyed by blob and path, so files that haven't changed keep their ownership, and Transform rebuilds `metric_ownership` from them. With Extract history off, this switch is turned off and locked with "Needs Extract history". |
    | Transform structure & history | No | It builds every `metric_*` table that Reporting and the screens read. |
    | Dependencies & secrets | **Yes, as two switches:** Dependencies and Secret scan | It reads only `raw_*` rows (lockfiles, blob content, tree entries, and blame optionally, for `first_seen_sha`). Nothing reads its output except Reporting, which already copes with no dependencies or findings. |
    | Load reporting | No | It builds the snapshot (`report_*`) that every screen reads. |
    | AI enrichment | **Yes** | It reads only Transform output: `metric_module` in the worker, and also `metric_file` and `metric_module_edge` in main's summary service. Transform always runs. Its output, `ai_module_summary`, is read only by the screens. |
    | Embed code | **Yes** | It reads only `raw_*` rows. Its vectors (`raw_code_chunk`) are keyed by blob and model, so they stay valid for unchanged files. |

  - **Off never removes data.**
    - When a stage's switch is off, the run records it as `skipped` with
      the reason "Off for this repo". The stage's delete-then-insert step
      does not run, so nothing of it is touched.
    - **Results keyed by blob or global** (Extract history, Extract blame,
      Embed code) need nothing more. Unchanged files keep their results.
      New commits, or files changed since, have none until the stage runs
      again.
    - **Results keyed by commit** (Dependencies: `metric_dependency`,
      `metric_dependency_advisory`; Secret scan: `metric_secret_finding`;
      AI enrichment: `ai_module_summary`) would be empty at a new commit.
      So a run at a new commit **carries them forward**: it copies the rows
      unchanged from the newest commit that ran the stage. Screens and
      Reporting then read them as usual.
    - If the stage has never run for this repo, there is nothing to keep.
      The screens show their existing "not analysed" or "off" state.
  - **Origin note.** Results are older than the open commit when they were
    carried forward, or when Extract history or Embed code was off while
    files changed. The screen showing them then gets one muted line, for
    example:
    - "Dependencies from 3f2a91c · 2 days ago";
    - "History up to 3f2a91c";
    - "Index covers 94% of files".

    The note never replaces or dims the data. A repo with every switch on
    looks exactly as it does today.
  - **Per repo, and the global settings still win.**
    - Switches are stored per repo in main (`analysisStagesStore.js`,
      beside `ownershipRisksStore.js`), read at run start like
      `ownershipRisks`, and passed on START_RUN as `stages`.
    - Every switch defaults to on, so existing repos behave as they do
      today.
    - A stage whose global switch is off in Settings (module summaries,
      semantic search, secret scan) shows "Off in Settings" with a link.
      Its row switch is disabled, and the global setting keeps its current
      behaviour.
    - The head-change monitor's automatic re-analysis uses the repo's
      switches too.
  - **Help.** Update the Indexing help entry (epic 21) for the new name and
    the switches.
- **Out of Scope:**
  - Running a single stage on demand. Turning a switch on applies at the
    next Re-run.
  - Deleting a stage's results.
  - Changing what the global Settings switches do.
  - Pause and cancel. The header's Pause button stays as it is today.
  - Splitting `deps_secrets` into two stages. Its two parts sit behind
    flags inside the stage, like the existing `secretScan` flag.
  - Switches for Extract files, Transform or Load reporting.
  - Scheduled runs and a list of runs across commits.

## 4. Functional Requirements
1. FR-188: The sidebar and command palette have an Analysis Pipeline
   entry that opens the pipeline screen at any time. At rest, the screen
   shows the open commit's last run, with each stage's status, rows
   written, reason and duration. A re-run never redirects the user to
   Overview; only a repo's first analysis does.
2. FR-189: Per repo, the user can switch off the stages that run
   independently: Extract history, Extract blame (only while Extract
   history is on), Dependencies, Secret scan, AI enrichment and Embed code.
   A switched-off stage is skipped without removing any data. Its
   commit-keyed results are carried forward to new commits, and screens
   note when results are older than the open commit.

## 5. Non-Functional Requirements
1. NFR-063: On a repo of about 3,000 files, a re-run with AI enrichment and
   Embed code switched off takes no longer than the same run without those
   stages, plus 5%. Carrying commit-keyed results forward adds under 2
   seconds. A test confirms that a run with each switch off leaves that
   stage's existing rows unchanged.

   Measured (PIPE-004, 2026-11-22): carry-forward on a real repo,
   LibreChat (4,869 files at commit A `5840e2f2a`, 4,915 at commit B
   `000349681`, 256 files changed). A ran with every stage on (online
   lookups off, so no advisories). B ran with Dependencies, Secret scan
   and AI enrichment off. `result.carryForward` for B:
   `durationMs` 19.3 ms (limit 2,000 ms). Copied: metric_dependency 2,751,
   metric_dependency_advisory 0, metric_secret_finding 92,
   ai_module_summary 57. All three switches were recorded as `carried`
   from `5840e2f2a`. Machine: AMD Ryzen 7 H 255 (16 logical cores),
   Node 24.22.3.

## 6. UI/UX Notes
- **Stage switches.** The switch sits at the right end of each stage row,
  left of the count. It uses the toggle style from Settings. Locked rows
  show `mdi-lock-outline` with the reason as a tooltip ("Every other stage
  depends on this").
- When a stage is off, its row shows "Off for this repo" in the unit label
  slot (where "not built yet" shows today), plus the origin when known:
  "· results from 3f2a91c".
- "Applies from the next run" is a muted line under the header, with the
  Re-run button beside it.
- "Off in Settings" is a link in `var(--om-teal)` that opens Settings at
  that option.
- Origin notes on screens are a single muted line under the screen header,
  with `mdi-history` at .72rem.
- The sidebar spinner badge is `mdi-loading mdi-spin` at .6rem in
  `var(--om-teal)`, to the right of the label, and over the icon when
  collapsed.

## 7. Data Model Impact
- `pipeline_run.stage_switches TEXT NOT NULL DEFAULT '{}'`: a JSON object
  keyed by switch id (`extract_history`, `extract_blame`, `dependencies`,
  `secret_scan`, `ai_enrichment`, `embed_code`). Each value is
  `{state, fromCommit}`.
  - `state` is `ran`, `off`, `carried` (copied from `fromCommit`) or
    `off_global`.
  - Old runs have `{}`, which means all ran.
  - The origin notes read this.
  - Update `Schema.ddl` in the same ticket, with a comment listing the ids
    and states, and add the migration.
- `pipeline_stage.error` also holds the skip reason "Off for this repo".
  Update the column comment.
- No new data tables. Carrying forward copies rows within the same table
  (`metric_dependency`, `metric_dependency_advisory`,
  `metric_secret_finding`, `ai_module_summary`) from one `commit_sha` to
  another, so the layer rules hold. The copies belong to the new commit,
  so snapshot retention can prune the source commit.
- Per-repo switches live in main's settings store (user data JSON), not in
  `insight.db`.

## 8. Integration Impact
- **Sidebar and palette:**
  - `src/renderer/lib/constants.js` (`NAV`, new group `p`);
  - `AppSidebar.vue` (the group and the spinner badge);
  - `src/renderer/lib/palette.js`.
- **`src/renderer/views/IndexingView.vue`:** the rest state, durations,
  the switches, the Re-run button, "Applies from the next run" and the
  title.
- **`src/renderer/stores/repoStore.js`:** the first-analysis-only redirect,
  and the last run at rest (`getRunStatus` returns durations and
  `stage_switches`).
- **New shared registry** `src/shared/pipeline/stageSwitches.js`. It lists
  the switch ids, the stage each controls, the "needs" relation (blame
  needs history), the commit-keyed tables to carry forward and the global
  setting key. Main and the worker both use it.
- **Main:**
  - `src/main/settings/analysisStagesStore.js` plus IPC (get / set per
    repo);
  - `main.js` adds `stages` to every START_RUN;
  - the head-change monitor passes it through.
- **`src/worker/stageRunner.js`:**
  - skip switched-off stages with "Off for this repo", without running
    their deletes;
  - the carry-forward step before Load reporting;
  - write `pipeline_run.stage_switches`.
- **`src/worker/stages/depsSecrets.js`:** separate flags for the
  dependency and secret parts. When a part is off, it is skipped, not
  cleared.
- **Origin notes:** a small shared component on Dependencies, Hotspots,
  Commit History, the ownership panels, module summaries and Ask.
  Embedding coverage is counted from `raw_code_chunk` against the commit's
  blobs.
- **Schema:** `docs/Data Model/Schema.ddl` and `tests/unit/schema.test.js`.
- **Help:** the Indexing screen's help content.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] Analysis Pipeline appears in the sidebar (expanded and collapsed)
      and the palette. ⌘1–⌘9 are unchanged.
- [ ] Opening it on an analysed repo shows the last run's stages with
      durations, without starting a run.
- [ ] Finishing a re-run leaves the user on the screen they were on. A
      repo's first analysis still lands on Overview.
- [ ] Switches appear only on Extract history, Extract blame, Dependencies,
      Secret scan, AI enrichment and Embed code. The other stages show the
      lock and its reason.
- [ ] Switching Extract history off turns Extract blame off and locks it.
- [ ] With Embed code off, a re-run skips it with "Off for this repo",
      deletes no `raw_code_chunk` row, and Ask still answers.
- [ ] With Dependencies off, a run at a new commit carries the previous
      commit's dependency rows forward. The Dependencies screen shows the
      same packages with the origin note.
- [ ] A test runs with each switch off and confirms that the stage's
      existing rows are unchanged.
- [ ] A stage that is off in Settings shows "Off in Settings", and its
      switch is disabled.
- [ ] Existing repos with no stored switches behave exactly as before, with
      no origin notes.
- [ ] `npx vitest run` passes, including `schema.test.js`.

## 10. Risks & Unknowns
- **Stale carried results.**
  - Carried secret findings and module summaries can point at code that has
    changed since. The origin note is the mitigation.
  - A carried secret finding in a file that no longer exists at the new
    commit is dropped, not carried. The same goes for a dependency whose
    lockfile is gone, and a summary whose module is gone.
- **Copy size.** Carrying forward duplicates three small tables per commit
  while a switch is off. Measure on a real repo in the worker ticket. If
  it's large, consider having queries read the newest commit that has the
  data instead.
- **Audit depth.** The independence table comes from the stages' SQL reads
  (2026-11-22). The first ticket re-checks it against the code, including
  `src/worker/report/providers.js`, and adds a test per switch before
  any switch is exposed.
- **Naming.** The screen id stays `indexing` while the label changes. Tests
  and help content matching "Analysing …" need updating.

## 11. Dependencies
- epic_01_OPEN_AND_INVENTORY: pipeline runner, stage table, Indexing
  screen.
- epic_14_FAST_REANALYSIS_AND_TRENDS: incremental re-analysis (FR-087,
  FR-090), snapshot retention (FR-088).
- epic_03_HOTSPOTS FR-023: the existing missing-history handling.
- epic_16_SEMANTIC_RETRIEVAL: blob-keyed embeddings (SEMRET-003/004).
- epic_23_NAVIGATION_HISTORY: the screen in Back / Forward.
- epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR: help content.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md §3 (pipeline stages)
- epic: epic_32_ANALYSIS_PIPELINE_SCREEN.md

## 13. Implementation Notes
Suggested split:
1. **Switch registry and audit** (shared only).
   - Write `src/shared/pipeline/stageSwitches.js`.
   - Re-check the independence table against the code.
   - Add tests for every listed stage and table against `Schema.ddl`.
2. **Screen basics** (renderer). The sidebar and palette entry, the rest
   state with durations, the Re-run button and the first-analysis-only
   redirect. `getRunStatus` returns durations.
3. **Per-repo switch store** (main). The store and IPC, `stages` on
   START_RUN, and the head-change monitor passing it through.
4. **Worker.**
   - Skip switched-off stages without deletes.
   - Separate dependency and secret flags in `deps_secrets`.
   - Carry commit-keyed results forward.
   - Add `pipeline_run.stage_switches` to `Schema.ddl`, with its
     migration.
   - A test per switch confirming no rows change.
5. **Switches on the stage rows** (renderer; depends on 2 and 3). Locks,
   "Needs Extract history", "Off in Settings" and "Applies from the next
   run".
6. **Origin notes on screens** (renderer; depends on 4). Includes the
   embedding coverage query.
7. **Help update and closeout.** Measure a re-run with AI enrichment and
   Embed code off on a real ~3,000-file repo, record the times and
   regenerate the code map.
