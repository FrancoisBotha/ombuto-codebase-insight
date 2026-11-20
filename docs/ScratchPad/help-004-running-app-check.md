# HELP-004 running-app check: metric tooltips on four screens

Manual check for the HELP-004 acceptance criterion "Checked in the running app
on a fixture repo (screenshots in the ticket notes)". Done on 2026-11-21 on the
`ticket/HELP-004` branch (implementation commit `b883363`).

## Set-up

- **Build:** `npm run build` (Vite renderer build). The only warning was the
  existing chunk-size warning.
- **App:** `node_modules/electron/dist/electron.exe .` with a throwaway
  `--user-data-dir`, driven over the Chrome DevTools Protocol
  (`--remote-debugging-port`). The window was 1500 × 940 px.
- **Fixture repo:** a copy of `tests/fixtures/semantic/repo` (15 files in Go,
  Python, JavaScript, TypeScript and Java), turned into a git repo with one
  initial commit and three `fix: tweak N` commits that touch three files. The
  extra commits give non-zero churn, fix commits and co-change pairs.
- **Analysis:** the app's own pipeline, started by opening the fixture through
  the repo store (`openPath`). It ended `done`. The Overview health score was
  83 (provisional).
- **Hover:** real `Input.dispatchMouseEvent` mouse moves over each MetricTip
  anchor (`.om-tooltip-anchor`). The visible `role="tooltip"` text was read
  back from the DOM, and a screenshot was saved for each hover.

## Result

The tooltip anchors found on each screen after analysis:

| Screen | Visible MetricTip anchors | Hovered (all showed the glossary tooltip) |
|---|---|---|
| Overview | 20 | Health Score, Complexity sub-score, Lines, Hotspot Map, Key Risks |
| Size & Inventory | 33 | Files, Cmt %, Median, File Size Distribution, Where size concentrates |
| Complexity | 31 | Functions, Median CC, P90 CC, module average CC (3.0), Cyclomatic header |
| Hotspots | 23 | Churn tab, Top Files title, Fix commits, Bus factor, co-change score (1.00) |

All 20 hovers opened a tooltip with the glossary name, the short text, the
"Computed from …" line and "More in help ›". Where a metric has glossary
bands and the screen shows a value, the tooltip also had a "Current value" line:

- Overview health score: `Current value 83: GOOD`, plus the note *Provisional
  health score — the weights are not final · weights_version provisional-5 ·
  sub-scores marked Not analysed are excluded · Ownership / bus factor is not
  counted …*. This is the provisional / weights_version text that was in
  `scoreTooltip` before.
- Overview Complexity sub-score: `Current value 100: Good`.
- Complexity module average CC: `Current value 3: OK`.

Metrics with no glossary bands (Files, Median CC, Fix commits and so on) show
no band line. That is how MetricTip works (HELP-003). The Complexity table's
Ret, MI and Cov headers have no glossary entry. They are "Not measured"
placeholders and keep their native `title`.

The Hotspots inspector tooltips sit near the right edge of the window. They
opened left-aligned and stayed inside the window (see `hotspots-3` and `hotspots-5`).

## Follow-up from the check

OVHS-007 merged next to HELP-004 and brought back a native `title` on each
Overview sub-score row ("Open …" / "Open Repository Settings"). So the browser
tip showed alongside the MetricTip. The row title is now removed: "Open …"
stays on the arrow icon, and the Repository Settings hint moved to the "Off
for this repo" link. Native titles don't show in screenshots, so the
screenshots below are unaffected.

## Screenshots

All are in `docs/ScratchPad/help-004/`:

| File | Shows |
|---|---|
| `overview-1-health.png` | Health score tooltip: provisional / weights_version note and `Current value 83: GOOD` |
| `overview-2-complexity.png` | Complexity sub-score tooltip with its current value and band |
| `overview-4-hotspot-map.png` | Hotspot Map · Churn × Complexity panel title |
| `inventory-1-files.png` | Files stat label |
| `inventory-4-file-size.png` | File Size Distribution panel title |
| `complexity-2-median-cc.png` | Median CC stat |
| `complexity-4-module-avg-cc.png` | Average CC by module value, `Current value 3: OK` |
| `complexity-5-cyclomatic.png` | Cyclomatic column header in Most Complex Functions |
| `hotspots-2-top-files.png` | Top Files · Churn × Complexity panel title |
| `hotspots-3-fix-commits.png` | Fix commits inspector cell, with the fix-word heuristic note |
| `hotspots-5-cochange-score.png` | Co-change (coupling) score in Changes Together With |
