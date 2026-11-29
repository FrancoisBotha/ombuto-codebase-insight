# SCORE-008 pdfme check: score and size consistency (epic 50 closeout)

The epic 50 closeout check, run on 2026-11-29 on the `ticket/SCORE-008`
branch (master `c6c4bf4` with SCORE-001 to SCORE-007, plus this ticket's
uncommitted changes, including the test-data rule in
`src/shared/files/codeSize.js`).

## Set-up

- **Machine:** Windows 11, Node 24.22.3.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 50 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme (last analysed
  2026-11-28, before SCORE-001; weights `provisional-8`). Copied with its WAL
  to `%TEMP%` and read with [`figures.mjs`](figures.mjs) (read-only).
- **After:** [`analyse.mjs`](analyse.mjs) runs the registered pipeline
  (`runPipeline` + `STAGES`, as `scripts/bench-reanalysis.mjs` does) headless
  into a new, empty throw-away userData folder in `%TEMP%`, same commit and
  exclusion, full history, secret scan on, online lookups on (as the app's
  pdfme setting has them), AI stages off.
- Both databases are read with [`figures.mjs`](figures.mjs): health score,
  every sub-score with its weight, the complexity detail, file count, lines
  of code (stored, over every file, and the source / test split from
  `codeSizeOf`), the stored language list, `metric_file` of
  `packages/ui/src/components/Designer/index.tsx`, and the stored hotspot
  ranking (rows, rows with score 0, rows with a test path, top ten).
  `--markdown` also prints the rendered Markdown report's Summary and Health
  breakdown.

```
node docs/ScratchPad/score-008-pdfme-check/figures.mjs %TEMP%\score008\before\insight.db
node docs/ScratchPad/score-008-pdfme-check/analyse.mjs C:/dev/build/pdfme %TEMP%\score008\after --online playground/
node docs/ScratchPad/score-008-pdfme-check/figures.mjs <after insight.db> [--markdown]
```

## Output

- [`before.json`](before.json): health 73.8 (`provisional-8`), complexity
  97, `Designer/index.tsx` complexity_sum 122, 148,230 lines of code with
  json 26.6%, 734 ranked hotspots (359 with score 0, 232 test paths, first at
  rank 20).
- [`after.json`](after.json), [`after-report.md`](after-report.md): health
  79.6 (`provisional-11`), complexity 78, `Designer/index.tsx` 89 / max 80,
  86,464 lines of code (source 51,566, tests 34,898), no json, 277 ranked
  hotspots, none with score 0 or a test path; the Markdown health breakdown
  with six percentage weights and churn concentration "Information only".

A first after run (before the test-data rule) still listed json at 4.7%
(4,258 lines of JSON templates under `packages/generator/__tests__/`) and
counted 108,441 lines; see the epic file.

The before and after figures are in the epic file,
`docs/Epics/epic_50_SCORE_AND_SIZE_CONSISTENCY.md` §11 (Closeout).
