# DEPCK-006 pdfme check: dependency check completeness (epic 47 closeout)

The epic 47 closeout check, run on 2026-11-29 on the `ticket/DEPCK-006`
branch (master `63cbeb8` plus this ticket's uncommitted help changes; no
pipeline code changed in this ticket).

## Set-up

- **Machine:** Windows 11, Node 24.22.3, home broadband.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 47 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme (first analysis,
  2026-11-28 03:38 UTC, code from before DEPCK-001 and DEPCK-003). Copied to
  `%TEMP%` and read with [`before.mjs`](before.mjs) (read-only). That database
  has no `registry_status` column, so "no registry answer" is read as
  `check_status = 'checked'` with a NULL `latest_version`, as in the audit.
- **After:** [`analyse.mjs`](analyse.mjs) runs the registered pipeline
  (`runPipeline` + `STAGES`, as `scripts/bench-reanalysis.mjs` does) headless
  into a new, empty throw-away userData folder in `%TEMP%` (so the registry
  and advisory caches are empty), same commit and exclusion, with `--online`
  (the real OSV.dev and registry lookups, `withOnlineLookups`).
- **Lowered budget:** the same, into another empty folder, with
  `--budget-ms 20000`: the registry lookup runs
  [`lowBudgetRegistries.mjs`](lowBudgetRegistries.mjs) (the real registry
  clients, `budgetMs` 20 s instead of `REGISTRY_BUDGET_MS` 240 s) in the sync
  bridge's worker thread. Product code is unchanged.
- Each after database is read with `scripts/dependency-baseline.mjs`
  (stage, both not-checked counts, direct dependencies, sub-score detail,
  report Outdated rows), [`report.mjs`](report.mjs) (the rendered Markdown
  report's Outdated packages section) and [`screen.mjs`](screen.mjs) (the
  Dependencies screen subtitle, notice and pills from `depsModel.js`, and the
  Ask screen context).

```
node docs/ScratchPad/depck-006-pdfme-check/before.mjs %TEMP%\depck006\before\insight.db
node docs/ScratchPad/depck-006-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\depck006\after --online playground/
node docs/ScratchPad/depck-006-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\depck006\lowbudget --online --budget-ms 20000 playground/
node scripts/dependency-baseline.mjs <insight.db> [--json]
node docs/ScratchPad/depck-006-pdfme-check/report.mjs <insight.db>
node docs/ScratchPad/depck-006-pdfme-check/screen.mjs <insight.db>
```

## Output

- [`before.json`](before.json): stage 246 s, budget hit, 521 package versions
  without a registry answer (9 of them direct), sub-score 97.2 with no
  registry count.
- [`after.json`](after.json), [`after-report-outdated.md`](after-report-outdated.md),
  [`after-screen.txt`](after-screen.txt): stage 171 s, every package version
  registry-checked, the 7 outdated direct dependencies lead the report table.
- [`low-budget.json`](low-budget.json),
  [`low-budget-report-outdated.md`](low-budget-report-outdated.md),
  [`low-budget-screen.txt`](low-budget-screen.txt): 1,448 not checked against
  the registry in the report, the sub-score detail and on the screen; all 23
  direct dependencies registry-checked.

The before and after figures are in the epic file,
`docs/Epics/epic_47_DEPENDENCY_CHECK_COMPLETENESS.md` §11 (Closeout).
