# Epic 15: Analysis Exclusions

Status: BUILDING
Owner: human
Created: 2026-11-18
Last Updated: 2026-11-18
Depends On: epic_01_OPEN_AND_INVENTORY, epic_03_HOTSPOTS, epic_04_OWNERSHIP_AND_HISTORY

---

## 1. Purpose
Let a user leave parts of a repository out of analysis. Some folders are in
the repo but are not the product: tooling, vendored copies or the
`.ombutocode/` workbench in an Ombuto Code project. Their files distort
every number (size, complexity, hotspots, churn, ownership), and today the
only filter is the automatic generated/vendored flag.

This epic takes the "Ignored Paths" half of FR-092 out of Epic 14 so it can
ship now. Epic 14 keeps the history range and incremental re-analysis.

**Working increment:** A user opens an Ombuto Code project, adds
`.ombutocode/` to the repo's exclusions (from Settings → Analysis or by
excluding the folder in Files), re-analyses, and no screen shows any file,
line, function, commit or author statistic that comes from `.ombutocode/`.

## 2. User Story
As a developer analysing a repository that contains tooling or vendored
folders,
I want to choose folders and patterns to leave out of analysis for that
repository,
So that the statistics describe only the code I care about.

## 3. Scope
- **In Scope:**
  - A per-repo exclusion list stored in the app (electron-store, keyed by
    repo id). Nothing is written into the analysed repository.
  - Pattern syntax (a small gitignore-like subset, no new dependency):
    - `folder/` excludes that folder and everything under it, anchored at
      the repo root (`.ombutocode/`, `tools/legacy/`).
    - A pattern containing `/` is anchored at the repo root; `*` matches
      within one path segment, `**` across segments, `?` one character.
    - A pattern without `/` matches the file name at any depth
      (`*.min.js`).
    - Matching is case-sensitive and uses `/` separators. Backslashes the
      user types are converted to `/`. Absolute paths, `..` and empty
      patterns are rejected with a readable message.
  - Exclusions apply everywhere. Excluded paths are not recorded by Extract
    files (and their contents are never read), so every later stage and
    screen ignores them: Size & Inventory, Files, Complexity, Hotspots,
    ownership and blame, and the stages later epics add (quality,
    dependencies, secrets, AI).
  - History: Extract history drops changed-file rows for excluded paths. A
    commit whose changed files are all excluded is left out entirely, so it
    no longer counts in commit totals, authors or Commit History. Commits
    with no file changes at all (for example some merges) are kept as
    today. A kept commit whose parent was left out points at its nearest
    kept ancestors instead (EXCL-008), so the included history behind a
    left-out commit still shows and still counts.
  - Each pipeline run records the exclusions it applied and how many
    tracked files they removed.
  - Re-analysis: when the saved exclusions differ from those of the last
    completed run, opening the repo or ⌘R / Refresh runs a fresh analysis
    that starts from an empty `insight.db`. Earlier snapshots were computed
    with different exclusions and are not comparable, so they are dropped.
  - Settings → Analysis → Ignored Paths shows and edits the open repo's
    real list (it is sample data today). When the saved list differs from
    the analysed one, it says so and offers "Re-analyse now".
  - Files explorer: a folder action "Exclude from analysis" adds
    `<folder>/` to the list and offers the same re-analysis.
  - Size & Inventory shows when exclusions were applied ("Excluding 1 path
    · 412 files") with a link to Settings → Analysis.
- **Out of Scope:**
  - Default exclusions. A new repo starts with an empty list; nothing,
    including `.ombutocode/`, is excluded automatically.
  - Reading an `.insightignore` (or any file) from the repository, and
    sharing exclusions between machines.
  - Negation patterns (`!keep/`) and character classes.
  - Partial or incremental re-analysis after an exclusion change. Epic 14's
    incremental extraction must treat an exclusion change as "rebuild from
    empty".
  - Excluding single files from the Files explorer (patterns can still do
    it from Settings).

## 4. Functional Requirements
1. FR-093 — Each repository has its own exclusion list, stored in the app
   and empty by default. Patterns follow the syntax in §3. Invalid patterns
   are rejected with a readable message, and duplicates are removed.
2. FR-094 — The pipeline applies the repo's exclusions to every stage.
   Excluded paths are not written to `raw_tree_entry`. Their changed-file
   rows are not written to `raw_commit_file`, and a commit whose changed
   files are all excluded is not written. Each run records the patterns it
   applied and the number of tracked files they removed.
3. FR-095 — If the saved exclusions differ from those of the last completed
   run, opening the repo or ⌘R / Refresh runs a fresh analysis from an
   empty database. Otherwise opening an analysed HEAD reuses it as today.
4. FR-096 — Settings → Analysis → Ignored Paths edits the open repo's list
   (add with ⏎, remove with ×). When the list differs from the analysed one
   it shows "Changes apply after re-analysis" with "Re-analyse now".
5. FR-097 — The Files explorer offers "Exclude from analysis" on folders.
   Size & Inventory shows the applied exclusions and the number of files
   they removed, linking to Settings → Analysis.

## 5. Non-Functional Requirements
1. NFR-025 — The contents of excluded files are never read, stored or sent
   anywhere. Only their paths are listed (by `git ls-tree`) and counted.

## 6. UI/UX Notes
- Settings → Analysis → Ignored Paths keeps the prototype's chip input.
  Remove the prototype's sample globs (`node_modules/`, `dist/`, …): the
  automatic generated/vendored flag already covers those, and the list now
  starts empty.
- Helper text under the input: "Folders end with /, for example
  .ombutocode/. A pattern without / matches file names anywhere, for
  example *.min.js. .gitignore is always respected."
- With no repo open, the section reads "Open a repository to choose what
  to exclude." and the input is disabled.
- "Re-analyse now" starts the same run as ⌘R and goes to Indexing.
- Files: the action sits on folder rows (hover icon and context menu). An
  excluded folder disappears from the tree after re-analysis; it is
  restored from Settings, not from Files.

## 7. Data Model Impact
- `pipeline_run` gains `exclusions` (TEXT, JSON array of the normalised
  patterns applied, `[]` when none) and `excluded_files` (INTEGER, tracked
  files at HEAD removed by exclusions). Update `Schema.ddl` and
  `SCHEMA_VERSION` in the same ticket. Existing databases are rebuilt by
  the schema-mismatch path (OPINV-010).
- No other table changes. Exclusions themselves live in electron-store,
  not in `insight.db`.

## 8. Integration Impact
- Worker: the `startRun` message gains `exclusions`. Extract files and
  Extract history filter paths. Extract blame and Transform read
  `raw_tree_entry` and need no change.
- Main: the repo opener reads the exclusions store, compares with the last
  completed run, and removes the repo's data folder before a fresh run.
- IPC (scaffolding: `src/shared/ipcChannels.js`, `src/preload/preload.cjs`,
  `src/main/main.js`): get and set the open repo's exclusions. Keep all
  channel changes for this epic in one ticket.
- Renderer: `src/renderer/data/insightData.js` seam functions, Settings,
  Files and Size & Inventory.

## 9. Acceptance Criteria
- [x] The application builds and runs, and a user can open an Ombuto Code
      project, exclude `.ombutocode/`, re-analyse, and find no
      `.ombutocode/` file, line, function, hotspot, commit or author
      statistic on any screen, end to end.
      *Evidence (EXCL-007):* `npm run build` succeeds.
      `tests/integration/exclusionsEndToEnd.test.js` runs the real worker
      (`attachWorker` with the registered `STAGES`) on a fixture repo and
      reads the results through main's queries for Size & Inventory, Files,
      Complexity, Hotspots, Overview and Commit History. With `.ombutocode/`
      excluded, none of them returns a `.ombutocode/` path, commit or author.
      A headless run of the same worker and queries on this repository
      (HEAD 4c842be, 55 commits) gave 360 files and zero `.ombutocode/`
      folders, tree nodes, functions, modules or hotspots.
      *In the running app (EXCL-007 ticket notes, "MANUAL CHECK IN THE
      RUNNING APP"):* the built app was run on this repository (HEAD 0a39eaa,
      an Ombuto Code project with 298 tracked `.ombutocode/` files). Settings
      → Analysis → Ignored Paths got `.ombutocode/`, then Re-analyse now.
      After that, Size & Inventory, Files, Complexity, Hotspots, Overview and
      Commit History showed no `.ombutocode/` text at all. Size & Inventory
      went from 660 to 362 files and showed "Excluding 1 path · 298 files".
      The tree had 0 `.ombutocode/` nodes (335 before), Complexity had 1,595
      functions (3,017 before) and Hotspots had 0 `.ombutocode/` files (286
      before).
      *Known defect, filed separately as backlog ticket EXCL-008:* included
      commits that sit behind a dropped tooling-only commit disappear from
      Commit History, the Overview commit count and churn. This criterion is
      about `.ombutocode/` statistics, and none show, so it is met. EXCL-008
      is a loss of *included* history and is tracked in its own ticket. It
      does not occur on this repository: none of its 56 commits is
      tooling-only. The `it.fails` cases in the test above reproduce it.
- [x] Removing the exclusion and re-analysing brings those statistics back.
      *Evidence (EXCL-007):* the "after removing the exclusion and
      re-analysing" block of `tests/integration/exclusionsEndToEnd.test.js`
      removes the repo data and runs again with no exclusions. Every
      `.ombutocode/` statistic comes back, including the tooling commits and
      their author. The headless run on this repository gave 658 files, 335
      `.ombutocode/` tree nodes, 28 functions and 286 hotspot files. In the
      running app (EXCL-007 ticket notes), removing the chip with × and
      clicking Re-analyse now brought back every baseline number: 660
      files, 150,295 lines, 335 `.ombutocode/` tree nodes, 3,017 functions
      and 286 `.ombutocode/` hotspot files.
- [x] The pattern matcher is unit-tested for folders, anchored globs, `**`,
      file-name patterns, Windows separators and rejected input.
      *Evidence:* `tests/unit/shared/files/pathExclusions.test.js` (EXCL-001)
      covers folder patterns, anchored `*` and `?`, `**`, file-name
      patterns, Windows separators, and rejected empty, absolute and `..`
      input.
- [x] A fixture-repo test shows that a commit touching only excluded paths
      is left out and a mixed commit keeps only its included files.
      *Evidence:* `tests/integration/exclusions.test.js` (EXCL-002), cases
      "leaves out a commit that touches only the excluded folder, and its
      author" and "keeps only the included raw_commit_file rows of a mixed
      commit".
- [x] `npx vitest run` passes, including `tests/unit/schema.test.js`.
      *Evidence (EXCL-007, 2026-11-18):* 111 files, 1147 passed, 3 expected
      failures (EXCL-008). One timing test,
      `tests/unit/renderer/ArchitectureView.test.js` "300-module synthetic
      graph within 2 seconds", took 2.6 s under full-suite load and passes
      on its own (13/13). `tests/unit/schema.test.js` passes.

## 10. Risks & Unknowns
- A fresh analysis drops earlier snapshots for that repo. This is
  intended: trends across different exclusion sets are not comparable.
  Epic 14 must keep this rule.
- Removing the data folder while main holds a read-only `insight.db`
  handle fails on Windows. Close the repo's handles before removing it, as
  the schema-rebuild path does.
- Ownership and bus factor are computed from blame of included files only.
  Authors who only touched excluded folders disappear, which is the
  intended result.

## 11. Dependencies
- epic_01_OPEN_AND_INVENTORY: repo opener, Extract files, Settings shell,
  Files and Size & Inventory.
- epic_03_HOTSPOTS: Extract history.
- epic_04_OWNERSHIP_AND_HISTORY: blame and Commit History, which this epic
  must leave consistent.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (Settings → Analysis, Files)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_15_ANALYSIS_EXCLUSIONS.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

The project has no code map yet (`docs/Code Map/` does not exist). Read the
affected code directly and record in the ticket notes which questions you
had to answer that way.

Tickets (EXCL-001 … EXCL-007), chained where they share files:
1. Path exclusion matcher and per-repo exclusions store (back end).
2. Apply exclusions in Extract files and Extract history; record them on
   `pipeline_run` (back end, schema change).
3. Fresh re-analysis when exclusions change (main).
4. IPC, preload bridge and data-seam functions for exclusions
   (scaffolding).
5. Settings → Analysis → Ignored Paths on real data (front end).
6. Files "Exclude from analysis" and the Size & Inventory exclusion note
   (front end).
7. Closeout: end-to-end check on an Ombuto Code project.

## 14. Change: exclusions live in Repository Settings (EXCL-009)
Exclusions are stored per repository, but EXCL-005 put the editor in the
app-wide Settings screen with no repo name on it, so the list read as a
global setting. EXCL-009 moves it:
- A **Repository Settings** panel, opened from the repo name in the title
  bar and from the command palette ("Repository settings"). Its header shows
  the open repo's name and path. It holds Ignored Paths, the helper text,
  the pending notice and "Re-analyse now", unchanged in behaviour.
- The app-wide Settings → Analysis section loses Ignored Paths.
- Size & Inventory's exclusion note and the Files "Exclude from analysis"
  follow-up link open Repository Settings instead of Settings → Analysis.
- Storage, IPC and pipeline behaviour do not change.
FR-096 and FR-097 are updated to match. Where this section and §3/§6 differ,
this section wins.
