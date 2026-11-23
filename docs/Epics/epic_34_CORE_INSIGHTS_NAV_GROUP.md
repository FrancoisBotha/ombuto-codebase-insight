# Epic 34: Core Insights Sidebar Group

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-22
Depends On: epic_32_ANALYSIS_PIPELINE_SCREEN

---

## 1. Purpose
The screens users reach for first are spread across three sidebar groups:
- Overview and Size & Inventory sit in **Analyse**.
- Hotspots sits in **History**.
- Code Map sits in **Understand**.

A new user has to scan the whole sidebar to find the four views that give
the quickest picture of a repository.

This epic adds a **Core Insights** group at the top of the sidebar, above
Analyse, holding Overview, Size & Inventory, Hotspots and Code Map. The
other groups keep their remaining items in their current order.

**Working increment:** With a repo open, the sidebar reads, top to bottom:

| Group | Items |
|---|---|
| **Core Insights** | Overview, Size & Inventory, Hotspots, Code Map |
| **Analyse** | Architecture, Complexity, Code Quality, Dependencies |
| **History** | Commit History |
| **Understand** | Ask the Codebase, Diagrams, Files |
| **Share** | Share Report |
| **Pipeline** | Analysis Pipeline |

⌘1–⌘4 open the four Core Insights screens.

## 2. User Story
As a user opening a repository,
I want the four most useful overview screens grouped at the top of the
sidebar,
So that I can get the big picture without hunting through every group.

## 3. Scope
- **In Scope:**
  - **New group `c`, labelled "Core Insights".** It is the first entry in
    `AppSidebar.vue`'s `groups`, above Analyse, and takes Analyse's
    top padding (`6px 16px 4px`). Analyse moves to `12px 16px 4px` like the
    groups below it.
  - **`NAV` order** in `src/renderer/lib/constants.js`:
    1. overview (c), inventory (c), hotspots (c), codemap (c);
    2. architecture, complexity, quality, deps (a);
    3. history (h);
    4. ask, diagrams, file (u);
    5. report (s);
    6. indexing (p).

    Only the `g` values and the array order change. Screen ids, labels and
    routes stay the same.
  - **Shortcuts follow the sidebar.** ⌘1–⌘9 are derived from `NAV` order,
    so they now map to:
    - ⌘1 Overview, ⌘2 Size & Inventory, ⌘3 Hotspots, ⌘4 Code Map;
    - ⌘5 Architecture, ⌘6 Complexity, ⌘7 Code Quality, ⌘8 Dependencies;
    - ⌘9 Commit History.

    Ask keeps ⌘J. Diagrams, Files and Share Report have no number
    shortcut (Diagrams and Files lose theirs). The hints shown in the
    sidebar tooltips and the palette update automatically.
  - **Code Map icon.** Code Map and Architecture both use `graph-outline`
    and would now sit next to each other at a group boundary. Give Code
    Map `mdi-map-outline` in `NAV`, and on the Code Map screen header if
    it reuses the nav icon.
  - **Collapsed rail.** It follows the same order. The rail's group
    separators (if any) include the new group.
  - **Command palette.** Its Go-to list follows the new `NAV` order.
  - **Tests.** Update the tests that pin positions or groups:
    - `tests/unit/renderer/codemapNav.test.js` (Code Map's neighbour and
      group);
    - `tests/unit/renderer/analysisPipeline.test.js` (the second-to-last
      item is still `report`; check);
    - any sidebar snapshot.

    Add a test that pins the group order, the group of each item and
    ⌘1–⌘4.
  - **Help.** Where help or Settings → Keyboard shortcuts names sidebar
    groups or numbered shortcuts, update the text. Settings lists "Go to
    section ⌘1 – ⌘9", which stays true.
- **Out of Scope:**
  - Renaming or merging other groups. History keeps a single item (Commit
    History). Merging it into Analyse can be a later decision.
  - Letting users customise the sidebar order or pin items.
  - Changing which screen a repo opens on (still Overview).

## 4. Functional Requirements
1. FR-193: The sidebar has a Core Insights group at the top, above Analyse,
   containing Overview, Size & Inventory, Hotspots and Code Map, in that
   order. The other groups keep their remaining items. The number
   shortcuts follow the sidebar order, so ⌘1–⌘4 open the Core Insights
   screens.

## 5. Non-Functional Requirements
- None beyond existing ones. This is a navigation reorder with no
  performance or data impact.

## 6. UI/UX Notes
- The group label "Core Insights" uses the existing group-label style
  (uppercase, muted, `.6rem`), like ANALYSE.
- Active-state and hover styles are unchanged.
- The Repository block (with the Repository Settings item from epic 33)
  stays above all groups. Core Insights is the first group under it.

## 7. Data Model Impact
- None.

## 8. Integration Impact
- `src/renderer/lib/constants.js`: `NAV` order, `g` values, Code Map icon.
- `src/renderer/components/shell/AppSidebar.vue`: the `groups` list and
  padding.
- `src/renderer/lib/palette.js`: only if it hard-codes order or groups.
- The tests listed in §3, and help text that names shortcuts.
- Navigation history (epic 23), screen ids and stored locations are
  unaffected.

## 9. Acceptance Criteria
- [ ] The application builds and runs.
- [ ] The sidebar (expanded and collapsed) shows Core Insights first,
      with Overview, Size & Inventory, Hotspots and Code Map. Analyse,
      History and Understand no longer list them.
- [ ] ⌘1–⌘4 open Overview, Size & Inventory, Hotspots and Code Map. ⌘5–⌘9
      open Architecture, Complexity, Code Quality, Dependencies and Commit
      History. The tooltips show the matching hints.
- [ ] Code Map and Architecture have different icons.
- [ ] The palette lists the screens in the new order.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Shortcut muscle memory.** Users who used ⌘7 for Hotspots or ⌘3 for
  Architecture will land elsewhere. Accepted: the shortcuts stay
  consistent with what the sidebar shows. Mention it in the ticket's
  closeout notes.
- **Epics in flight.** Epic 33 (Repository Settings item) also edits
  `AppSidebar.vue`. The two changes touch different blocks, but whichever
  merges second must rebase.

## 11. Dependencies
- epic_32_ANALYSIS_PIPELINE_SCREEN: the Pipeline group and the `indexing`
  nav item.
- epic_26_CODE_MAP: the Code Map nav item.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- epic: epic_34_CORE_INSIGHTS_NAV_GROUP.md

## 13. Implementation Notes
A single ticket (renderer only): reorder `NAV`, add the group, change the
Code Map icon, update the tests and help text, and regenerate the code map.
