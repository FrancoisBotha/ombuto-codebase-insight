# STRAC-007 pdfme check: structure signals (epic 48 closeout)

The epic 48 closeout check, run on 2026-11-28 on the `ticket/STRAC-007` branch
(HEAD `ecea785`, with this ticket's help changes in the working tree).

## Set-up

- **Machine:** Windows 11, Node 24.22.3, Electron 45.3.2.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 48 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme, analysed
  2026-11-28T03:44Z, before any STRAC ticket. Copied to `%TEMP%` and read with
  `scripts/structure-baseline.mjs` (read-only).
- **After (database):** [`analyse.mjs`](analyse.mjs) runs the registered
  pipeline (`runPipeline` + `STAGES`, as `scripts/bench-reanalysis.mjs` does)
  headless into a throw-away userData folder in `%TEMP%`, same commit and
  exclusion, online lookups off. Then the same baseline script.
- **After (running app):** [`drive.mjs`](drive.mjs) starts the real Electron
  app (`src/main/main.js`, renderer from `npm run build`) with a userData
  folder in `%TEMP%` (exclusion `playground/`, online lookups off), opens
  pdfme as the launch path, waits for the analysis and drives Architecture →
  Module Graph. It writes [`results.json`](results.json) and the screenshots.

```
node docs/ScratchPad/strac-007-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\strac007\after playground/
node scripts/structure-baseline.mjs <insight.db> --module .github --module .github/workflows \
  --module .github/ISSUE_TEMPLATE --module .vscode --module website/static --module website --top 10
npx electron docs/ScratchPad/strac-007-pdfme-check/drive.mjs C:\dev\build\pdfme <worktree> <outDir>
```

## Written check: Architecture view

| Check | Result |
|---|---|
| Subtitle | `13 modules · 19 import edges · 0 cycles` (before: 21 modules, 1 cycle) |
| Modules marked as in a cycle (Highlight cycles on) | none, with the toggle off and on |
| Edges with `data-cycle="true"` | 0 of 19 (toggle off), 0 of 23 (toggle on) |
| "Show test-only dependencies" | off by default; 0 test-only edges drawn while off |
| Toggle on | 4 more edges, all `data-test-only="true"` with stroke-dasharray `2, 4` (dashed grey); legend shows "Test-only (imports from tests)"; subtitle adds `4 test-only` |
| Test-only edges | `packages/converter → packages/generator`, `packages/generator → packages/converter`, `packages/converter → packages/schemas`, `packages/manipulator → packages/converter` |
| Edge inspector, converter → generator | "Test-only dependency · 1 import, each with a test file at one end. Not counted in cycles, fan-in or fan-out." Test files: `packages/converter/__tests__/index.test.ts` |
| Renderer console errors | none |

Screenshots:
- [`1-architecture-default.png`](1-architecture-default.png): default view, no cycle.
- [`2-architecture-test-only-on.png`](2-architecture-test-only-on.png): toggle on,
  the converter ↔ generator edges dashed.
- [`3-architecture-edge-inspector.png`](3-architecture-edge-inspector.png): the
  converter → generator edge inspector with its test file.

The before / after figures are in the epic file,
`docs/Epics/epic_48_STRUCTURE_SIGNAL_ACCURACY.md` §11 (Closeout).
