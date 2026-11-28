# AUTHID-012 pdfme check: Author identity (epic 46 closeout)

The epic 46 closeout check, run on 2026-11-29 on the `ticket/AUTHID-012`
branch (AUTHID-001 to AUTHID-011 merged).

## Set-up

- **Machine:** Windows 11, Node 24.22.3.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 46 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme, analysed
  2026-11-28T03:44Z, before any AUTHID ticket (the copy the KRISK-005 check
  used, in `%TEMP%`). Read with `scripts/identity-baseline.mjs` (read-only).
  It has no `metric_author` rows, so each record is its own identity.
- **After, automatic:** [`analyse.mjs`](analyse.mjs) runs the registered
  pipeline (`runPipeline` + `STAGES`) headless into a throw-away userData
  folder in `%TEMP%`, same commit and exclusion, no aliases, online lookups
  off.
- **After, with aliases:** the automatic run's same-name merge suggestions,
  written by `--aliases-out` as an author alias list
  ([`aliases.json`](aliases.json)), passed to a second run into a fresh
  folder with `--aliases`.

```
node docs/ScratchPad/authid-012-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\authid012\auto playground/
node scripts/identity-baseline.mjs <auto insight.db> --aliases-out docs/ScratchPad/authid-012-pdfme-check/aliases.json
node docs/ScratchPad/authid-012-pdfme-check/analyse.mjs C:\dev\build\pdfme %TEMP%\authid012\aliased --aliases docs/ScratchPad/authid-012-pdfme-check/aliases.json playground/
node scripts/identity-baseline.mjs <insight.db> [--json]
```

Each run took about 35 s.

## Output

- [`before.json`](before.json): 68 contributors, the five maintainer
  records as five identities, 301 files with a bot or agent top owner, 4 of
  7 ownership risks naming `devin-ai-integration[bot]`; checks fail.
- [`after.json`](after.json): 59 contributors, 3 automation identities, the
  three gmail records one identity, no machine top owner or ownership risk,
  `Designer/index.tsx` 32.8% machine-authored; checks pass.
- [`after-aliases.json`](after-aliases.json): 55 contributors, all five
  maintainer records one identity; checks pass.

The before and after figures are in the epic file,
`docs/Epics/epic_46_AUTHOR_IDENTITY_AND_MACHINE_AUTHORSHIP.md` §11 (Closeout).
