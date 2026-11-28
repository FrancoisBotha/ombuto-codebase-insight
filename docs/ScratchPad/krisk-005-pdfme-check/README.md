# KRISK-005 pdfme check: Key Risks (epic 45 closeout)

The epic 45 closeout check, run on 2026-11-29 on the `ticket/KRISK-005` branch
(HEAD `145a7b4`).

## Set-up

- **Machine:** Windows 11, Node 24.22.3.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 45 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme, analysed
  2026-11-28T03:44Z, before any KRISK ticket. Copied to `%TEMP%` and read with
  `scripts/risk-baseline.mjs` (read-only).
- **After:** [`analyse.mjs`](analyse.mjs) runs the registered pipeline
  (`runPipeline` + `STAGES`, as `scripts/bench-reanalysis.mjs` does) headless
  into a throw-away userData folder in `%TEMP%`, same commit and exclusion.
  With `--online` the deps_secrets stage gets the real OSV.dev and registry
  lookups (`withOnlineLookups`), which dependency risks need. Then the same
  baseline script.

```
node docs/ScratchPad/krisk-005-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\krisk005\after --online playground/
node scripts/risk-baseline.mjs <insight.db> --untested-hotspot packages/ui/src/components/Designer/Canvas/index.tsx [--json]
```

If OSV.dev does not answer for every package, the run stores the rest as not
checked. Running `analyse.mjs` again into the same folder looks up only the
stale packages.

## Output

- [`before.json`](before.json): the audit list (7 ownership, 3 complexity, 4
  noise targets, checks fail).
- [`after.json`](after.json): the new list (3 complexity, 3 ownership, 2
  dependency, 1 quality, 1 secret, no noise target, checks pass).

The before and after lists and figures are in the epic file,
`docs/Epics/epic_45_KEY_RISKS_RANKING.md` §11 (Closeout).
