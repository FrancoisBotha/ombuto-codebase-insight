# Epic 23: Navigation History (Back & Forward)

Status: DONE
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-21
Depends On: epic_01_OPEN_AND_INVENTORY

---

## 1. Purpose
Many screens link to each other:
- a hotspot opens the file;
- a risk opens Hotspots or Architecture;
- a diagram node opens the file;
- a package opens Dependencies;
- a commit opens Commit History.

After following a link there is no way back to where you were: you have
to find the screen in the sidebar and re-select the row, tab and filter
you had. This epic adds browser-style Back and Forward.

**Working increment:** On Hotspots with a file selected, the user clicks
through to the file view, then to Architecture. Back twice returns to
Hotspots with the same file, metric and tab selected. Forward goes to the
file view again.

## 2. User Story
As a user following links between screens,
I want Back and Forward like a browser,
So that I can explore without losing my place.

## 3. Scope
- **In Scope:**
  - **History in the insight store.** Every navigation through `go()`
    (the store function behind the sidebar, links, the command palette
    and shortcuts) records an entry. An entry is the screen plus its
    *location state*: the keys that describe what is selected on that
    screen. Examples:
    - Hotspots: `sel`, `metric`, `explain`.
    - Files: `fsel`, `ftab`, `fhl`.
    - Architecture: `arch`, `node`, `c4sel`.
    - Diagrams: `diagram`, `dtab`, `dgOpen`.
    - Dependencies: `depTab`, `depQ`, `depFilter`, `sortKey`, `sortDir`.
    - Commit History: `gsel`, `gfocus`.
    - Complexity: `cxSel`, `cxF`.
    - Code Quality: `qtab`.

    The list is explicit and lives next to the store, with one entry per
    screen.
  - **What Back restores.** Before navigating, the location state of the
    screen being left is saved into its entry. Back therefore returns to
    the row, tab and filter the user had when they left, not only to the
    screen.
  - **Browser rules.**
    - Back and Forward move through the list.
    - A new navigation after going back drops the forward entries.
    - Navigating to the exact location you're already on adds no entry.
    - The list holds at most 50 entries; the oldest drop off.
    - Going Back or Forward never re-triggers one-shot actions. A
      prefilled Ask question is not resubmitted, and a toast doesn't
      show again. These keys are excluded from entries (`askPrefill`,
      `toast`, `pal`, `exportOpen`, …).
  - **Per repo.** History is cleared when a repo is opened or closed, or
    when the app goes to Welcome, so Back never crosses into another
    repo. It lasts for the session only and isn't persisted.
  - **Controls.**
    - Back and Forward arrow buttons at the left of the title bar, after
      the app name. They're disabled when there's nowhere to go, and the
      tooltip names the destination ("Back to Hotspots").
    - Shortcuts: Alt+Left / Alt+Right, plus Cmd+[ / Cmd+] on macOS.
    - Mouse back/forward buttons (buttons 4/5). On Windows these also
      arrive through the BrowserWindow `app-command` events
      `browser-backward` / `browser-forward`.
    - Command palette entries "Go back" and "Go forward".
  - **Panels.** Open modal panels close first: Repository Settings, the
    command palette and the export menu. Pressing Back while one is open
    closes it instead of navigating, as Esc does.
- **Out of Scope:**
  - Restoring scroll positions inside screens.
  - A history list or dropdown (long-press on Back).
  - History that survives a restart.
  - Recording in-screen selection changes as separate history entries.
    Only `go()` navigations are entries; the selection is saved on the
    entry being left.

## 4. Functional Requirements
1. FR-156: The title bar has Back and Forward buttons, also reachable with
   Alt+Left / Alt+Right (Cmd+[ / Cmd+] on macOS), the mouse back/forward
   buttons and the command palette. Back returns to the previous screen
   with the selection, tab and filters it had when the user left it.
   Forward reverses Back. The buttons are disabled when there is nowhere
   to go, and their tooltip names the destination.
2. FR-157: Navigation history covers the open repo only and the current
   session. It is cleared when a repo is opened or closed, holds at most 50
   entries, drops forward entries on a new navigation, and never replays
   one-shot actions such as a prefilled Ask question.

## 5. Non-Functional Requirements
- No new NFRs. Back and Forward are in-memory state changes and must feel
  instant, like any other navigation.

## 6. UI/UX Notes
- Buttons: `mdi-arrow-left` and `mdi-arrow-right`, at the size of the
  other title-bar icons, placed after the app name and before the repo
  name. Disabled ones are at 35% opacity.
- Tooltip: "Back to Hotspots (Alt+←)" and "Forward to Files (Alt+→)",
  using the screen titles from the sidebar.

## 7. Data Model Impact
- None. Renderer state only.

## 8. Integration Impact
- `src/renderer/stores/insightStore.js`: history stack, `back()`,
  `forward()`, `canBack`, `canForward`, and location keys per screen.
- `src/main/main.js`: forward the `app-command` events
  `browser-backward` / `browser-forward` to the renderer through the
  preload bridge.
- `TitleBar.vue`, `App.vue` (shortcuts, mouse buttons), the command
  palette.

## 9. Acceptance Criteria
- [x] The application builds and runs. Hotspots (file selected) → file
      view → Architecture, then Back, Back, returns to Hotspots with the
      same file and metric. Forward goes to the file view again.
- [x] Alt+Left / Alt+Right, the mouse side buttons and the palette entries
      work, and the buttons disable correctly.
- [x] Opening another repo clears history. Back after an Ask link doesn't
      resubmit the question.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- Location keys go stale as screens add state. A test asserts that every
  screen id has a location-key entry, and new screens must add theirs.
- Some views read state only when mounted. Restoring an entry must
  remount the view with the restored state; `App.vue` already re-keys
  the view (`viewKey`). Check this on each screen.

## 11. Dependencies
- epic_01_OPEN_AND_INVENTORY: app shell, insight store, title bar.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_23_NAVIGATION_HISTORY.md

## 13. Implementation Notes
Tickets: NAV-001 (store history and rules), NAV-002 (controls, shortcuts,
mouse buttons and the closeout check).
