# HELP-005 running-app check: metric tooltips on seven screens

Manual check for the HELP-005 acceptance criterion "Checked in the running app
on a fixture repo (screenshots in the ticket notes)". Done on 2026-11-21 on
the `ticket/HELP-005` branch.

## Set-up

- **Fixture repo:** a throwaway git repo built for this check: `package.json`,
  `src/shared/**` and `src/main/*.js` + `src/main/repo/**` copied from this
  repo. It has 7 commits by two authors ("Alice Dev", "Bob Dev") dated
  2026-06-01 to 2026-10-01, with repeated co-changes to `src/main/main.js` and
  `src/shared/ipcChannels.js`. 56 files, 3 modules.
- **App:** the real Electron app (`src/main/main.js`). The renderer was built
  with `npx vite build`, which is what `npm start` runs before `electron .`.
  [`drive.mjs`](drive.mjs) starts the app with a throwaway userData folder. It
  answers the native folder dialog with the fixture path and clicks
  **Open Folder…**. The real pipeline worker then analyses the repo. The
  driver clicks each screen in the sidebar, moves the real mouse pointer
  (`webContents.sendInputEvent`) onto MetricTip anchors and captures the window
  (`webContents.capturePage`). [`screens.json`](screens.json) lists the
  screens and anchors.
- **Run:** `npx electron docs/ScratchPad/help-005-app-check/drive.mjs <worktree> <fixture> <outDir> run`
  (the fourth argument `explore` also dumps each screen's text).
  Window 1400×900. Windows 11, Node 24.22.3, Electron 45.3.2.

## Result

On every screen, hovering a metric label, column header or score opened the
glossary tooltip after the hover delay. Each tooltip had the name, short text,
"Computed from …" line and "More in help ›" link.
[`tips-per-screen.json`](tips-per-screen.json) lists every MetricTip found on
each screen, with the glossary name and the anchor text.

| Screen | MetricTips found | Screenshots |
|---|---|---|
| Code Quality | 12: the 6 stat cards (Duplicated lines, Dead code, Type safety, TODO/FIXME/HACK, Test : source files, Untested files), the clone-group table title and the TYPE / LINES / COPIES / TOKENS / SIM headers | `quality-duplicated-lines.png`, `quality-dead-code.png`, `quality-coverage-test-source-files.png` |
| Dependencies | 2: the Packages and Secrets tabs. The fixture has no lockfile, so the package table and its headers are not drawn. | `deps-packages.png`, `deps-secrets.png` |
| Architecture (graph legend and inspector) | 9: the Cycle legend item; Files, LOC, Fan-in, Fan-out, Instability and Bus factor in the inspector; the Imports → and ← Imported by sections | `architecture-import-cycles.png`, `architecture-fan-in.png`, `architecture-module-bus-factor.png` |
| Commit History | 7: Commits · 90d, Active authors, Merged PRs · est., Reverts, Avg size, Off-hours, Activity heatmap | `history-commits-90d.png`, `history-reverts.png` |
| Files (Metrics tab, `src/main/main.js`) | 6: the LOC, Functions, Complexity and Max CC cards; the Cyclomatic and Cog headers | `file-lines-of-code-loc.png`, `file-complexity.png` |
| Diagrams (gallery counts) | 8: every card's counts line ("3 modules · 1 edge", "7 commits", "0 of 39 tested", …) | `diagrams-diagram-counts.png` |
| Diagrams (viewer completeness note) | Module graph footer "45 imports unresolved" → Diagram completeness | `diagrams-viewer-diagram-completeness.png` |
| Share Report | 28: the badges, the report's score and stat labels, Health breakdown sub-scores, Top hotspots churn/cc values, Key risks severities, and Dependency health | `report-health-score.png`, `report-coverage-test-source-files.png` |

## Issues seen that are not HELP-005's

1. **Diagram viewer never loads a diagram (existing bug).** When a gallery card
   is clicked, the viewer shows the header but an empty canvas. The cause is in
   `DiagramsView.vue`'s model watch, `fetchDiagram(c.type, c.scope, …)`:
   `c.scope` is a Vue reactive proxy. `ipcRenderer.invoke` can't clone it and
   throws "An object could not be cloned.", and `fetchDiagram` in
   `src/renderer/data/insightData.js` catches the error and returns null.
   HELP-005 does not change this code path. To capture the completeness-note
   tooltip, the check ran the Vite dev server (`npx vite`, then the app with
   `VITE_DEV_SERVER_URL`). It called `insight.diagrams.get` with a plain copy
   of the selected card's scope and assigned the result to the view's `model`.
   The footer note and its MetricTip are the view's own rendering. This needs
   its own ticket. In dev mode the MDI icon font did not load, so icons show as
   boxes in that one screenshot.
2. **Tooltip clipped at the right edge.** In the Architecture inspector and
   the Files metrics tab, a tooltip opened from an anchor near the right edge
   runs past the window (`architecture-module-bus-factor.png`,
   `file-complexity.png`). Placement belongs to OmTooltip /
   `lib/tooltipPosition.js` (HELP-003).
3. Share Report is still a Prototype screen with sample data ("harbor-api"),
   so its tooltips show on sample values.
