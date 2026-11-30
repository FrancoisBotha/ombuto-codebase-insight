# DEPFX-001 self check (epic 52 closeout)

This repository at `6e9be79`, with the repo's own analysis exclusions
`.ombutocode/` and `docs/` (read from the stored run's `pipeline_run.exclusions`).

- **Before:** the app's stored `insight.db` for this repository (the last run,
  2026-11-29, code from before DEPFX-001), copied to `%TEMP%` and read
  read-only.
- **After:** the full registered pipeline of `ticket/DEPFX-001`, run headless
  with online lookups on, into a new, empty throw-away userData folder (empty
  registry and advisory caches), same commit and exclusions:

  ```
  node docs/ScratchPad/depck-006-pdfme-check/analyse.mjs <repo> <userData> --online .ombutocode/ docs/
  ```

Files:

- `counts.mjs <insight.db>`: package, advisory and licence counts, lockfiles
  with dependency rows, the audit packages still listed, and the left-out test
  lockfiles. Output: `before.json`, `after.json`.
- `screen-report.mjs <insight.db>`: the Dependencies screen notice and counts
  and the report's Dependency health section. Output: `after-screen-report.txt`
  (the before database has no `metric_dependency_skipped_lockfile` table).
