# Epic 37: Databases Tab in Settings

Status: NEW
Owner: human
Created: 2026-11-23
Last Updated: 2026-11-23
Depends On: epic_01_OPEN_AND_INVENTORY, epic_33_REPOSITORY_SETTINGS_SCREEN

---

## 1. Purpose
Each analysed repository gets its own SQLite database:
`<userData>/repos/<repoId>/insight.db`, plus `-wal` and `-shm` files. They
grow quietly. On one machine today (2026-11-23):

| Repository | Size |
|---|---|
| LibreChat | 1.3 GB |
| herdr | 325 MB |
| ombuto-codebase-insight | 84 MB |
| jefffinance | 66 MB and 28 MB (two folders, two repo ids) |
| star-job-search | 16 MB |

The embedding models add 2.2 GB in `<userData>/models`.

The user has no way to see any of this in the app. The only way to delete a
database is Welcome's "Remove from recents" ✕, which deletes the data
folder and the repo's preferences, but doesn't say so. It also leaves the
repo's other per-repo settings behind: ignored paths, ownership risks,
entry points, stage switches and the expected-services allowlist. A
database folder whose repo is no longer in the recent list (an orphan)
can't be reached at all.

This epic adds a **Databases** tab to Settings, beside General and Prompts.
It lists every local repo database with its size and state, and lets the
user delete one.

**Working increment:** In Settings → Databases the user sees:
- a total ("6 databases · 1.8 GB · embedding models 2.2 GB");
- one row per database.

LibreChat's row shows 1.3 GB, 3 snapshots, last analysed 4 days ago, and
"Rebuilds on next run (extractor updated)". They choose **Forget
repository**, confirm, and the row disappears. LibreChat is gone from the
recent list, and the total drops by 1.3 GB.

A row for `cecc51c7…` reads "Not in recent list · C:\dev\build\jefffinance
(old path)". They choose **Delete data** and it goes.

## 2. User Story
As a user who has analysed many repositories,
I want to see the local databases Insight keeps, how big they are and
whether they're still in use, and delete the ones I no longer need,
So that I control disk use and stop tracking repos I've moved on from.

## 3. Scope
- **In Scope:**
  - **Settings tab.**
    - Settings gets a third tab, **Databases**: General | Prompts |
      Databases. It uses the same tab bar and `stab` state (`'databases'`)
      and is a navigation-history location (epic 23).
  - **Inventory** (main, read-only).
    - New IPC `databases:list` scans `<userData>/repos/*`. Only folder
      names that are valid repo ids (32 hex characters) count.
    - For each folder it returns:
      - `repoId`;
      - the display name and path from recents, or else `repo_root` from
        the database's `schema_meta`;
      - `tracked` (in recents) and `folderExists` (the repo path still
        exists on disk);
      - `isOpen`, and `isRunning` (a worker run in flight);
      - the total size of every file in the folder, the database and WAL
        included;
      - snapshot and run counts, and the last completed run's finish time;
      - the schema version and extractor version, as a **state**:
        - `current`;
        - `migrates on open` (an older schema with a migration path);
        - `rebuilds on next run` (the extractor version differs, or the
          schema can't be migrated);
        - `unreadable` (the file can't be opened; size only).
    - Statistics come from a direct read-only SQLite open that reads
      `schema_meta` and a few `COUNT`s. It does **not** go through
      `openInsightDb({ readonly: true })`, which throws on a schema
      mismatch. It never migrates, writes or creates anything.
    - Totals: the sum of all databases, and the size of the `models`
      folder, shown with a link to the embedding model setting. Model
      management stays where it is.
    - The list loads when the tab opens, with a Refresh button. Each row
      fills in as its statistics arrive, so a 1.3 GB file never blocks the
      list.
  - **Row actions.**
    - **Open folder:** `shell.showItemInFolder` on the database file.
    - **Delete data:** deletes the repo's data folder only.
      - The repo stays in the recent list with all its settings, and the
        next open re-analyses it from scratch.
      - This is the default action for a tracked repo the user may come
        back to.
    - **Forget repository:** deletes the data folder, removes the repo
      from recents, and deletes **every** per-repo setting for that repo
      id:
      - exclusions;
      - ownership risks;
      - entry points;
      - analysis stages;
      - repo preferences, including the title bar colour;
      - the egress allowlist (epic 35);
      - any other per-repo store.

      Orphan rows offer only this action, as "Delete".
    - **Confirmation dialog.**
      - It names the repo, its path and the size to be freed.
      - It states what happens: "The repository folder itself is not
        touched. Re-opening it analyses it from scratch."
      - Forget lists the settings that go.
      - The confirm button is red (destructive style).
      - No typing-to-confirm, because the data can always be rebuilt.
    - **Guards.**
      - Both actions are disabled while that repo is being analysed,
        with the tooltip "Wait for the analysis to finish".
      - If the repo is open, the dialog says so. Confirming closes it
        (the app goes to Welcome, as Welcome's remove does today), then
        deletes.
  - **One implementation for every delete.**
    - Welcome's "Remove from recents" ✕ becomes **Forget repository**,
      with the same dialog and the same main-side function.
    - So removing from recents now also clears all per-repo settings,
      fixing today's leftovers, and the user is told the data goes.
  - **Main.**
    - New `src/main/repo/repoForget.js` with `deleteRepoData(repoId)` and
      `forgetRepo(repoId)`.
    - Both reuse `RECENTS_REMOVE`'s handle-closing: the session database,
      the opener's current repo, and the worker check.
    - Deletion retries briefly on Windows `EBUSY` / `EPERM`, then reports
      an error. Every per-repo store gets a `remove(repoId)` method if it
      lacks one.
  - **Safety.**
    - Deletion only ever targets
      `path.join(userData, 'repos', <validated 32-hex id>)`.
    - The resolved path must sit inside `<userData>/repos`. Anything else
      is refused, and this is tested.
    - The analysed repository's own folder is never touched.
  - **Help.** Update the Settings help for the Databases tab. Common
    question: "What happens when I delete a repository's data?"
- **Out of Scope:**
  - Compacting (`VACUUM`), pruning old snapshots, and moving the data
    folder. The worker is the only writer (NFR-003), so these need their
    own ticket. Compacting is the natural follow-up to this view.
  - Managing embedding models here. The size is shown and links to the
    existing setting.
  - Ombuto Code's own `.ombutocode/data` databases.
  - Re-adding an orphan to recents.

## 4. Functional Requirements
1. FR-204: Settings has a Databases tab listing every local repository
   database. Each row shows:
   - the repo name and path;
   - whether it's in the recent list, and whether the repo folder still
     exists;
   - its size, snapshot and run counts, and last analysed time;
   - whether it's current, will migrate, will rebuild, or is unreadable;
   - whether it's open or being analysed.

   The tab also shows the total database size and the embedding models'
   size.
2. FR-205: From the Databases tab, the user can:
   - open a database's folder;
   - **Delete data**: remove the database, keeping the repo in recents
     with its settings;
   - **Forget repository**: remove the database, the recents entry and
     every per-repo setting.

   Both are confirmed, are disabled while that repo is analysed, and close
   the repo first if it's open. Welcome's remove-from-recents uses Forget
   repository.

## 5. Non-Functional Requirements
1. NFR-071: Deleting is confined and the list never changes anything.
   - Deletion can only remove a folder `<userData>/repos/<32-hex id>`.
     Tests cover rejected ids, path traversal and symlinked folders.
   - Listing never opens a database for writing, migrates it, or creates
     anything.
   - With 10 databases, including one over 1 GB, the list appears within
     1 second, and every row's statistics within 3 seconds.

## 6. UI/UX Notes
- **Layout.**
  - The tab uses the Settings card style: a header card with the totals
    and a Refresh button, then a table card.
  - Columns:
    - Repository (name; path in muted mono underneath);
    - Size (right-aligned);
    - Snapshots;
    - Last analysed (relative);
    - State;
    - actions (a `mdi-dots-vertical` menu, or two text buttons).
- **Badges.**
  - The open repo shows "Open".
  - A running analysis shows "Analysing" with a spinner.
  - Orphans show "Not in recent list" in yellow.
  - A missing repo folder shows "Folder missing" in muted red.
- **State text.**
  - "Current" is muted.
  - "Migrates on open" and "Rebuilds on next run" use the info tone,
    with a tooltip explaining why ("extractor updated from 16 to 20").
  - "Unreadable" uses the danger tone.
- **Sorting.** Largest first by default; clicking a header sorts.
- **Confirmation.** It uses the existing dialog component. The confirm
  button is labelled with the action and size ("Forget LibreChat · free
  1.3 GB").

## 7. Data Model Impact
- None in `insight.db` or `Schema.ddl`.
- Per-repo JSON stores each gain `remove(repoId)` where missing.

## 8. Integration Impact
- **Main:**
  - new `src/main/repo/databaseInventory.js` (scan, sizes and read-only
    statistics) and `src/main/repo/repoForget.js`;
  - IPC `databases:list`, `databases:delete-data` and `databases:forget`
    (`src/shared/ipcChannels.js`, preload);
  - `main.js`: `RECENTS_REMOVE` delegates to `forgetRepo`;
  - every per-repo store gets `remove`.
- **Renderer:**
  - `SettingsView.vue` (the third tab);
  - a new `components/settings/DatabasesTab.vue` and
    `lib/databasesModel.js` (formatting, state labels, sorting);
  - the `WelcomeView.vue` remove dialog;
  - `repoStore.remove` for a forgotten open repo (it already resets
    state);
  - navigation history for `stab: 'databases'`.
- **Help:** the Settings help file.
- **Tests:**
  - the inventory on fixture folders (current, older schema, other
    extractor version, unreadable, orphan, missing repo folder);
  - path safety;
  - delete versus forget, including every per-repo store cleared;
  - the open and running guards;
  - renderer tests for the tab and the dialog.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] Settings shows General | Prompts | Databases. Databases lists every
      folder under `repos/`, with name, path, size, snapshots, last
      analysed and state, and shows the database and model totals.
- [ ] Orphan folders and repos whose folder is gone are marked.
- [ ] Listing a database with an older schema does not migrate it. Its
      file and `schema_meta` are unchanged afterwards.
- [ ] Delete data removes the folder, and the repo stays in recents with
      its settings. Re-opening it analyses from scratch.
- [ ] Forget repository removes the folder, the recents entry and every
      per-repo setting for that id.
- [ ] Welcome's ✕ uses Forget repository and its dialog.
- [ ] Both actions are disabled while the repo is analysed. On the open
      repo, confirming closes it and lands on Welcome.
- [ ] Path-safety tests pass (NFR-071).
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Windows file locks.** A WAL file held by any process blocks deletion.
  Close every handle first, which `RECENTS_REMOVE` already does. Retry
  briefly, and report a clear error rather than leaving half a folder.
- **Counting on huge files.** `COUNT(*)` on large tables can be slow, so
  count only small tables (`raw_snapshot`, `pipeline_run`) and read sizes
  from the file system.
- **Two ids for one repo.** The two jefffinance folders show that a
  path change (or a case change) gives a new id. Showing `repo_root` from
  the database makes the old one recognisable.
- **Behaviour change on Welcome.** ✕ now also clears settings. That is
  the point, but the dialog must say so.

## 11. Dependencies
- epic_01_OPEN_AND_INVENTORY: the recents list, repo ids and `insightDb`.
- epic_33_REPOSITORY_SETTINGS_SCREEN: the per-repo preferences store.
- epic_25_PROMPTS_IN_SETTINGS: the Settings tab bar.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_37_DATABASES_SETTINGS_TAB.md

## 13. Implementation Notes
Suggested split:
1. **Inventory** (main).
   - `databaseInventory.js`, the `databases:list` IPC and the read-only
     statistics.
   - Fixture tests and the no-write check.
2. **Delete and forget** (main).
   - `repoForget.js`, with `remove` on every per-repo store and path
     safety.
   - `RECENTS_REMOVE` delegating to it.
   - The `databases:delete-data` and `databases:forget` IPCs.
3. **Databases tab** (renderer). The table, badges, states, sorting,
   totals and refresh.
4. **Confirmation dialog** (renderer).
   - Shared by the tab and Welcome's ✕.
   - The open-repo and running guards.
5. **Help and closeout.**
