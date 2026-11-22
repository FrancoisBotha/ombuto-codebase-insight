# Epic 33: Repository Settings Screen

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-22
Depends On: epic_15_ANALYSIS_EXCLUSIONS, epic_32_ANALYSIS_PIPELINE_SCREEN

---

## 1. Purpose
Repository Settings today is a modal panel (`RepoSettingsPanel.vue`,
EXCL-009) with three cards: Ignored paths, Risks (single-owner files) and
Entry points. It opens from the title bar's repo name or the palette, but
it has no entry in the side menu, so many users never find it.

Several app-wide Settings are really about one repository:
- **Title bar colour** (Settings → Appearance) exists to tell windows
  apart, which in practice means telling *repos* apart. It is not even
  saved: `tbColor` is renderer state only, so it is lost on restart.
- **The Analysis card** (Settings → General):
  - Languages detected: the open commit's languages.
  - Git history range.
  - Online dependency lookups.
  - Scan for secrets.
  - Module summaries (LLM).
  - Auto re-analyse on branch switch.
  - Semantic search.
  - Default retrieval mode.

  A large monorepo, a private client repo and a small side project
  each want different answers here. For example: secrets and online
  lookups off for a client repo, module summaries on only where the cost is
  worth it, and full history only where churn matters.

This epic turns Repository Settings into a screen with its own side-menu
item under **Repository**. It moves the title bar colour and the
per-repo Analysis options onto it. Settings keeps what is truly app-wide,
plus the defaults a newly opened repository starts with.

**Working increment:** In the sidebar, under the Repository header, the
user clicks **Repository Settings**. The screen shows Analysis (languages,
history range, lookups, secrets, summaries, auto re-analyse, semantic
search, retrieval mode), Ignored paths, Risks, Entry points and Appearance
(title bar colour). They pick teal for `jefffinance` and turn module summaries
on. They switch to another repo, and the title bar goes back to that repo's
colour. Module summaries stay off there. After restarting the app, teal is
still `jefffinance`'s colour.

## 2. User Story
As a user who works on several repositories,
I want each repository's colour and analysis options kept with that
repository, on a screen I can reach from the side menu,
So that I can tell repos apart at a glance and tune analysis per repo
without changing it for every other one.

## 3. Scope
- **In Scope:**
  - **Side menu item.**
    - Under the sidebar's Repository header (the repo name and switcher),
      add a **Repository Settings** item (`mdi-folder-cog-outline`, the
      palette's existing icon). It uses `om-board-item` styling and the
      active state.
    - In the collapsed rail it sits under the repo icon, with the tooltip
      "Repository settings".
    - It is hidden on Welcome, where no repo is open.
  - **A screen, not a modal.**
    - New screen id `repo-settings` (`RepoSettingsView.vue`), built from
      the panel's cards.
    - The title bar repo name, the palette's "Repository settings" item
      and every existing caller of `store.openRepoSettings()` navigate to
      it.
    - The modal and the `rset` state key are removed, along with its
      handling for Escape, Back and Diagrams.
    - The screen is a normal navigation-history location (epic 23).
    - The header follows the panel: icon, repo name, path, and "These
      settings apply to this repository only."
  - **Cards, in this order** (REPSET-007 moved Appearance from the top to
    the bottom):
    1. **Analysis.** It holds the rows from the Settings Analysis card,
       with the same controls, texts, estimates and warnings:
       - Languages detected (read-only, the open commit);
       - Git history range;
       - Online dependency lookups;
       - Scan for secrets;
       - Module summaries (LLM), including the module count, time and cost
         estimate and the remote-provider warning;
       - Auto re-analyse on branch switch;
       - Semantic search (the switch only);
       - Default retrieval mode.

       Each row keeps its "applies from the next analysis" note where it
       has one today.
    2. **Ignored paths** (unchanged).
    3. **Risks** (unchanged).
    4. **Entry points** (unchanged).
    5. **Appearance: Title bar colour.** It uses the same swatches as
       today (`SETTINGS_SWATCHES`), plus "none" (the default title bar).
       - The colour is saved per repo and applied whenever that repo is
         open: opening, switching and restarting.
       - It also shows as a small dot beside the repo in the sidebar
         switcher menu and on the Welcome recent list, so the colour
         identifies the repo there too.
       - **Theme stays app-wide** in Settings → Appearance.
  - **Stays app-wide in Settings.**
    - Theme.
    - AI providers and the outbound guard.
    - Prompts.
    - **The embedding model** (download and choice). It is one file on
      disk, shared by all repos; Repository Settings' Semantic search row
      links to it when no model is downloaded.
    - Complexity thresholds, unless a ticket finds them per-repo already;
      they are out of scope here.
  - **Defaults for new repositories.**
    - Settings → General's Analysis card becomes **Defaults for new
      repositories**. It has the same switches and selects (no Languages
      row) and the note "Each repository can change these in Repository
      Settings."
    - A repo takes its values from these defaults the first time it is
      opened. After that, changing a default never changes an existing
      repo.
    - This matters for privacy: someone who turned online lookups off
      stays protected on the first analysis of a new repo, which runs
      before they could open its settings.
  - **Migration.**
    - On first start after this change, every repo in the recents list
      gets the current global values as its own values, and those values
      also become the new-repo defaults. So nothing changes for anyone
      until they edit a repo.
    - The old unsaved `tbColor` has nothing to migrate.
  - **Main reads per-repo values.** Everything that reads these settings
    today switches to the per-repo value for the repo concerned:
    - START_RUN's `onlineLookups`, `secretScan`, `moduleSummaries`,
      `historyMonths` and `semanticSearch` (`main.js`);
    - the head-change monitor (auto re-analyse);
    - Ask's default retrieval mode and semantic search gate (`aiIpc.js`);
    - the module summary and explanation gate (`explanationIpc.js`);
    - the report's secret-scan flag (`reportIpc.js`).
  - **Epic 32 follows.**
    - The Analysis Pipeline's "Off in Settings" becomes "Off in Repository
      Settings" and opens this screen at that row. The `sfocus` mechanism
      moves to the new screen.
    - In `src/shared/pipeline/stageSwitches.js`, `globalSetting` now
      resolves against the repo's value, not the app-wide one.
    - The meaning stays the same: the Repository Settings switch turns the
      feature on or off for the repo, and the pipeline stage switch only
      decides whether the stage runs in routine runs.
  - **Help.**
    - New help for the Repository Settings screen.
    - Update the Settings help (the Analysis section becomes the defaults)
      and the Analysis Pipeline help (the link target).
    - Common question: "Why didn't my change apply to my other repo?"
- **Out of Scope:**
  - Per-repo theme, AI provider or prompts.
  - Per-repo embedding models.
  - Syncing settings into the repository itself (for example a committed
    `.insight.json`).
  - Exporting or importing repo settings.
  - Complexity thresholds per repo.

## 4. Functional Requirements
1. FR-190: The sidebar has a Repository Settings item under the Repository
   header, and it opens a Repository Settings screen. The title bar repo
   name and the palette open the same screen. The screen holds the
   repo's title bar colour, its Analysis options (languages detected,
   history range, online dependency lookups, secret scan, module
   summaries, auto re-analyse on branch switch, semantic search, default
   retrieval mode), ignored paths, risks and entry points.
2. FR-191: The title bar colour is saved per repository. It is applied
   whenever that repository is open, including after a restart, and shown
   as a dot beside the repo in the switcher and the Welcome recent list.
3. FR-192: The Analysis options are per repository. Runs, Ask, module
   summaries and reports read the open repository's values. Settings keeps
   "Defaults for new repositories", which a repo copies when it is first
   opened. On upgrade, existing repos keep their current global values.

## 5. Non-Functional Requirements
1. NFR-064: No analysis setting changes for any repository on upgrade.
   - A test runs the migration on a settings file with non-default global
     values and three recent repos.
   - Each repo resolves to exactly the old global values.
   - The first run's START_RUN flags are unchanged from before the
     upgrade.
   - A newly opened repo never makes an online lookup or a remote AI
     request when the matching default is off.

## 6. UI/UX Notes
- **Sidebar item.**
  - It sits directly under the Repository header block, before the
    Analyse group.
  - It is indented like the other board items.
  - It is a little separated from the groups below, with a 1px
    `rgba(255,255,255,.06)` rule under it.
- **Screen layout.**
  - The screen uses the Settings screen's card layout and width, not the
    modal's.
  - Cards have the uppercase section headings from the panel (IGNORED
    PATHS, RISKS, ENTRY POINTS), plus APPEARANCE and ANALYSIS.
- **Colour swatches.**
  - The swatch row is the same component and ring style as Settings
    today.
  - Choosing a swatch tints the title bar at once, with the existing
    `.2s` transition.
- **Switcher dot.** An 8px circle in the repo's colour, left of the name.
  Repos with no colour show none.
- **Defaults card.**
  - In Settings, the "Defaults for new repositories" card has a muted
    line under its title.
  - When a repo is open, it also has a link: "Change these for
    jefffinance in Repository Settings →".

## 7. Data Model Impact
- None in `insight.db`. Repo settings live in main's user-data stores,
  beside `exclusionsStore`, `ownershipRisksStore`, `entryPointsStore` and
  `analysisStagesStore`.
- New `src/main/settings/repoPreferencesStore.js`, keyed by repo id, with:
  - `titleBarColor` (a swatch hex, or null);
  - `historyRange`, `onlineDependencyLookups`, `secretScan`,
    `moduleSummaries`, `autoReanalyseOnBranchSwitch`, `semanticSearch`
    and `defaultRetrievalMode`.

  It uses the same validation as `settingsStore.js`.
- `settingsStore.js` keeps its keys, which now mean "defaults for new
  repositories". A one-time migration marker records that existing repos
  were seeded.
- Removing a repo from recents (`repoStore.remove`) removes its
  preferences, as it does for the other per-repo stores.

## 8. Integration Impact
- **Renderer:**
  - `AppSidebar.vue`: the item, the rail icon and the switcher dot.
  - `WelcomeView.vue`: the recent-list dot.
  - New `src/renderer/views/RepoSettingsView.vue`. Most of the cards
    move out of `RepoSettingsPanel.vue`, which is deleted, and out of
    `SettingsView.vue`. The Analysis rows are best extracted into a
    `components/settings/AnalysisOptions.vue` used by both screens.
  - `App.vue`: `VIEWS`, removing the panel, and Escape handling.
  - `insightStore.js`: `openRepoSettings` navigates instead of setting
    `rset`; `tbColor` becomes derived from the open repo.
  - `navHistory.js` and `navControls.js`: remove `rset`.
  - `palette.js`, `TitleBar.vue`, `DiagramsView.vue`.
- **Main:**
  - `repoPreferencesStore.js` with IPC (get / set per repo, plus get the
    open repo's values);
  - the migration at start-up;
  - `main.js` START_RUN;
  - `headChangeMonitor.js`, `aiIpc.js`, `explanationIpc.js` and
    `reportIpc.js`.
- **Epic 32:** `src/shared/pipeline/stageSwitches.js` and its resolver
  (repo values), and the "Off in Repository Settings" link.
- **Help:** `src/shared/help/screens/` (a new repo-settings file;
  settings and the Analysis Pipeline help updated).
- **Tests:** the existing `RepoSettingsPanel` and `SettingsView` tests move
  or change, plus tests for the store, the migration and START_RUN flags.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] Repository Settings appears under the Repository header (expanded
      and collapsed) when a repo is open, and not on Welcome.
- [ ] The title bar repo name and the palette open the same screen. The
      old modal is gone, and Back / Forward work across it.
- [ ] Choosing a title bar colour tints the title bar. It survives a
      restart and changes when switching repos. A dot shows in the
      switcher and on Welcome.
- [ ] Each Analysis option changed on one repo leaves another repo
      unchanged. The next run's START_RUN carries the open repo's values.
- [ ] Ask uses the repo's default retrieval mode and semantic search
      switch. Module summaries and the report follow the repo's switches.
- [ ] Settings shows "Defaults for new repositories" without Languages. A
      newly opened repo starts with those values.
- [ ] After upgrade, every recent repo has the previous global values
      (NFR-064 test).
- [ ] The Analysis Pipeline shows "Off in Repository Settings", and the
      link opens Repository Settings at that row.
- [ ] Theme, providers, prompts and the embedding model remain in Settings.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **A first run before any settings.** Opening a new repo starts the
  analysis at once, so the defaults must be copied before START_RUN. Add a
  test for that ordering.
- **Many readers of global settings.** Some module may read a moved key
  that this epic doesn't list. The first ticket greps every `settings.get…`
  caller for the moved keys and lists them in the ticket. A caller with no
  repo context, if any, uses the open repo.
- **Head-change monitor with several windows.** It must read the values of
  the repo whose HEAD moved, not the focused window's repo.
- **Semantic search without a model.** The repo switch can be on with no
  model downloaded. Keep today's behaviour (the Embed code skip reason)
  and link to Settings for the download.
- **Epic 32 in flight.** PIPE tickets already resolve switches against the
  global keys. Change the resolver in one place
  (`stageSwitches.js`) rather than at each caller.

## 11. Dependencies
- epic_15_ANALYSIS_EXCLUSIONS: the Repository Settings panel (EXCL-009) and
  per-repo stores.
- epic_32_ANALYSIS_PIPELINE_SCREEN: stage switches and the "Off in
  Settings" link.
- epic_23_NAVIGATION_HISTORY: the screen as a location.
- epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR: help content.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_33_REPOSITORY_SETTINGS_SCREEN.md

## 13. Implementation Notes
Suggested split:
1. **Store and migration** (main only).
   - `repoPreferencesStore.js` with validation and IPC.
   - The start-up migration that seeds recent repos.
   - Copying the defaults when a repo is first opened, before START_RUN.
   - Removing a repo's preferences with the repo.
   - The NFR-064 test.
2. **Main readers** (main). START_RUN flags, the head-change monitor,
   Ask, module summaries and explanations, and the report, all read the
   repo's values. Includes the epic 32 resolver in `stageSwitches.js`.
3. **Repository Settings screen and sidebar item** (renderer). The new
   view with the moved cards, deleting the modal and `rset`, the title bar
   and palette going to the screen, and navigation history.
4. **Per-repo title bar colour** (renderer and IPC). The Appearance card,
   applying the colour on open and switch, and the switcher and Welcome
   dots.
5. **Analysis card on Repository Settings** (renderer).
   - Extract `AnalysisOptions.vue`.
   - Settings' card becomes "Defaults for new repositories".
   - The Languages row moves to the repo screen.
   - The pipeline's "Off in Repository Settings" link and `sfocus`.
6. **Help and closeout.** The help files, then regenerate the code map.
